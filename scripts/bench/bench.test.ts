import { describe, expect, test } from "bun:test";
import { spawnSync } from "bun";
import { silentWave } from "./fixture";
import { options } from "./options";
import { resourceMetrics, type Sample } from "./resources";
import { type Metrics, summarize, trackSeconds } from "./suite";

describe("benchmark selection", () => {
	test("only Windows isolates the desktop by default and --show-ui opts out", () => {
		expect(options([]).isolatedDesktop).toBe(process.platform === "win32");
		expect(options(["startup", "--skip-build", "--show-ui"])).toMatchObject({
			selected: ["startup"],
			isolatedDesktop: false,
			skipBuild: true,
		});
	});
	test("default suite is local and covers desktop workflows", () => {
		const { selected } = options([]);
		expect(selected).toContain("interaction");
		expect(selected).toContain("playback");
		expect(selected).toContain("playing");
		expect(selected).not.toContain("home");
		expect(selected).not.toContain("online-search");
		expect(selected).not.toContain("stream");
	});
	test("runs only selected parts, with explicit repeats", () => {
		expect(
			options(["queue", "--runs", "7", "startup", "--warmup", "1"]),
		).toMatchObject({
			selected: ["queue", "startup"],
			runs: 7,
			warmup: 1,
		});
		expect(options(["stream", "--video-id", "X_y-1234567"]).selected).toEqual([
			"stream",
		]);
		expect(options(["idle", "--resource", "memory"]).resource).toBe("memory");
	});
	test("rejects typos, missing inputs and invalid windows before building", () => {
		for (const args of [
			["other"],
			["toString"],
			["stream"],
			["idle", "--resource", "bad"],
			["playback", "--resource", "gpu"],
			["--runs", "0"],
			["--seconds", "1.5"],
			["--warmup", "-1"],
			["--video-id", "X_y-1234567"],
		])
			expect(() => options(args)).toThrow();
	});
});

test.skipIf(process.platform !== "win32")(
	"the Windows desktop launcher preserves output and the runner's exit code",
	() => {
		const probe = `
			import { runOnDesktop } from "./windows-desktop";
			const desktop = process.env.YUMUSIC_BENCH_DESKTOP;
			const code = runOnDesktop();
			if (code === undefined) {
				console.log(desktop);
				console.error("runner stderr");
			}
			process.exitCode = code ?? 17;
		`;
		const result = spawnSync([process.execPath, "-e", probe], {
			cwd: import.meta.dir,
		});
		expect(result.stderr.toString().trim()).toBe("runner stderr");
		expect(result.stdout.toString().trim()).toMatch(
			/^YuMusic-bench-[\da-f-]+$/,
		);
		expect(result.exitCode).toBe(17);
	},
);

test("fixture is valid 16-bit mono PCM of the advertised duration", () => {
	const wav = silentWave();
	expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
	expect(wav.toString("ascii", 8, 16)).toBe("WAVEfmt ");
	expect(wav.readUInt32LE(4)).toBe(wav.byteLength - 8);
	expect(wav.readUInt16LE(22)).toBe(1);
	expect(wav.readUInt16LE(34)).toBe(16);
	expect(wav.readUInt32LE(40)).toBe(wav.byteLength - 44);
	expect((wav.byteLength - 44) / wav.readUInt32LE(28)).toBe(trackSeconds);
});

test("reports medians and nearest-rank p95 without zero-filling optional metrics", () => {
	const stats = summarize(
		Array.from(
			{ length: 20 },
			(_, i): Metrics => (i ? { ms: 20 - i } : { ms: 20, optional: 5 }),
		),
	);
	expect(stats.ms).toEqual({
		count: 20,
		min: 1,
		median: 10.5,
		mean: 10.5,
		p95: 19,
		max: 20,
	});
	expect(stats.optional.count).toBe(1);
	expect(stats.optional.median).toBe(5);
	expect(() => summarize([{ ms: NaN }])).toThrow();
});

describe("process tree accounting", () => {
	const base: Sample = {
		time: 100,
		processes: [{ pid: 1, rss: 1048576, cpuMs: 800, gpuPct: null }],
	};
	test("CPU is time-weighted over the sampling window and normalized by logical CPUs", () => {
		const second: Sample = {
			time: 600,
			processes: [
				{ pid: 1, rss: 1048576, cpuMs: 1300, gpuPct: null },
				{ pid: 2, rss: 1048576, cpuMs: 5, gpuPct: null },
			],
		};
		const third: Sample = {
			time: 2100,
			processes: [
				{ pid: 1, rss: 1048576, cpuMs: 1400, gpuPct: null },
				{ pid: 2, rss: 2097152, cpuMs: 405, gpuPct: null },
			],
		};
		const result = resourceMetrics([base, second, third], 4);
		expect(result).toMatchObject({
			sampleMs: 2000,
			cpuMeanPct: 12.5,
			cpuPeakPct: 25,
			rssMeanMiB: 2,
			rssPeakMiB: 3,
		});
		expect(result.gpuMeanPct).toBeUndefined();
		expect(resourceMetrics([base, second], 4, "memory")).toEqual({
			sampleMs: 500,
			rssMeanMiB: 1.5,
			rssPeakMiB: 2,
		});
		expect(() => resourceMetrics([base, second], 4, "gpu")).toThrow(
			"unavailable",
		);
	});
	test("rejects incomplete or non-monotonic samples", () => {
		expect(() => resourceMetrics([base], 4)).toThrow();
		expect(() => resourceMetrics([base, base], 4)).toThrow();
		expect(() =>
			resourceMetrics([base, { time: 200, processes: [] }], 4),
		).toThrow();
	});
	test("GPU sums processes and weights measured intervals, including zero", () => {
		const sample = (time: number, ...readings: (number | null)[]): Sample => ({
			time,
			processes: readings.map((gpuPct, pid) => ({
				...base.processes[0],
				pid,
				gpuPct,
			})),
		});
		const samples = [
			sample(0, 95),
			sample(500, 25, 15, null),
			sample(2000, 0),
			sample(3000, null),
		];
		expect(resourceMetrics(samples, 4, "gpu")).toEqual({
			sampleMs: 3000,
			gpuMeanPct: 10,
			gpuPeakPct: 40,
		});
		expect(resourceMetrics(samples, 4, "cpu").gpuMeanPct).toBeUndefined();
	});
});
