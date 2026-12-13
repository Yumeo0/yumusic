import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
	ChevronDown,
	ChevronUp,
	Database,
	Eye,
	EyeOff,
	GripVertical,
	HardDrive,
	LogIn,
	LogOut,
	Trash2,
} from "lucide-react";
import { type CSSProperties, type DragEvent, useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { UpdatesSection } from "@/components/app/updates";
import { StorageManagerDialog } from "@/components/settings/storage-manager-dialog";
import { SyncSection } from "@/components/settings/sync-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	DOWNLOAD_QUALITY_LABELS,
	DOWNLOAD_QUALITY_TARGET_BITRATES,
	type DownloadQuality,
} from "@/lib/downloads/download-quality";
import { useDownloads } from "@/lib/downloads/downloads";
import {
	LYRICS_KIND_LABELS,
	type LyricsProviderId,
	lyricsProvider,
} from "@/lib/lyrics/lyrics-providers";
import { useCatalogAdmin } from "@/lib/music/catalog-moderation";
import { updaterSupported } from "@/lib/services/updater";
import { useListenBrainzAccount } from "@/lib/services/use-listenbrainz-account";
import { showHomeSection } from "@/lib/stores/home-sections";
import {
	CROSSFADE_MAX_SECONDS,
	CROSSFADE_MIN_SECONDS,
	clampCrossfadeSeconds,
	MAX_PARALLEL_DOWNLOADS,
	useSettings,
} from "@/lib/stores/settings";
import { proxiedImageUrl } from "@/lib/utils/tauri";
import { cn, formatBytes, formatDuration } from "@/lib/utils/utils";

const LISTENBRAINZ_TOKEN_URL = "https://listenbrainz.org/settings/#auth-token";
// https://music.youtube.com/watch?v=lQJQvEsVfZ0
const DOWNLOAD_EXAMPLE_SONG = {
	title: "1% Battery Girl (feat. ChiliChill)",
	durationSeconds: 209,
};
const EXAMPLE_ORIGINAL_BITRATE = 256_000;
const DOWNLOAD_QUALITY_OPTIONS = Object.keys(
	DOWNLOAD_QUALITY_LABELS,
) as DownloadQuality[];

interface SettingsPageProps {
	isLoggedIn: boolean;
	userProfile: { name?: string; photo?: string } | null;
	handleLogin: () => void;
	handleLogout: () => void;
}

