import { fileURLToPath, spawn } from "bun";
import { prepareMcp } from "./prepare-mcp";

/** Enable the bridge for desktop dev without adding it to production builds. */
export function tauriArgs(input: string[]): string[] {
	const args = [...input];
	if (args[0] !== "dev") return args;
	const separator = args.indexOf("--");
	const featureIndex = args.findIndex(
		(arg, index) =>
			(separator < 0 || index < separator) &&
			(arg === "--features" || arg === "-f" || arg.startsWith("--features=")),
	);
	if (featureIndex < 0) {
		args.splice(1, 0, "--features", "mcp-bridge");
	} else if (args[featureIndex].startsWith("--features=")) {
		args[featureIndex] += ",mcp-bridge";
	} else {
		args.splice(featureIndex + 1, 0, "mcp-bridge");
	}
	const runnerIndex = args.indexOf("--");
	args.splice(
		runnerIndex < 0 ? args.length : runnerIndex,
		0,
		"--config",
		'{"app":{"withGlobalTauri":true}}',
	);
	return args;
}

if (import.meta.main) {
	await prepareMcp();
	const root = fileURLToPath(new URL("../", import.meta.url));
	// QuickJS needs bindgen on Android. Use the NDK's headers and clang
	// executable with the build host's libclang.
	const env = { ...process.env };
	if (process.argv[2] === "android" && env.NDK_HOME) {
		const windows = process.platform === "win32";
		const host = windows ? "windows" : process.platform;
		const ndk = env.NDK_HOME.replaceAll("\\", "/");
		const llvm = `${ndk}/toolchains/llvm/prebuilt/${host}-x86_64`;
		env.CLANG_PATH ??= `${llvm}/bin/clang${windows ? ".exe" : ""}`;
		env.BINDGEN_EXTRA_CLANG_ARGS ??= `--sysroot="${llvm}/sysroot"`;
	}
	const child = spawn(
		[
			process.execPath,
			fileURLToPath(
				new URL("../node_modules/@tauri-apps/cli/tauri.js", import.meta.url),
			),
			...tauriArgs(process.argv.slice(2)),
		],
		{ cwd: root, env, stdin: "inherit", stdout: "inherit", stderr: "inherit" },
	);
	process.exit(await child.exited);
}
