import { Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { showToast } from "@/lib/stores/toast";
import { formatDuration } from "@/lib/utils/utils";
import { getYoutubeClient } from "@/lib/youtube/client-session";

async function loadYouTubeSource(videoId: string) {
	const client = await getYoutubeClient();
	const { basic_info: info } = await client.getBasicInfo(videoId);
	if (info.id !== videoId || !info.title)
		throw new Error("Missing YouTube video details");
	return {
		id: info.id,
		url: `https://www.youtube.com/watch?v=${info.id}`,
		title: info.title,
		uploader: info.author ?? info.channel?.name,
		channelId: info.channel_id ?? info.channel?.id,
		durationSeconds: info.duration,
		description: info.short_description ?? "",
		keywords: info.keywords ?? info.tags ?? [],
		thumbnails: info.thumbnail?.map(({ url, width, height }) => ({
			url,
			width,
			height,
		})),
	};
}

async function copySource(text: string, label: string) {
	try {
		await navigator.clipboard.writeText(text);
		showToast(`${label} copied`);
	} catch {
		showToast(`Could not copy ${label.toLowerCase()}`);
	}
}

export function CatalogYouTubeSource({ videoId }: { videoId: string }) {
	const [attempt, setAttempt] = useState(0);
	const [result, setResult] = useState<{
		attempt: number;
		source: Awaited<ReturnType<typeof loadYouTubeSource>> | null;
	}>();

	useEffect(() => {
		let active = true;
		void loadYouTubeSource(videoId).then(
			(data) => {
				if (active) setResult({ attempt, source: data });
			},
			() => {
				if (active) setResult({ attempt, source: null });
			},
		);
		return () => {
			active = false;
		};
	}, [videoId, attempt]);

	const source = result?.attempt === attempt ? result.source : undefined;
	if (source === null)
		return (
			<div className="flex flex-wrap items-center gap-3">
				<p role="alert">Could not load the original YouTube data.</p>
				<Button
					onClick={() => setAttempt((value) => value + 1)}
					size="sm"
					variant="outline"
				>
					Retry
				</Button>
			</div>
		);
	if (!source) return <p role="status">Loading the original YouTube data…</p>;

	return (
		<div className="flex select-text flex-col gap-4">
			<Button
				className="self-end"
				onClick={() =>
					void copySource(JSON.stringify(source, null, 2), "YouTube data")
				}
				size="sm"
				variant="outline"
			>
				<Copy data-icon="inline-start" />
				Copy JSON
			</Button>
			<dl className="grid gap-x-4 gap-y-2 wrap-anywhere sm:grid-cols-[auto_1fr]">
				<dt className="text-muted-foreground">Title</dt>
				<dd>{source.title}</dd>
				<dt className="text-muted-foreground">Uploader</dt>
				<dd>{source.uploader ?? "Unavailable"}</dd>
				<dt className="text-muted-foreground">Channel ID</dt>
				<dd>{source.channelId ?? "Unavailable"}</dd>
				<dt className="text-muted-foreground">Video ID</dt>
				<dd>{source.id}</dd>
				<dt className="text-muted-foreground">Video URL</dt>
				<dd>{source.url}</dd>
				{!!source.durationSeconds && (
					<>
						<dt className="text-muted-foreground">Duration</dt>
						<dd>{formatDuration(source.durationSeconds)}</dd>
					</>
				)}
				{source.keywords.length > 0 && (
					<>
						<dt className="text-muted-foreground">Keywords</dt>
						<dd>{source.keywords.join(", ")}</dd>
					</>
				)}
			</dl>
			<section>
				<div className="mb-2 flex items-center justify-between gap-2">
					<h2 className="font-medium">Description</h2>
					{source.description && (
						<Button
							onClick={() => void copySource(source.description, "Description")}
							size="sm"
							variant="ghost"
						>
							Copy description
						</Button>
					)}
				</div>
				<p className="rounded-lg border border-border p-3 wrap-anywhere whitespace-pre-wrap">
					{source.description || "No description"}
				</p>
			</section>
		</div>
	);
}