export default function SettingsPage({
	handleLogin,
	handleLogout,
	isLoggedIn,
	userProfile,
}: SettingsPageProps) {
	const [settings, update] = useSettings();
	const catalogAdmin = useCatalogAdmin(settings.developerMode);
	const { search } = useLocation();
	const { account: listenBrainzAccount, retry: retryListenBrainz } =
		useListenBrainzAccount(settings.listenbrainzToken.trim());
	const downloads = useDownloads();
	const [cleared, setCleared] = useState(false);
	const [storageOpen, setStorageOpen] = useState(false);
	const [showToken, setShowToken] = useState(false);
	const [dragProvider, setDragProvider] = useState<LyricsProviderId | null>(
		null,
	);
	/** Provider order previewed live while dragging; committed on drop. */
	const [dragOrder, setDragOrder] = useState<LyricsProviderId[] | null>(null);

	const reorderProviders = (next: LyricsProviderId[]) =>
		update({ lyricsProviderOrder: next });

	const moveProvider = (id: LyricsProviderId, direction: -1 | 1) => {
		const order = [...settings.lyricsProviderOrder];
		const index = order.indexOf(id);
		const target = index + direction;
		if (index < 0 || target < 0 || target >= order.length) return;
		[order[index], order[target]] = [order[target], order[index]];
		reorderProviders(order);
	};

	// The order rendered while dragging: other rows move out of the way so the
	// drop position is visible before releasing.
	const providerOrder = dragOrder ?? settings.lyricsProviderOrder;

	const startProviderDrag = (id: LyricsProviderId) => {
		setDragProvider(id);
		setDragOrder([...settings.lyricsProviderOrder]);
	};

	/**
	 * Moves the dragged provider to the hovered row — before or after it
	 * depending on which half of the row the pointer is in.
	 */
	const dragProviderOver = (
		event: DragEvent<HTMLLIElement>,
		targetId: LyricsProviderId,
	) => {
		event.preventDefault();
		if (!dragProvider || dragProvider === targetId) return;
		const order = dragOrder ?? settings.lyricsProviderOrder;
		const from = order.indexOf(dragProvider);
		if (from < 0) return;
		const next = order.filter((providerId) => providerId !== dragProvider);
		let insertAt = next.indexOf(targetId);
		if (insertAt < 0) return;
		const rect = event.currentTarget.getBoundingClientRect();
		if (event.clientY > rect.top + rect.height / 2) insertAt += 1;
		if (insertAt === from) return;
		next.splice(insertAt, 0, dragProvider);
		setDragOrder(next);
	};

	const commitProviderDrag = () => {
		if (dragOrder) reorderProviders(dragOrder);
		setDragProvider(null);
		setDragOrder(null);
	};

	const cancelProviderDrag = () => {
		setDragProvider(null);
		setDragOrder(null);
	};

	useEffect(() => {
		if (new URLSearchParams(search).get("section") === "listenbrainz") {
			document.getElementById("listenbrainz-settings")?.scrollIntoView();
		}
	}, [search]);

	const clearCaches = () => {
		for (const key of Object.keys(localStorage)) {
			if (/^yumusic:(playlist:|library:|home:|mbids|mb-artists)/.test(key)) {
				localStorage.removeItem(key);
			}
		}
		setCleared(true);
	};

	return (
		<div className="mx-auto w-full max-w-3xl px-6 pt-6 sm:px-10 sm:pt-10">
			<p className="mb-2 font-mono text-[11px] font-medium tracking-[0.24em] text-primary">
				APP
			</p>
			<h1 className="text-3xl font-bold tracking-tight">Settings</h1>

			{/* Account */}
			<section className="mt-8">
				<h2 className="mb-3 text-sm font-semibold text-foreground">Account</h2>
				<div className="divide-y divide-foreground/6 overflow-hidden rounded-xl border border-foreground/8 bg-card">
					{isLoggedIn ? (
						<div className="flex items-center justify-between gap-6 p-4">
							<div className="flex min-w-0 items-center gap-3">
								{userProfile?.photo ? (
									<img
										alt={userProfile.name}
										className="size-9 shrink-0 rounded-full object-cover"
										src={proxiedImageUrl(userProfile.photo)}
									/>
								) : (
									<div className="grid size-9 shrink-0 place-items-center rounded-full bg-primary/20 text-sm font-semibold text-primary">
										{userProfile?.name?.[0]?.toUpperCase() || "U"}
									</div>
								)}
								<p className="truncate text-sm font-medium">
									{userProfile?.name || "User"}
								</p>
							</div>
							<button
								className="flex h-9 shrink-0 items-center gap-2 rounded-lg px-3.5 text-sm font-medium text-destructive transition-colors duration-150 hover:bg-destructive/10 active:scale-95"
								onClick={handleLogout}
								type="button"
							>
								<LogOut className="size-4" />
								Log Out
							</button>
						</div>
					) : (
						<div className="flex items-center justify-between gap-6 p-4">
							<div className="min-w-0">
								<p className="text-sm font-medium">Not logged in</p>
								<p className="mt-0.5 text-xs text-muted-foreground">
									Log in to see your playlists, mixes and recommendations.
								</p>
							</div>
							<button
								className="flex h-9 shrink-0 items-center gap-2 rounded-lg bg-primary px-3.5 text-sm font-semibold text-primary-foreground transition-all duration-150 hover:brightness-110 active:scale-95"
								onClick={handleLogin}
								type="button"
							>
								<LogIn className="size-4" />
								Log In
							</button>
						</div>
					)}
				</div>
			</section>

			<SyncSection />

			{/* Home feed */}
			<section className="mt-8">
				<h2 className="mb-3 text-sm font-semibold text-foreground">
					Home feed
				</h2>
				<div className="overflow-hidden rounded-xl border border-foreground/8 bg-card">
					<div className="p-4">
						<div className="flex items-start justify-between gap-6">
							<div className="min-w-0">
								<p className="text-sm font-medium">Hidden sections</p>
								<p className="mt-0.5 text-xs text-muted-foreground">
									Use the “…” menu on any home section to hide it. Hidden
									sections can be restored here.
								</p>
							</div>
							{settings.hiddenHomeSections.length > 0 && (
								<button
									className="shrink-0 text-xs font-medium text-primary transition-colors hover:text-primary/80"
									onClick={() => update({ hiddenHomeSections: [] })}
									type="button"
								>
									Restore all
								</button>
							)}
						</div>
						{settings.hiddenHomeSections.length === 0 ? (
							<p className="mt-3 rounded-lg border border-dashed border-foreground/10 px-3 py-2.5 text-xs text-muted-foreground/70">
								No sections are hidden.
							</p>
						) : (
							<ul className="mt-3 space-y-1">
								{settings.hiddenHomeSections.map((title) => (
									<li
										className="flex items-center justify-between gap-3 rounded-lg bg-foreground/4 px-3 py-2"
										key={title}
									>
										<span className="min-w-0 truncate text-sm">{title}</span>
										<button
											aria-label={`Show ${title}`}
											className="flex shrink-0 items-center gap-1 text-xs font-medium text-primary transition-colors hover:text-primary/80"
											onClick={() =>
												update({
													hiddenHomeSections: showHomeSection(
														settings.hiddenHomeSections,
														title,
													),
												})
											}
											type="button"
										>
											<Eye className="size-3.5" />
											Show
										</button>
									</li>
								))}
							</ul>
						)}
					</div>
				</div>
			</section>

			{/* Lyrics */}
			<section className="mt-8">
				<h2 className="mb-3 text-sm font-semibold text-foreground">Lyrics</h2>
				<div className="divide-y divide-foreground/6 overflow-hidden rounded-xl border border-foreground/8 bg-card">
					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Romanize lyrics</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Show a latin reading under each line for Japanese, Chinese and
								Korean lyrics, with extra spacing for readability.
							</p>
						</div>
						<button
							aria-checked={settings.romanizeLyrics}
							aria-label="Toggle romanized lyrics"
							className={cn(
								"relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200",
								settings.romanizeLyrics ? "bg-primary" : "bg-foreground/15",
							)}
							onClick={() =>
								update({ romanizeLyrics: !settings.romanizeLyrics })
							}
							role="switch"
							type="button"
						>
							<span
								className={cn(
									"absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
									settings.romanizeLyrics && "translate-x-5",
								)}
							/>
						</button>
					</div>

					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Prefer synced lyrics</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Word-synced lyrics are preferred over line-synced ones. If the
								top provider only offers plain lyrics, use the highest-priority
								provider that has time-aligned lyrics instead.
							</p>
						</div>
						<button
							aria-checked={settings.preferSyncedLyrics}
							aria-label="Toggle prefer synced lyrics"
							className={cn(
								"relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200",
								settings.preferSyncedLyrics ? "bg-primary" : "bg-foreground/15",
							)}
							onClick={() =>
								update({ preferSyncedLyrics: !settings.preferSyncedLyrics })
							}
							role="switch"
							type="button"
						>
							<span
								className={cn(
									"absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
									settings.preferSyncedLyrics && "translate-x-5",
								)}
							/>
						</button>
					</div>

					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Loose lyrics matching</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								When LRCLIB has nothing for the exact title and artist, also
								search by title alone and accept a length match. More forgiving,
								but can return the wrong version.
							</p>
						</div>
						<button
							aria-checked={settings.lrclibLooseMatch}
							aria-label="Toggle loose lyrics matching"
							className={cn(
								"relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200",
								settings.lrclibLooseMatch ? "bg-primary" : "bg-foreground/15",
							)}
							onClick={() =>
								update({ lrclibLooseMatch: !settings.lrclibLooseMatch })
							}
							role="switch"
							type="button"
						>
							<span
								className={cn(
									"absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
									settings.lrclibLooseMatch && "translate-x-5",
								)}
							/>
						</button>
					</div>

					<div className="p-4">
						<p className="text-sm font-medium">Preferred providers</p>
						<p className="mt-0.5 text-xs text-muted-foreground">
							Drag to reorder, or use the arrows. The highest available provider
							is used first; badges show the lyric detail each one can return.
						</p>
						<ul
							className="mt-3 space-y-1.5"
							onDragOver={(event) => event.preventDefault()}
							onDrop={(event) => {
								event.preventDefault();
								commitProviderDrag();
							}}
						>
							{providerOrder.map((id, index) => (
								<li
									className={cn(
										"flex items-center gap-2 rounded-lg border border-foreground/8 bg-background/40 px-2.5 py-1.5 transition-opacity",
										dragProvider === id && "border-primary/30 opacity-40",
									)}
									draggable
									key={id}
									onDragEnd={cancelProviderDrag}
									onDragOver={(event) => dragProviderOver(event, id)}
									onDragStart={() => startProviderDrag(id)}
								>
									<GripVertical className="size-4 shrink-0 cursor-grab text-muted-foreground/50" />
									<span className="flex-1 text-sm font-medium">
										{lyricsProvider(id).label}
									</span>
									<div className="flex shrink-0 items-center gap-1">
										{lyricsProvider(id).kinds.map((kind) => (
											<span
												className={cn(
													"rounded-full border px-1.5 py-px text-[10px] font-medium",
													kind === "plain"
														? "border-foreground/12 text-muted-foreground"
														: "border-primary/30 text-primary",
												)}
												key={kind}
											>
												{LYRICS_KIND_LABELS[kind]}
											</span>
										))}
									</div>
									<button
										aria-label={`Move ${lyricsProvider(id).label} up`}
										className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-foreground/8 hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
										disabled={index === 0}
										onClick={() => moveProvider(id, -1)}
										type="button"
									>
										<ChevronUp className="size-4" />
									</button>
									<button
										aria-label={`Move ${lyricsProvider(id).label} down`}
										className="grid size-7 place-items-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-foreground/8 hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
										disabled={index === settings.lyricsProviderOrder.length - 1}
										onClick={() => moveProvider(id, 1)}
										type="button"
									>
										<ChevronDown className="size-4" />
									</button>
								</li>
							))}
						</ul>
					</div>
				</div>
			</section>

			{/* Song titles */}
			<section className="mt-10">
				<h2 className="mb-3 text-sm font-semibold text-foreground">
					Song titles
				</h2>
				<div className="divide-y divide-foreground/6 overflow-hidden rounded-xl border border-foreground/8 bg-card">
					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Dual-language titles</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Some tracks pair an original and a translated title or artist
								name, e.g. "本能スピード - Instinctive Speed". Choose which part
								to show.
							</p>
						</div>
						<div className="flex shrink-0 overflow-hidden rounded-full border border-foreground/12">
							{(
								[
									["both", "Both"],
									["original", "Original"],
									["translation", "Translation"],
								] as const
							).map(([mode, label]) => (
								<button
									className={cn(
										"h-8 px-3 text-xs font-medium transition-colors duration-200",
										settings.titleMode === mode
											? "bg-primary text-primary-foreground"
											: "text-muted-foreground hover:text-foreground",
									)}
									key={mode}
									onClick={() => update({ titleMode: mode })}
									type="button"
								>
									{label}
								</button>
							))}
						</div>
					</div>
					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Clean up titles</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Strip noise from the end of titles, e.g. "美人局 covered by
								藍月なくる" → "美人局".
							</p>
						</div>
						<button
							aria-checked={settings.cleanTitles}
							aria-label="Toggle title cleanup"
							className={cn(
								"relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200",
								settings.cleanTitles ? "bg-primary" : "bg-foreground/15",
							)}
							onClick={() => update({ cleanTitles: !settings.cleanTitles })}
							role="switch"
							type="button"
						>
							<span
								className={cn(
									"absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
									settings.cleanTitles && "translate-x-5",
								)}
							/>
						</button>
					</div>
				</div>
			</section>

			{/* Playback */}
			<section className="mt-10">
				<h2 className="mb-3 text-sm font-semibold text-foreground">Playback</h2>
				<div className="divide-y divide-foreground/6 overflow-hidden rounded-xl border border-foreground/8 bg-card">
					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Autoplay</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Keep playing similar songs when the queue ends, instead of
								stopping after the last track.
							</p>
						</div>
						<button
							aria-checked={settings.autoplay}
							aria-label="Toggle autoplay"
							className={cn(
								"relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200",
								settings.autoplay ? "bg-primary" : "bg-foreground/15",
							)}
							onClick={() => update({ autoplay: !settings.autoplay })}
							role="switch"
							type="button"
						>
							<span
								className={cn(
									"absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
									settings.autoplay && "translate-x-5",
								)}
							/>
						</button>
					</div>
					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Crossfade</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Blend the end of a song into the start of the next one instead
								of cutting between tracks. Needs an upcoming song from the queue
								or autoplay.
							</p>
						</div>
						<button
							aria-checked={settings.crossfade}
							aria-label="Toggle crossfade"
							className={cn(
								"relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200",
								settings.crossfade ? "bg-primary" : "bg-foreground/15",
							)}
							onClick={() => update({ crossfade: !settings.crossfade })}
							role="switch"
							type="button"
						>
							<span
								className={cn(
									"absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
									settings.crossfade && "translate-x-5",
								)}
							/>
						</button>
					</div>
					{settings.crossfade && (
						<div className="p-4">
							<div className="flex items-center justify-between gap-6">
								<label
									className="text-sm font-medium"
									htmlFor="crossfade-length"
								>
									Crossfade length
								</label>
								<span className="font-mono text-xs text-muted-foreground tabular-nums">
									{settings.crossfadeSeconds}s
								</span>
							</div>
							<input
								className="range-fx mt-3 w-full"
								id="crossfade-length"
								max={CROSSFADE_MAX_SECONDS}
								min={CROSSFADE_MIN_SECONDS}
								onChange={(event) =>
									update({
										crossfadeSeconds: clampCrossfadeSeconds(
											Number(event.target.value),
										),
									})
								}
								step={1}
								style={
									{
										"--vol":
											(settings.crossfadeSeconds - CROSSFADE_MIN_SECONDS) /
											(CROSSFADE_MAX_SECONDS - CROSSFADE_MIN_SECONDS),
									} as CSSProperties
								}
								type="range"
								value={settings.crossfadeSeconds}
							/>
							<p className="mt-2 text-xs text-muted-foreground">
								Seconds of overlap. The next song starts this much before the
								current one ends.
							</p>
						</div>
					)}
					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Watch history</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Report played songs to your YouTube watch history, including the
								watched progress — the same pings the web player sends.
							</p>
						</div>
						<button
							aria-checked={settings.watchHistory}
							aria-label="Toggle watch history reporting"
							className={cn(
								"relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200",
								settings.watchHistory ? "bg-primary" : "bg-foreground/15",
							)}
							onClick={() => update({ watchHistory: !settings.watchHistory })}
							role="switch"
							type="button"
						>
							<span
								className={cn(
									"absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
									settings.watchHistory && "translate-x-5",
								)}
							/>
						</button>
					</div>
				</div>
			</section>

			{/* ListenBrainz */}
			<section className="mt-10 scroll-mt-8" id="listenbrainz-settings">
				<h2 className="mb-3 text-sm font-semibold text-foreground">
					ListenBrainz
				</h2>
				<div className="divide-y divide-foreground/6 overflow-hidden rounded-xl border border-foreground/8 bg-card">
					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Scrobbling</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Send your plays to ListenBrainz. Tracks are matched on
								MusicBrainz and submitted with their recording ID so they land
								in your history correctly.
							</p>
						</div>
						<button
							aria-checked={settings.listenbrainz}
							aria-label="Toggle ListenBrainz scrobbling"
							className={cn(
								"relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200",
								settings.listenbrainz ? "bg-primary" : "bg-foreground/15",
							)}
							onClick={() => update({ listenbrainz: !settings.listenbrainz })}
							role="switch"
							type="button"
						>
							<span
								className={cn(
									"absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
									settings.listenbrainz && "translate-x-5",
								)}
							/>
						</button>
					</div>
					<div className="p-4">
						<label className="text-sm font-medium" htmlFor="lb-token">
							User token
						</label>
						<p className="mt-0.5 text-xs text-muted-foreground">
							Copy the token from your{" "}
							<a
								className="text-primary underline underline-offset-2 hover:brightness-110"
								href={LISTENBRAINZ_TOKEN_URL}
								onClick={(event) => {
									event.preventDefault();
									void openUrl(LISTENBRAINZ_TOKEN_URL);
								}}
							>
								ListenBrainz settings
							</a>{" "}
							(it's listed under "User token").
						</p>
						<div className="relative mt-2 max-w-sm">
							<Input
								autoComplete="off"
								className="pr-10 font-mono"
								id="lb-token"
								onChange={(event) =>
									update({ listenbrainzToken: event.target.value.trim() })
								}
								placeholder="Paste your ListenBrainz token"
								type={showToken ? "text" : "password"}
								value={settings.listenbrainzToken}
							/>
							<button
								aria-label={showToken ? "Hide token" : "Show token"}
								className="absolute top-1/2 right-1.5 grid size-7 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition-colors duration-150 hover:bg-foreground/8 hover:text-foreground"
								onClick={() => setShowToken((value) => !value)}
								title={showToken ? "Hide token" : "Show token"}
								type="button"
							>
								{showToken ? (
									<EyeOff className="size-4" />
								) : (
									<Eye className="size-4" />
								)}
							</button>
						</div>
						<p
							className={cn(
								"mt-1.5 text-xs",
								listenBrainzAccount.status === "connected"
									? "text-primary"
									: listenBrainzAccount.status === "invalid"
										? "text-destructive"
										: "text-muted-foreground/70",
							)}
							role="status"
						>
							{listenBrainzAccount.status === "connected" &&
								`Connected as ${listenBrainzAccount.username}.`}
							{listenBrainzAccount.status === "checking" && "Verifying token…"}
							{listenBrainzAccount.status === "invalid" &&
								"ListenBrainz rejected this token. Check that you copied it correctly."}
							{listenBrainzAccount.status === "unavailable" &&
								"Could not reach ListenBrainz."}
						</p>
						{listenBrainzAccount.status === "unavailable" && (
							<Button onClick={retryListenBrainz} size="xs" variant="outline">
								Retry
							</Button>
						)}
					</div>
				</div>
			</section>

			{/* Discord */}
			<section className="mt-10">
				<h2 className="mb-3 text-sm font-semibold text-foreground">Discord</h2>
				<div className="divide-y divide-foreground/6 overflow-hidden rounded-xl border border-foreground/8 bg-card">
					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Rich presence</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Show the song you're listening to on your Discord profile, with
								cover art and links to the song, album and artist. Discord must
								be installed and signed in on Android, or running on desktop.
								Presence is hidden after 15 minutes of paused playback.
							</p>
						</div>
						<button
							aria-checked={settings.discordRpc}
							aria-label="Toggle Discord rich presence"
							className={cn(
								"relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200",
								settings.discordRpc ? "bg-primary" : "bg-foreground/15",
							)}
							onClick={() => update({ discordRpc: !settings.discordRpc })}
							role="switch"
							type="button"
						>
							<span
								className={cn(
									"absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
									settings.discordRpc && "translate-x-5",
								)}
							/>
						</button>
					</div>
				</div>
			</section>

			{/* Storage */}
			<section className="mt-10">
				<h2 className="mb-3 text-sm font-semibold text-foreground">Storage</h2>
				<div className="divide-y divide-foreground/6 overflow-hidden rounded-xl border border-foreground/8 bg-card">
					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Synced caches</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Clear the locally stored playlists and artist data. They will be
								fetched again on next visit.
							</p>
						</div>
						<button
							className={cn(
								"flex h-9 shrink-0 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors duration-200",
								cleared
									? "border-primary/40 text-primary"
									: "border-foreground/12 text-muted-foreground hover:border-destructive/40 hover:text-destructive",
							)}
							onClick={() => {
								clearCaches();
							}}
							type="button"
						>
							<Trash2 className="size-4" />
							{cleared ? "Cleared" : "Clear"}
						</button>
					</div>
					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Downloads</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Songs saved on this device for offline playback. Open the
								storage manager to remove them.
							</p>
						</div>
						<button
							className="flex h-9 shrink-0 items-center gap-2 rounded-full border border-foreground/12 px-4 text-sm font-medium text-muted-foreground transition-colors duration-200 hover:border-primary/40 hover:text-foreground"
							onClick={() => setStorageOpen(true)}
							type="button"
						>
							<HardDrive className="size-4" />
							Manage
							{downloads.totalBytes > 0
								? ` · ${formatBytes(downloads.totalBytes)}`
								: ""}
						</button>
					</div>
					<div className="p-4">
						<p className="text-sm font-medium" id="download-quality-label">
							Download quality
						</p>
						<ToggleGroup<DownloadQuality>
							aria-describedby="download-quality-description"
							aria-labelledby="download-quality-label"
							className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-4"
							onValueChange={([quality]) => {
								if (quality) update({ downloadQuality: quality });
							}}
							value={[settings.downloadQuality]}
						>
							{DOWNLOAD_QUALITY_OPTIONS.map((quality) => {
								const original = quality === "original";
								const bitrate = original
									? EXAMPLE_ORIGINAL_BITRATE
									: DOWNLOAD_QUALITY_TARGET_BITRATES[quality];
								const size = formatBytes(
									(bitrate * DOWNLOAD_EXAMPLE_SONG.durationSeconds) / 8,
								);
								return (
									<Toggle
										className="flex flex-col items-start gap-0.5 rounded-xl bg-foreground/5 px-3 py-2 text-sm text-muted-foreground hover:bg-foreground/10 data-pressed:bg-primary/15 data-pressed:text-primary"
										key={quality}
										value={quality}
									>
										<span className="font-medium">
											{DOWNLOAD_QUALITY_LABELS[quality]}
										</span>
										<span className="text-xs tabular-nums">
											{original ? "e.g." : "≈"} {size}
										</span>
									</Toggle>
								);
							})}
						</ToggleGroup>
						<p
							className="mt-2 text-xs text-muted-foreground"
							id="download-quality-description"
						>
							Estimates for “{DOWNLOAD_EXAMPLE_SONG.title}” (
							{formatDuration(DOWNLOAD_EXAMPLE_SONG.durationSeconds)}). Actual
							sizes vary by source. The Original example uses{" "}
							{EXAMPLE_ORIGINAL_BITRATE / 1000} kbps.
						</p>
					</div>
					<div className="p-4">
						<div className="flex items-center justify-between gap-6">
							<label
								className="text-sm font-medium"
								htmlFor="parallel-downloads"
							>
								Parallel downloads
							</label>
							<span className="font-mono text-xs text-muted-foreground tabular-nums">
								{settings.parallelDownloads}
							</span>
						</div>
						<input
							aria-describedby="parallel-downloads-description"
							className="range-fx mt-3 w-full"
							id="parallel-downloads"
							max={MAX_PARALLEL_DOWNLOADS}
							min={1}
							onChange={(event) =>
								update({ parallelDownloads: event.currentTarget.valueAsNumber })
							}
							step={1}
							style={
								{
									"--vol":
										(settings.parallelDownloads - 1) /
										(MAX_PARALLEL_DOWNLOADS - 1),
								} as CSSProperties
							}
							type="range"
							value={settings.parallelDownloads}
						/>
						<p
							className="mt-2 text-xs text-muted-foreground"
							id="parallel-downloads-description"
						>
							Maximum songs to download at once on this device.
						</p>
					</div>
				</div>
			</section>

			{/* Updates (desktop only — the plugin doesn't exist on mobile) */}
			{updaterSupported() && <UpdatesSection />}

			{/* Developer */}
			<section className="mt-10">
				<h2 className="mb-3 text-sm font-semibold text-foreground">
					Developer
				</h2>
				<div className="divide-y divide-foreground/6 overflow-hidden rounded-xl border border-foreground/8 bg-card">
					<div className="flex items-center justify-between gap-6 p-4">
						<div className="min-w-0">
							<p className="text-sm font-medium">Developer mode</p>
							<p className="mt-0.5 text-xs text-muted-foreground">
								Enable extra copy actions in song menus and developer tools.
							</p>
						</div>
						<button
							aria-checked={settings.developerMode}
							aria-label="Toggle developer mode"
							className={cn(
								"relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200",
								settings.developerMode ? "bg-primary" : "bg-foreground/15",
							)}
							onClick={() => update({ developerMode: !settings.developerMode })}
							role="switch"
							type="button"
						>
							<span
								className={cn(
									"absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
									settings.developerMode && "translate-x-5",
								)}
							/>
						</button>
					</div>
					{settings.developerMode && (
						<>
							<div className="flex items-center justify-between gap-6 p-4">
								<div className="min-w-0">
									<p className="text-sm font-medium">Show Edited tag</p>
									<p className="mt-0.5 text-xs text-muted-foreground">
										Show an Edited badge next to songs that have published
										catalog corrections.
									</p>
								</div>
								<button
									aria-checked={settings.showEditedBadge}
									aria-label="Toggle Edited tag on corrected songs"
									className={cn(
										"relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200",
										settings.showEditedBadge
											? "bg-primary"
											: "bg-foreground/15",
									)}
									onClick={() =>
										update({ showEditedBadge: !settings.showEditedBadge })
									}
									role="switch"
									type="button"
								>
									<span
										className={cn(
											"absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
											settings.showEditedBadge && "translate-x-5",
										)}
									/>
								</button>
							</div>
							<div className="flex items-center justify-between gap-6 p-4">
								<div className="min-w-0">
									<p className="text-sm font-medium">Show catalog queue</p>
									<p className="mt-0.5 text-xs text-muted-foreground">
										Show metadata lookup and Supabase sync activity above
										downloads.
									</p>
								</div>
								<button
									aria-checked={settings.showCatalogQueue}
									aria-label="Toggle catalog queue panel"
									className={cn(
										"relative h-6 w-11 shrink-0 rounded-full transition-colors duration-200",
										settings.showCatalogQueue
											? "bg-primary"
											: "bg-foreground/15",
									)}
									onClick={() =>
										update({ showCatalogQueue: !settings.showCatalogQueue })
									}
									role="switch"
									type="button"
								>
									<span
										className={cn(
											"absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform duration-200",
											settings.showCatalogQueue && "translate-x-5",
										)}
									/>
								</button>
							</div>
						</>
					)}
					{settings.developerMode && catalogAdmin && (
						<div className="flex flex-wrap items-center justify-between gap-3 p-4">
							<div>
								<p className="text-sm font-medium">Music catalog</p>
								<p className="mt-0.5 text-xs text-muted-foreground">
									Review corrections and manage catalog entries and
									contributors.
								</p>
							</div>
							<Button
								render={<Link to="/settings/catalog" />}
								size="sm"
								variant="outline"
							>
								<Database data-icon="inline-start" />
								Open catalog admin
							</Button>
						</div>
					)}
				</div>
			</section>

			<StorageManagerDialog onOpenChange={setStorageOpen} open={storageOpen} />
		</div>
	);
}
