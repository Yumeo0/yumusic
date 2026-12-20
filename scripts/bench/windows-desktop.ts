import { dlopen, ptr, toArrayBuffer } from "bun:ffi";

const { symbols: user } = dlopen("user32.dll", {
	CreateDesktopW: {
		args: ["ptr", "ptr", "ptr", "u32", "u32", "ptr"],
		returns: "ptr",
	},
	CloseDesktop: { args: ["ptr"], returns: "i32" },
	GetThreadDesktop: { args: ["u32"], returns: "ptr" },
	GetUserObjectInformationW: {
		args: ["ptr", "i32", "ptr", "u32", "ptr"],
		returns: "i32",
	},
});
const { symbols: kernel } = dlopen("kernel32.dll", {
	GetCurrentThreadId: { returns: "u32" },
	GetLastError: { returns: "u32" },
	GetCommandLineW: { returns: "ptr" },
	lstrlenW: { args: ["ptr"], returns: "i32" },
	GetStdHandle: { args: ["i32"], returns: "ptr" },
	SetHandleInformation: { args: ["ptr", "u32", "u32"], returns: "i32" },
	CreateProcessW: {
		args: [
			"ptr",
			"ptr",
			"ptr",
			"ptr",
			"i32",
			"u32",
			"ptr",
			"ptr",
			"ptr",
			"ptr",
		],
		returns: "i32",
	},
	CloseHandle: { args: ["ptr"], returns: "i32" },
	WaitForSingleObject: { args: ["ptr", "u32"], returns: "u32" },
	GetExitCodeProcess: { args: ["ptr", "ptr"], returns: "i32" },
});

const prefix = "YuMusic-bench-";
const utf16 = (text: string) => Buffer.from(`${text}\0`, "utf16le");

function failed(operation: string): never {
	throw new Error(
		`${operation} failed (Windows error ${kernel.GetLastError()}). Try --show-ui.`,
	);
}

function currentDesktop() {
	const desktop = user.GetThreadDesktop(kernel.GetCurrentThreadId());
	const name = Buffer.alloc(512);
	const UOI_NAME = 2;
	if (
		!user.GetUserObjectInformationW(desktop, UOI_NAME, name, name.length, null)
	)
		failed("Reading the benchmark desktop");
	return name.toString("utf16le").split("\0")[0];
}

function startupInfo(desktop: Buffer) {
	// Win64 STARTUPINFOW. Keep the desktop string in the same allocation so
	// lpDesktop remains valid until CreateProcessW returns.
	const size = 104;
	const startup = Buffer.alloc(size + desktop.length);
	startup.writeUInt32LE(size, 0); // cb
	desktop.copy(startup, size);
	startup.writeBigUInt64LE(BigInt(ptr(startup, size)), 16); // lpDesktop

	// Bun can mark redirected console handles non-inheritable. The parent
	// launches only the runner and waits for it to exit.
	const STARTF_USESTDHANDLES = 0x100;
	const HANDLE_FLAG_INHERIT = 1;
	startup.writeUInt32LE(STARTF_USESTDHANDLES, 60); // dwFlags
	for (const [i, id] of [-10, -11, -12].entries()) {
		const handle = kernel.GetStdHandle(id);
		if (!handle) continue;
		if (
			!kernel.SetHandleInformation(
				handle,
				HANDLE_FLAG_INHERIT,
				HANDLE_FLAG_INHERIT,
			)
		)
			failed("Sharing the benchmark console");
		startup.writeBigUInt64LE(BigInt(handle), 80 + i * 8); // stdin, stdout, stderr
	}
	return startup;
}

// Relaunch the runner once, so every Tauri and WebView process starts on the
// inactive desktop. The runner still owns the real app PID and launch timer.
export function runOnDesktop(): number | undefined {
	const expected = process.env.YUMUSIC_BENCH_DESKTOP;
	if (expected) {
		if (!expected.startsWith(prefix) || currentDesktop() !== expected)
			throw new Error("Benchmark desktop was not inherited. Try --show-ui.");
		delete process.env.YUMUSIC_BENCH_DESKTOP;
		return;
	}

	const name = `${prefix}${crypto.randomUUID()}`;
	const wide = utf16(name);
	const DESKTOP_CREATEWINDOW = 2;
	const desktop = user.CreateDesktopW(
		wide,
		null,
		null,
		0,
		DESKTOP_CREATEWINDOW,
		null,
	);
	if (!desktop) failed("Creating the benchmark desktop");
	try {
		// CreateProcessW requires a writable command line. Preserve the original
		// quoting, including spaces in the output path.
		const line = kernel.GetCommandLineW();
		if (!line) failed("Reading the benchmark command line");
		const command = new Uint8Array(
			toArrayBuffer(line, 0, (kernel.lstrlenW(line) + 1) * 2),
		).slice();
		const info = Buffer.alloc(24); // Win64 PROCESS_INFORMATION
		process.env.YUMUSIC_BENCH_DESKTOP = name;
		if (
			!kernel.CreateProcessW(
				utf16(process.execPath),
				command,
				null,
				null,
				1,
				0,
				null,
				null,
				startupInfo(wide),
				info,
			)
		)
			failed("Starting the isolated benchmark runner");
		const child = info.readBigUInt64LE(0);
		kernel.CloseHandle(info.readBigUInt64LE(8));
		try {
			const code = new Uint32Array(1);
			if (
				kernel.WaitForSingleObject(child, 0xffffffff) !== 0 ||
				!kernel.GetExitCodeProcess(child, code)
			)
				failed("Waiting for the benchmark runner");
			return code[0];
		} finally {
			kernel.CloseHandle(child);
		}
	} finally {
		delete process.env.YUMUSIC_BENCH_DESKTOP;
		user.CloseDesktop(desktop);
	}
}
