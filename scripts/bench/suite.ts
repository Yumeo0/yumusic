export const scenarios = {
	startup: "Launch to first rendered app shell",
	interaction: "Launch to first search input and rendered response",
	library: "Open cached library and large playlist",
	search: "Filter and clear a large playlist",
	scroll: "Frame delivery while scrolling a virtualized playlist",
	playback: "Play all to first playing event and media clock progress",
	controls: "Pause, resume, seek and skip to the next song",
	queue: "Open and shuffle a populated queue during playback",
	downloads: "Write, index, list and remove a 1 MiB download",
	wrapped: "Build a listening recap from 10,000 listens",
	idle: "Idle process tree CPU, memory and GPU",
	playing: "Process tree CPU, memory and GPU during playback",
	home: "Live launch to first home recommendations",
	"online-search": "Live YouTube Music search to rendered results",
	stream: "Live YouTube play to media progress (requires --video-id)",
};

export function live(name: string) {
	return name === "home" || name === "online-search" || name === "stream";
}

export type Scenario = keyof typeof scenarios;
export type Metrics = Record<string, number>;
export interface Launch {
	scenario: Scenario;
	startedAt: number;
	videoId?: string;
}
export interface Result {
	metrics: Metrics;
	error?: string;
}

export const trackCount = 2000;
export const librarySize = 100;
export const trackSeconds = 120;

export function song(index: number) {
	return {
		id: `fixture-track-${index}`,
		title: `Track ${String(index + 1).padStart(4, "0")}`,
		artist: `Artist ${index % 120}`,
		thumbnail: "",
		duration: "2:00",
	};
}

export function percentile(values: number[], fraction: number) {
	if (!values.length) throw new Error("Missing samples");
	const sorted = values.slice().sort((a, b) => a - b);
	return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

export function summarize(runs: Metrics[]) {
	const series = new Map<string, number[]>();
	for (const run of runs) {
		for (const [name, value] of Object.entries(run)) {
			if (!Number.isFinite(value)) throw new Error(`Invalid metric ${name}`);
			const values = series.get(name) ?? [];
			values.push(value);
			series.set(name, values);
		}
	}
	return Object.fromEntries(
		[...series].map(([name, values]) => {
			values.sort((a, b) => a - b);
			const middle = Math.floor(values.length / 2);
			return [
				name,
				{
					count: values.length,
					min: Math.min(...values),
					median:
						values.length % 2
							? values[middle]
							: (values[middle - 1] + values[middle]) / 2,
					p95: percentile(values, 0.95),
					max: Math.max(...values),
					mean: values.reduce((a, b) => a + b, 0) / values.length,
				},
			] as const;
		}),
	);
}
