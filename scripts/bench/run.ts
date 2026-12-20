import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { join, resolve } from "node:path";
import { file, sleep, spawn, spawnSync, version, write } from "bun";
import pkg from "../../package.json";
import tauri from "../../src-tauri/tauri.conf.json";
import { prepareMcp } from "../prepare-mcp";
import { seedDownloads } from "./fixture";
import { help, options } from "./options";
import { collect, resourceMetrics, type Sample } from "./resources";
import {
	type Launch,
	type Metrics,
	type Result,
	type Scenario,
	summarize,
} from "./suite";

const root = resolve(import.meta.dir, "../..");
const cache = join(root, ".cache", "bench");
const suffix = process.platform === "win32" ? ".exe" : "";
const binary = join(root, "src-tauri", "target", "benchmark", `app${suffix}`);
const samplerTarget = join(cache, "sampler");
const sampler = join(samplerTarget, "release", `yumusic-sampler${suffix}`);
const needsSampler = (name: Scenario) => name === "idle" || name === "playing";

async function build(withSampler: boolean) {
	await prepareMcp(root);
	const overlay = {
		identifier: "dev.yumeo.yumusic.benchmark",
		build: { frontendDist: "../.cache/bench/dist" },
		app: {
			windows: tauri.app.windows.map((window) => ({
				...window,
				title: "YuMusic · Benchmark",
				// WKWebView ignores the Tauri app data directory on macOS.
				incognito: process.platform === "darwin",
			})),
		},
	};
	const commands = [
		[
			process.execPath,
			"node_modules/vite/bin/vite.js",
			"build",
			"--config",
			"scripts/bench/vite.config.ts",
			"--logLevel",
			"error",
		],
		[
			"cargo",
			"build",
			"--locked",
			"--profile",
			"benchmark",
			"--features",
			"benchmarks",
			"--bin",
			"app",
			"--manifest-path",
			"src-tauri/Cargo.toml",
			"--target-dir",
			"src-tauri/target",
		],
	];
	if (withSampler) {
		commands.push([
			"cargo",
			"build",
			"--release",
			"--locked",
			"--manifest-path",
			"scripts/bench/sampler/Cargo.toml",
			"--target-dir",
			samplerTarget,
		]);
	}
	for (const cmd of commands) {
		const child = spawn(cmd, {
			cwd: root,
			env: { ...process.env, TAURI_CONFIG: JSON.stringify(overlay) },
			stdout: "inherit",
			stderr: "inherit",
		});
		if ((await child.exited) !== 0) throw new Error(`Build failed (${cmd[0]})`);
	}
}

async function cleanup(dir: string) {
	// Browser processes can briefly hold profile files open after Tauri exits.
	for (let attempt = 0; ; attempt++) {
		try {
			await rm(dir, { recursive: true, force: true });
			if (!existsSync(dir)) return;
			throw new Error("WebView profile still in use");
		} catch (error) {
			if (attempt === 10) {
				console.warn(`Could not clean up ${dir} (${error})`);
				return;
			}
			await sleep(100 * (attempt + 1));
		}
	}
}

interface Run {
	metrics: Metrics;
	samples?: Sample[];
}

