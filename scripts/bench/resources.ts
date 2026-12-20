import { spawn } from "bun";
import type { Metrics } from "./suite";

interface ProcessSample {
	pid: number;
	rss: number;
	cpuMs: number;
	gpuPct: number | null;
}

export interface Sample {
	time: number;
	processes: ProcessSample[];
}

// Keep a reported zero distinct from a missing GPU counter.
function gpuPercent(sample: Sample) {
	let total: number | undefined;
	for (const { gpuPct } of sample.processes) {
		if (gpuPct != null) total = (total ?? 0) + gpuPct;
	}
	return total;
}

export function resourceMetrics(
	samples: Sample[],
	cores: number,
	resource = "all",
) {
	if (samples.length < 2) throw new Error("Insufficient process samples");
	const metrics: Metrics = {};
	const duration = samples[samples.length - 1].time - samples[0].time;
	let cpuMs = 0;
	let gpuMs = 0;
	let gpuTime = 0;
	let peakCpu = 0;
	let peakGpu = 0;
	const rss: number[] = [];
	for (const [i, sample] of samples.entries()) {
		const processes = sample.processes;
		if (!processes.length) throw new Error("Empty process tree");
		rss.push(processes.reduce((sum, p) => sum + p.rss, 0) / 1048576);
		if (!i) continue;
		const prev = samples[i - 1];
		const elapsed = sample.time - prev.time;
		if (elapsed <= 0) throw new Error("Invalid sampling interval");
		let intervalCpu = 0;
		for (const p of processes) {
			const prior = prev.processes.find((old) => old.pid === p.pid);
			if (prior) intervalCpu += Math.max(0, p.cpuMs - prior.cpuMs);
		}
		cpuMs += intervalCpu;
		peakCpu = Math.max(peakCpu, (intervalCpu * 100) / elapsed / cores);
		const gpu = gpuPercent(sample);
		if (gpu !== undefined) {
			gpuMs += elapsed * gpu;
			gpuTime += elapsed;
			peakGpu = Math.max(peakGpu, gpu);
		}
	}
	metrics.sampleMs = duration;
	if (resource === "cpu" || resource === "all") {
		metrics.cpuMeanPct = (cpuMs * 100) / duration / cores;
		metrics.cpuPeakPct = peakCpu;
	}
	if (resource === "memory" || resource === "all") {
		metrics.rssMeanMiB = rss.reduce((a, b) => a + b, 0) / rss.length;
		metrics.rssPeakMiB = Math.max(...rss);
	}
	if (resource === "gpu" && !gpuTime)
		throw new Error("Process GPU counters unavailable on this system");
	if (gpuTime && (resource === "gpu" || resource === "all")) {
		metrics.gpuMeanPct = gpuMs / gpuTime;
		metrics.gpuPeakPct = peakGpu;
	}
	return metrics;
}

export async function collect(
	sampler: string,
	root: number,
	seconds: number,
	signal: AbortSignal,
	resource: string,
): Promise<Sample[]> {
	const child = spawn([sampler, String(root), String(seconds), resource], {
		stdout: "pipe",
		stderr: "inherit",
		signal,
	});
	const output = await new Response(child.stdout).text();
	const code = await child.exited;
	signal.throwIfAborted();
	if (code !== 0) throw new Error(`Resource sampler exited with code ${code}`);
	return output
		.trim()
		.split(/\r?\n/)
		.map((line) => JSON.parse(line));
}
