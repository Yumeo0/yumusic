import { createHash } from "node:crypto";
import { file, TOML } from "bun";

const lockfile = new URL("../src-tauri/Cargo.lock", import.meta.url);
const { package: packages } = TOML.parse(await file(lockfile).text()) as {
	package: {
		name: string;
		version: string;
		source?: string;
		checksum?: string;
	}[];
};

// Only registry packages have archives in Cargo's registry cache.
const archives = packages
	.filter(
		({ source }) =>
			source?.startsWith("registry+") || source?.startsWith("sparse+"),
	)
	.map(({ name, version, source, checksum }) =>
		JSON.stringify([name, version, source, checksum]),
	)
	.sort();

console.log(createHash("sha256").update(archives.join("\n")).digest("hex"));