async function launch(
	scenario: Scenario,
	settings: ReturnType<typeof options>,
	interrupt: AbortSignal,
): Promise<Run> {
	const dir = await mkdtemp(join(cache, "profile-"));
	const controller = new AbortController();
	const signal = AbortSignal.any([controller.signal, interrupt]);
	const deadline = setTimeout(
		() => controller.abort(new Error(`Timed out running ${scenario}`)),
		(90 + settings.seconds) * 1000,
	);
	try {
		if (["playback", "controls", "queue", "playing"].includes(scenario))
			await seedDownloads(dir);
		const config: Launch = {
			scenario,
			videoId: scenario === "stream" ? settings.videoId : undefined,
			startedAt: Date.now(),
		};
		const app = spawn([binary], {
			cwd: root,
			env: {
				...process.env,
				YUMUSIC_BENCH_DIR: dir,
				YUMUSIC_BENCH_OPTIONS: JSON.stringify(config),
			},
			stderr: "inherit",
			stdout: "inherit",
			signal,
		});
		try {
			let samples: Sample[] | undefined;
			if (needsSampler(scenario)) {
				const ready = file(join(dir, "ready"));
				while (app.exitCode === null && !(await ready.exists())) {
					signal.throwIfAborted();
					await sleep(50);
				}
				if (app.exitCode === null) {
					samples = await collect(
						sampler,
						app.pid,
						settings.seconds,
						signal,
						settings.resource,
					);
					await write(join(dir, "sampled"), "");
				}
			}
			const code = await app.exited;
			signal.throwIfAborted();
			const result = file(join(dir, "result.json"));
			if (code !== 0 || !(await result.exists()))
				throw new Error(
					`App exited with code ${code} without completing ${scenario}`,
				);
			const { metrics, error }: Result = await result.json();
			if (error) throw new Error(error);
			if (samples)
				Object.assign(
					metrics,
					resourceMetrics(samples, cpus().length, settings.resource),
				);
			if (
				!Object.keys(metrics).length ||
				Object.values(metrics).some(
					(value) => !Number.isFinite(value) || value < 0,
				)
			)
				throw new Error(`Missing or invalid metrics for ${scenario}`);
			return { metrics, samples };
		} finally {
			if (app.exitCode === null) app.kill();
			await app.exited;
		}
	} finally {
		clearTimeout(deadline);
		await cleanup(dir);
	}
}

async function main() {
	const settings = options(process.argv.slice(2));
	if (settings.help) return console.log(help);
	if (settings.isolatedDesktop) {
		const { runOnDesktop } = await import("./windows-desktop");
		const code = runOnDesktop();
		if (code !== undefined) {
			process.exitCode = code;
			return;
		}
	}
	await mkdir(cache, { recursive: true });
	const withSampler = settings.selected.some(needsSampler);
	if (!settings.skipBuild) await build(withSampler);
	if (
		!(await file(binary).exists()) ||
		(withSampler && !(await file(sampler).exists()))
	)
		throw new Error(
			"Missing benchmark executable or resource sampler. Run again without --skip-build.",
		);
	const revision = spawnSync(["git", "rev-parse", "HEAD"], {
		cwd: root,
		stderr: "ignore",
	})
		.stdout.toString()
		.trim();
	const report = {
		generatedAt: new Date().toISOString(),
		revision,
		version: pkg.version,
		settings,
		host: {
			platform: platform(),
			release: release(),
			arch: arch(),
			cpu: cpus()[0]?.model,
			logicalCpus: cpus().length,
			memoryBytes: totalmem(),
			bun: version,
		},
		scenarios: {} as Record<
			string,
			{ runs: Run[]; summary: ReturnType<typeof summarize>; error?: string }
		>,
	};
	const interrupt = new AbortController();
	process.once("SIGINT", () =>
		interrupt.abort(new Error("Benchmark interrupted")),
	);
	for (const name of settings.selected) {
		const runs: Run[] = [];
		let error: string | undefined;
		try {
			for (let i = -settings.warmup; i < settings.runs; i++) {
				console.log(
					`${name}  ${i < 0 ? "warmup" : `${i + 1}/${settings.runs}`}`,
				);
				const run = await launch(name, settings, interrupt.signal);
				if (i >= 0) runs.push(run);
			}
		} catch (e) {
			error = String(e);
			console.error(`${name} failed – ${error}`);
			process.exitCode = 1;
		}
		const summary = summarize(runs.map((run) => run.metrics));
		report.scenarios[name] = { runs, summary, error };
		for (const [metric, stats] of Object.entries(summary)) {
			console.log(
				`  ${metric.padEnd(27)} median ${stats.median.toFixed(2)}   p95 ${stats.p95.toFixed(2)}`,
			);
		}
		if (
			!error &&
			settings.resource === "all" &&
			needsSampler(name) &&
			!summary.gpuMeanPct
		)
			console.warn("  GPU usage unavailable on this system");
		await write(settings.out, `${JSON.stringify(report, null, 2)}\n`);
		if (interrupt.signal.aborted) {
			process.exitCode = 130;
			break;
		}
	}
	console.log(`Report saved to ${resolve(settings.out)}`);
}

main().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
