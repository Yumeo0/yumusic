import { parseArgs } from "node:util";
import { live, type Scenario, scenarios } from "./suite";

export const help = `Usage: bun run bench [scenario ...] [options]

${Object.entries(scenarios)
	.map(([name, description]) => `  ${name.padEnd(13)} ${description}`)
	.join("\n")}

Omit names to run all local scenarios. Select live scenarios explicitly.
  --video-id ID  Public 11-character YouTube video ID for stream
  --resource X   Report cpu, memory, gpu or all (default) for idle and playing
  --runs N       Measured launches per scenario (default 3)
  --warmup N     Extra launches to discard per scenario (default 0)
  --seconds N    Sampling window for idle and playing (default 5, range 2–60)
  --out PATH     JSON report (default .cache/bench/results.json)
  --show-ui      Show benchmark windows on the active desktop on Windows
  --skip-build   Reuse the last benchmark executable
  --list, --help Show this list without building`;

export function options(args: string[]) {
	const { values, positionals } = parseArgs({
		args,
		allowPositionals: true,
		strict: true,
		options: {
			runs: { type: "string", default: "3" },
			warmup: { type: "string", default: "0" },
			seconds: { type: "string", default: "5" },
			out: { type: "string", default: ".cache/bench/results.json" },
			"show-ui": { type: "boolean" },
			"skip-build": { type: "boolean" },
			"video-id": { type: "string" },
			resource: { type: "string", default: "all" },
			list: { type: "boolean" },
			help: { type: "boolean", short: "h" },
		},
	});
	const selected = positionals.length
		? [...new Set(positionals)]
		: Object.keys(scenarios).filter((name) => !live(name));
	for (const name of selected) {
		if (!Object.hasOwn(scenarios, name))
			throw new Error(`Unknown scenario "${name}". Use --list.`);
	}
	const videoId = values["video-id"];
	const resource = values.resource;
	if (
		resource !== "all" &&
		resource !== "cpu" &&
		resource !== "memory" &&
		resource !== "gpu"
	)
		throw new Error("--resource must be cpu, memory, gpu or all");
	if (
		resource !== "all" &&
		!selected.some((name) => name === "idle" || name === "playing")
	)
		throw new Error("Select idle or playing to use --resource");
	if (selected.includes("stream") && !/^[\w-]{11}$/.test(videoId ?? "")) {
		throw new Error(
			"stream requires --video-id <11-character YouTube video ID>",
		);
	}
	if (videoId && !selected.includes("stream"))
		throw new Error("Select stream to use --video-id");
	function integer(
		key: "runs" | "warmup" | "seconds",
		min: number,
		max = 1000,
	) {
		const n = Number(values[key]);
		if (!Number.isInteger(n) || n < min || n > max)
			throw new Error(`--${key} must be an integer from ${min} to ${max}`);
		return n;
	}
	return {
		selected: selected as Scenario[],
		runs: integer("runs", 1),
		warmup: integer("warmup", 0),
		seconds: integer("seconds", 2, 60),
		out: values.out,
		videoId,
		resource,
		isolatedDesktop: process.platform === "win32" && !values["show-ui"],
		skipBuild: !!values["skip-build"],
		help: !!(values.list || values.help),
	};
}
