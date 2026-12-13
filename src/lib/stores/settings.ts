import { useEffect, useState } from "react";
import {
	DEFAULT_DOWNLOAD_QUALITY,
	type DownloadQuality,
	normalizeDownloadQuality,
} from "../downloads/download-quality";
import {
	DEFAULT_LYRICS_PROVIDER_ORDER,
	type LyricsProviderId,
	normalizeProviderOrder,
} from "../lyrics/lyrics-providers";
import { normalizeRepeatMode, type RepeatMode } from "../player/repeat";
import { notifySyncChange } from "../sync/events";
import type { TitleMode } from "../utils/title";
import { normalizeHiddenHomeSections } from "./home-sections";

/** Crossfade length bounds, in seconds. */
export const CROSSFADE_MIN_SECONDS = 1;
export const CROSSFADE_MAX_SECONDS = 12;
export const CROSSFADE_DEFAULT_SECONDS = 3;
export const MAX_PARALLEL_DOWNLOADS = 8;
const DEFAULT_PARALLEL_DOWNLOADS = 4;

/** Keeps a stored crossfade length usable even if localStorage was edited. */
export function clampCrossfadeSeconds(value: unknown): number {
	const seconds = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(seconds)) return CROSSFADE_DEFAULT_SECONDS;
	return Math.round(
		Math.min(CROSSFADE_MAX_SECONDS, Math.max(CROSSFADE_MIN_SECONDS, seconds)),
	);
}

export interface Settings {
	romanizeLyrics: boolean;
	discordRpc: boolean;
	titleMode: TitleMode;
	cleanTitles: boolean;
	listenbrainz: boolean;
	listenbrainzToken: string;
	/** Lyrics providers in priority order (highest first). */
	lyricsProviderOrder: LyricsProviderId[];
	/** Prefer a provider that has synced (time-aligned) lyrics. */
	preferSyncedLyrics: boolean;
	/** LRCLIB: also search by title alone when artist+title finds nothing. */
	lrclibLooseMatch: boolean;
	/** Home-feed section titles the user chose to hide. */
	hiddenHomeSections: string[];
	/** Keep playing similar songs when the queue ends. */
	autoplay: boolean;
	/** Repeat the current song, the whole queue, or neither. */
	repeatMode: RepeatMode;
	/** Fade the end of a song into the start of the next one. */
	crossfade: boolean;
	/** Crossfade overlap length in seconds (clamped to the CROSSFADE_* bounds). */
	crossfadeSeconds: number;
	/**
	 * Playlists kept downloaded: whenever their songs are loaded, tracks that
	 * are not stored yet are queued automatically.
	 */
	downloadedPlaylists: string[];
	parallelDownloads: number;
	downloadQuality: DownloadQuality;
	/** Report played songs (with progress) to the YouTube watch history. */
	watchHistory: boolean;
	/** Show extra debugging controls and developer options. */
	developerMode: boolean;
	/** Show an Edited badge on songs with manual catalog edits (requires developerMode). */
	showEditedBadge: boolean;
	/** Show the background catalog activity queue panel (requires developerMode). */
	showCatalogQueue: boolean;
}

const SETTINGS_KEY = "yumusic:settings:v1";
const SETTINGS_EVENT = "yumusic:settings-changed";
const DEFAULTS: Settings = {
	romanizeLyrics: true,
	discordRpc: false,
	titleMode: "original",
	cleanTitles: true,
	listenbrainz: false,
	listenbrainzToken: "",
	lyricsProviderOrder: [...DEFAULT_LYRICS_PROVIDER_ORDER],
	preferSyncedLyrics: true,
	lrclibLooseMatch: true,
	hiddenHomeSections: [],
	autoplay: true,
	repeatMode: "off",
	crossfade: true,
	crossfadeSeconds: CROSSFADE_DEFAULT_SECONDS,
	downloadedPlaylists: [],
	parallelDownloads: DEFAULT_PARALLEL_DOWNLOADS,
	downloadQuality: DEFAULT_DOWNLOAD_QUALITY,
	watchHistory: true,
	developerMode: false,
	showEditedBadge: false,
	showCatalogQueue: false,
};

export function getSettings(): Settings {
	try {
		const raw = localStorage.getItem(SETTINGS_KEY);
		if (!raw) return { ...DEFAULTS };
		const parsed = JSON.parse(raw) as Partial<Settings> & {
			/** Pre-generic list flag, migrated on read. */
			hideTodaysBiggestHits?: boolean;
		};
		const { hideTodaysBiggestHits, ...stored } = parsed;
		return {
			...DEFAULTS,
			...stored,
			repeatMode: normalizeRepeatMode(stored.repeatMode),
			hiddenHomeSections: normalizeHiddenHomeSections(
				stored.hiddenHomeSections,
				hideTodaysBiggestHits,
			),
			lyricsProviderOrder: normalizeProviderOrder(parsed.lyricsProviderOrder),
			crossfadeSeconds: clampCrossfadeSeconds(parsed.crossfadeSeconds),
			downloadQuality: normalizeDownloadQuality(stored.downloadQuality),
			parallelDownloads:
				typeof stored.parallelDownloads === "number" &&
				Number.isFinite(stored.parallelDownloads)
					? Math.round(
							Math.min(
								MAX_PARALLEL_DOWNLOADS,
								Math.max(1, stored.parallelDownloads),
							),
						)
					: DEFAULT_PARALLEL_DOWNLOADS,
			downloadedPlaylists: Array.isArray(parsed.downloadedPlaylists)
				? parsed.downloadedPlaylists.filter(
						(id): id is string => typeof id === "string",
					)
				: [],
			developerMode:
				typeof stored.developerMode === "boolean"
					? stored.developerMode
					: DEFAULTS.developerMode,
			showEditedBadge:
				typeof stored.showEditedBadge === "boolean"
					? stored.showEditedBadge
					: DEFAULTS.showEditedBadge,
			showCatalogQueue:
				typeof stored.showCatalogQueue === "boolean"
					? stored.showCatalogQueue
					: DEFAULTS.showCatalogQueue,
		};
	} catch {
		return { ...DEFAULTS };
	}
}

function notifySettingsChange() {
	window.dispatchEvent(new Event(SETTINGS_EVENT));
	notifySyncChange();
}

export function replaceSettings(settings: Settings) {
	localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
	notifySettingsChange();
}

export function updateSettings(patch: Partial<Settings>): Settings {
	const next = { ...getSettings(), ...patch };
	try {
		replaceSettings(next);
	} catch {
		notifySettingsChange();
	}
	return next;
}

export function subscribeToSettings(listener: () => void) {
	window.addEventListener(SETTINGS_EVENT, listener);
	window.addEventListener("storage", listener);
	return () => {
		window.removeEventListener(SETTINGS_EVENT, listener);
		window.removeEventListener("storage", listener);
	};
}

/** Reactive settings bound to localStorage. */
export function useSettings(): [Settings, (patch: Partial<Settings>) => void] {
	const [settings, setSettings] = useState<Settings>(getSettings);

	useEffect(() => subscribeToSettings(() => setSettings(getSettings())), []);

	return [settings, updateSettings];
}
