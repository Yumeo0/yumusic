import { Loader2 } from "lucide-react";
import { useSyncExternalStore } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cachedCatalogTrack } from "@/lib/music/catalog";
import {
	type CatalogActivityStage,
	type CatalogQueuedSong,
	type CatalogRetryStage,
	catalogActivitySnapshot,
	watchCatalogActivity,
} from "@/lib/music/catalog-activity";
import { useSettings } from "@/lib/stores/settings";
import { cn } from "@/lib/utils/utils";

const stageLabels: Record<CatalogActivityStage, string> = {
	supabase: "Reading Supabase",
	youtube: "Checking YouTube details",
	musicbrainz: "Searching MusicBrainz",
	catalog: "Saving to Supabase",
};

const retryLabels: Record<CatalogRetryStage, string> = {
	account: "Account sync",
	supabase: "Catalog refresh",
	youtube: "YouTube details",
	musicbrainz: "MusicBrainz lookup",
	catalog: "Supabase submission",
};

const retryTime = new Intl.DateTimeFormat(undefined, {
	hour: "numeric",
	minute: "2-digit",
	second: "2-digit",
});

function queueStatus(song: CatalogQueuedSong) {
	switch (song.reason) {
		case "account":
			return "Waiting for Google sync";
		case "queued":
			return "Queued";
		case "limit":
			return `Supabase asked to retry at ${retryTime.format(song.resumeAt)}`;
		case "retry":
			return `${song.stage ? `${retryLabels[song.stage]} · ` : ""}Retry at ${retryTime.format(song.resumeAt)}`;
	}
}

function ActiveCatalogActivity({ className }: { className?: string }) {
	const { songs, queue } = useSyncExternalStore(
		watchCatalogActivity,
		catalogActivitySnapshot,
		catalogActivitySnapshot,
	);
	const activeIds = new Set(songs.map(({ videoId }) => videoId));
	const waiting = queue.filter(({ videoId }) => !activeIds.has(videoId));
	const rows = [
		...songs.map((song) => ({
			...song,
			status: song.stages.map((stage) => stageLabels[stage]).join(" · "),
		})),
		...waiting.map((song) => ({ ...song, status: queueStatus(song) })),
	];
	return (
		<section
			aria-label="Catalog metadata queue"
			className={cn(
				"min-w-0 rounded-xl border border-border bg-card px-3 py-2 text-xs",
				className,
			)}
		>
			<div className="flex items-center gap-2 font-medium">
				{songs.length > 0 && (
					<Loader2
						aria-hidden="true"
						className="size-3.5 shrink-0 text-primary motion-safe:animate-spin"
					/>
				)}
				<span className="flex-1 truncate">Catalog queue</span>
			</div>
			<p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
				{rows.length
					? `${songs.length} fetching · ${waiting.length} waiting`
					: "Queue empty"}
			</p>
			{rows.length > 0 && (
				<ScrollArea viewportClassName="max-h-28">
					<ul className="flex flex-col gap-1.5 pt-2 pr-2">
						{rows.map(({ videoId, title, status }) => {
							const label =
								cachedCatalogTrack(videoId)?.title || title || videoId;
							return (
								<li className="min-w-0" key={videoId}>
									<div className="truncate" title={`${label} · ${videoId}`}>
										{label}
									</div>
									<div
										className="truncate text-[11px] text-muted-foreground"
										title={status}
									>
										{status}
									</div>
								</li>
							);
						})}
					</ul>
				</ScrollArea>
			)}
		</section>
	);
}

export function CatalogActivityPanel({ className }: { className?: string }) {
	const [{ developerMode, showCatalogQueue }] = useSettings();
	return developerMode && showCatalogQueue ? (
		<ActiveCatalogActivity className={className} />
	) : null;
}
