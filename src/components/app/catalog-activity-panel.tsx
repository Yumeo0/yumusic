import { Loader2 } from "lucide-react";
import { useSyncExternalStore } from "react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cachedCatalogTrack } from "@/lib/music/catalog";
import {
	type CatalogActivityStage,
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

function ActiveCatalogActivity({ className }: { className?: string }) {
	const { songs, wait } = useSyncExternalStore(
		watchCatalogActivity,
		catalogActivitySnapshot,
		catalogActivitySnapshot,
	);
	if (!songs.length && !wait) return null;
	const retryTime = wait?.resumeAt ? new Date(wait.resumeAt) : undefined;
	const timeLabel = retryTime?.toLocaleTimeString(undefined, {
		hour: "numeric",
		minute: "2-digit",
		second: "2-digit",
	});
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
				<span className="flex-1 truncate">
					{songs.length ? "Fetching metadata" : "Catalog queue"}
				</span>
				{songs.length > 0 && (
					<span className="text-muted-foreground tabular-nums">
						{songs.length}
					</span>
				)}
			</div>
			{wait && (
				<p
					className="mt-1 text-[11px] text-muted-foreground"
					title={retryTime?.toLocaleString()}
				>
					{wait.songCount} {wait.songCount === 1 ? "song" : "songs"} waiting.{" "}
					{wait.reason === "account"
						? "Waiting for account sync."
						: wait.reason === "limit"
							? `Catalog limit reached. Resumes at ${timeLabel}.`
							: `Next retry at ${timeLabel}.`}
				</p>
			)}
			{songs.length > 0 && (
				<ScrollArea viewportClassName="max-h-28">
					<ul className="flex flex-col gap-1.5 pt-2 pr-2">
						{songs.map(({ videoId, title, stages }) => {
							const label =
								cachedCatalogTrack(videoId)?.title || title || videoId;
							const status = stages
								.map((stage) => stageLabels[stage])
								.join(" · ");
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
	const [{ developerMode }] = useSettings();
	return developerMode ? <ActiveCatalogActivity className={className} /> : null;
}
