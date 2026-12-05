import { afterEach, expect, spyOn, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { type Innertube, YTNodes } from "youtubei.js/web";
import * as musicCatalog from "../music/catalog";
import * as catalogBrowse from "../music/catalog-browse";
import * as trackSource from "../player/track-source";
import * as youtubeSession from "../youtube/client-session";
import {
	wrappedAlbumCover,
	wrappedChapterCovers,
	wrappedCoverSources,
} from "./artwork";
import * as catalog from "./catalog";
import {
	wrappedArtistLabel,
	wrappedArtistNames,
	wrappedCreditFormatter,
	wrappedRecapWithSoundtrackNames,
	wrappedTitleLabel,
	wrappedTrackLabel,
	wrappedTrackNames,
	wrappedTrackTitle,
} from "./display";
import { generateWrapped } from "./generate";
import * as highlights from "./highlights";
import * as history from "./history";
import { loadWrappedHistory, type WrappedListen } from "./history";
import {
	fillAlbumTitles,
	fillListeningTime,
	makeInsights,
	WrappedMetadata,
} from "./insights";
import * as library from "./library";
import { wrappedPreviewSnapshot } from "./preview-fixture";
import { type WrappedAudioState, WrappedPreviewPlayer } from "./preview-player";
import { eligibleWrappedYear, wrappedRange } from "./range";
import {
	loadWrappedArtistChannels,
	withWrappedArtistProfile,
	wrappedArtistPortraitCandidates,
	wrappedRankedArtistProfiles,
} from "./ranking-artwork";
import { WRAPPED_RARITY_TIERS, wrappedRarity } from "./rarity";
import { makeRecap, type Track } from "./recap";
import {
	isAutomaticWrapped,
	isWrappedId,
	newSavedWrapped,
	readWrappedSnapshot,
	yearlyWrappedId,
} from "./saved";
import { WRAPPED_SECTIONS } from "./sections";
import * as soundtrack from "./soundtrack";
import {
	matchWrappedSongs,
	wrappedAlbumCandidates,
	wrappedSongCandidates,
} from "./soundtrack";
import {
	nextGenreCue,
	wrappedChapters,
	wrappedSoundtrack,
	wrappedStorySoundtrack,
} from "./story";
import { ensureYearlyWrapped } from "./yearly";

const realFetch = globalThis.fetch;
const user = "fixture-listener";
const recording = (index: number) =>
	`00000000-0000-0000-0000-${String(index).padStart(12, "0")}`;

afterEach(() => {
	globalThis.fetch = realFetch;
});

function stubFetch(respond: (url: URL, init?: RequestInit) => Response) {
	globalThis.fetch = ((input, init) =>
		Promise.resolve(
			respond(new URL(input instanceof Request ? input.url : input), init),
		)) as typeof fetch;
}

test("the newest eligible Wrapped year changes at local midnight on December 1", () => {
	expect(eligibleWrappedYear(new Date(2026, 10, 30, 23, 59, 59))).toBe(2025);
	expect(eligibleWrappedYear(new Date(2026, 11, 1))).toBe(2026);
	expect(eligibleWrappedYear(new Date(2027, 0, 1))).toBe(2026);
});

test("automatic yearly Wraps share a UUID across devices for the same listener and year", async () => {
	const id = await yearlyWrappedId(user, 2026);
	expect(isWrappedId(id)).toBe(true);
	expect(await yearlyWrappedId(user, 2026)).toBe(id);
	expect(await yearlyWrappedId(user, 2025)).not.toBe(id);
	expect(await yearlyWrappedId("different-listener", 2026)).not.toBe(id);
});

test("the saved ID distinguishes automatic and custom Wraps for the same dates", async () => {
	const summary = {
		id: await yearlyWrappedId(user, 2026),
		username: user,
		from: "2026-01-01",
		through: "2026-12-31",
	};
	expect(await isAutomaticWrapped(summary)).toBe(true);
	expect(
		await isAutomaticWrapped({ ...summary, id: crypto.randomUUID() }),
	).toBe(false);
	expect(
		await isAutomaticWrapped({ ...summary, username: "different-listener" }),
	).toBe(false);
});

test("the automatic Wrap saves all sections and calculates the optional insights", async () => {
	const now = new Date(2026, 11, 12);
	const listen: WrappedListen = {
		at: new Date(2026, 11, 4, 17).getTime() / 1000,
		title: "A song",
		trackName: "A song",
		credit: "An artist",
		artists: [{ name: "An artist" }],
		album: "An album",
		durationSeconds: 180,
	};
	const customReport = {
		id: crypto.randomUUID(),
		username: user,
		createdAt: now.toISOString(),
		from: "2026-01-01",
		through: "2026-12-12",
		total: 20,
		scope: "device",
		pending: false,
	};
	const list = spyOn(library, "listSavedWraps").mockResolvedValue([
		customReport,
	]);
	const load = spyOn(history, "loadWrappedHistory").mockResolvedValue([
		listen,
		{ ...listen, at: listen.at + 210 },
	]);
	const save = spyOn(library, "saveWrapped").mockResolvedValue(undefined);
	try {
		const signal = new AbortController().signal;
		const progress: string[] = [];
		expect(
			await ensureYearlyWrapped(
				null,
				user,
				"token",
				now,
				signal,
				(id, detail) => {
					expect(id).toBeDefined();
					progress.push(detail);
				},
			),
		).toBe(true);
		expect(progress[0]).toBe("Loading your listening history…");
		expect(progress.at(-1)).toBe("Saving your Wrapped…");
		const report = save.mock.calls[0]?.[1];
		const snapshot = report?.snapshot;
		const automaticId = await yearlyWrappedId(user, 2026);
		expect(report?.summary.id).toBe(automaticId);
		expect(snapshot?.sections).toEqual(WRAPPED_SECTIONS.map(({ id }) => id));
		expect(snapshot?.recap.habitsTrackIds[0]).toBe(snapshot?.recap.songs[0].id);
		expect(snapshot?.recap.replay?.track.id).toBe(snapshot?.recap.songs[0].id);
		expect(snapshot?.insights.eras).toBeDefined();
		list.mockResolvedValue([
			customReport,
			{ ...customReport, id: automaticId },
		]);
		expect(await ensureYearlyWrapped(null, user, "token", now, signal)).toBe(
			true,
		);
		expect(load).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledTimes(1);
	} finally {
		list.mockRestore();
		load.mockRestore();
		save.mockRestore();
	}
});

test("the developer fixture opens every chapter with each rarity scene", () => {
	for (const { scene } of WRAPPED_RARITY_TIERS) {
		const { recap, insights, sections, range } = wrappedPreviewSnapshot(scene);
		const chapters = wrappedChapters(user, recap, insights, sections, range);
		expect(chapters.map(({ id }) => id)).toEqual([
			"opening",
			...WRAPPED_SECTIONS.map(({ id }) => id),
			"finale",
		]);
		expect(chapters.find(({ id }) => id === "rarity")?.rarity?.scene).toBe(
			scene,
		);
		expect(
			chapters.find(({ id }) => id === "habits")?.listeningDay?.peakHour,
		).toBe(15);
		expect(chapters.find(({ id }) => id === "eras")?.releaseEras?.age).toBe(28);
		const genres = chapters.find(({ id }) => id === "genres");
		expect(genres?.genreRoute?.stops).toHaveLength(5);
		expect(genres).toMatchObject({
			headline: "Top Genre Radio",
			label: "Top Genre Radio",
			caption: expect.stringMatching(
				/^Dream pop led your genre mix with .+ of genre-tagged listening\.$/,
			),
		});
	}
});

test("Wrapped requests larger archived covers with smaller fallbacks", () => {
	const prefix = `https://coverartarchive.org/release/${recording(1)}/1234`;
	const thumbnail = `${prefix}-250.jpg`;
	expect(wrappedCoverSources(thumbnail, 1)).toEqual([
		`${prefix}-500.jpg`,
		thumbnail,
	]);
	expect(wrappedCoverSources(thumbnail, 2)).toEqual([
		`${prefix}-1200.jpg`,
		`${prefix}-500.jpg`,
		thumbnail,
	]);
	const other = "https://example.com/album-250.jpg";
	expect(wrappedCoverSources(other, 2)).toEqual([other]);
});

test("a saved soundtrack supplies missing song artwork without changing the saved cue key", () => {
	const { recap, insights, range } = wrappedPreviewSnapshot("eclipse");
	const first = { ...recap.songs[0], cover: undefined, videoId: undefined };
	const report = { ...recap, songs: [first, ...recap.songs.slice(1)] };
	const openingCue = (data: typeof report) =>
		wrappedSoundtrack(
			wrappedChapters(user, data, insights, ["songs"], range),
		)[0];
	const key = openingCue(report)?.key;
	if (!key) throw new Error("Missing opening cue");
	const thumbnail = "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg";
	const enriched = wrappedRecapWithSoundtrackNames(report, [
		{
			key,
			trackId: first.id,
			song: {
				id: "abcdefghijk",
				title: first.label,
				artist: first.credit,
				thumbnail,
			},
		},
	]);
	expect(enriched.songs[0].cover).toBe(thumbnail);
	expect(openingCue(enriched)?.key).toBe(key);
});

test("Wrapped uses the saved catalog language pairs for soundtrack titles and artists", () => {
	const { recap } = wrappedPreviewSnapshot("eclipse");
	const track = {
		...recap.songs[0],
		label: "眠らない夜",
		trackName: undefined,
		alternateTitle: undefined,
	};
	const artist = {
		...recap.artists[0],
		label: "眠雲ツクリ",
		alternateName: undefined,
		favoriteId: track.id,
	};
	const enriched = wrappedRecapWithSoundtrackNames(
		{ ...recap, songs: [track], artists: [artist] },
		[
			{
				key: "songs",
				trackId: track.id,
				song: {
					id: "abcdefghijk",
					title: "眠らない夜",
					alternativeTitles: ["Sleepless Night"],
					artist: "眠雲ツクリ",
					artists: [
						{ name: "眠雲ツクリ", alternativeNames: ["Nemukumo Tsukuri"] },
					],
					thumbnail: "",
				},
			},
		],
	);
	expect(wrappedTrackLabel(enriched.songs[0], "translation")).toBe(
		"Sleepless Night",
	);
	expect(wrappedArtistLabel(enriched.artists[0], "both")).toBe(
		"眠雲ツクリ / Nemukumo Tsukuri",
	);
});

test("the album chapter samples its release group cover before the preview track", () => {
	const { recap, insights, range } = wrappedPreviewSnapshot("eclipse");
	const group = recording(60);
	const album = { ...recap.albums[0], id: `group:${group}`, cover: undefined };
	const albums = [album, ...recap.albums.slice(1)];
	const chapters = wrappedChapters(
		user,
		{ ...recap, albums },
		insights,
		["albums"],
		range,
	);
	const chapter = chapters.find(({ id }) => id === "albums");
	if (!chapter) throw new Error("Missing album chapter");
	const cover = `https://coverartarchive.org/release-group/${group}/front-250.jpg`;
	expect(chapter.art).toBe(cover);
	if (!chapter.track?.cover) throw new Error("Missing album preview cover");
	expect(wrappedChapterCovers(chapter).slice(0, 2)).toEqual([
		cover,
		chapter.track.cover,
	]);
	expect(wrappedAlbumCover({ ...album, id: "album:unknown" })).toBeUndefined();
});

test("the album countdown prepares one favorite per ranked album and keeps the winning cue for the rankings", () => {
	const { recap, insights, range } = wrappedPreviewSnapshot("eclipse");
	const chapters = wrappedChapters(user, recap, insights, ["albums"], range);
	const { reveals, chapterCues, cues } = wrappedStorySoundtrack(
		chapters,
		recap,
	);
	const albumCues = reveals.albums ?? [];
	const expectedAlbums = recap.albums.slice(0, 5).reverse();
	expect(albumCues.map(({ id }) => id)).toEqual(
		expectedAlbums.map(({ id }) => id),
	);
	expect(albumCues.map(({ cue }) => cue?.tracks[0]?.id)).toEqual(
		expectedAlbums.map(({ favoriteId }) => favoriteId),
	);
	expect(albumCues.every(({ cue }) => cue?.tracks.length === 1)).toBe(true);
	expect(cues.slice(1, 6)).toEqual(albumCues.map(({ cue }) => cue));
	expect(albumCues.at(-1)?.cue).toBe(chapterCues[1]);
	expect(chapterCues[2]).toBe(chapterCues[1]);
});

test("artist and song previews follow the countdown and keep the first-place soundtrack cue", () => {
	const { recap, insights, range } = wrappedPreviewSnapshot("eclipse");
	const chapters = wrappedChapters(
		user,
		recap,
		insights,
		["songs", "artists"],
		range,
	);
	const { reveals, chapterCues, cues } = wrappedStorySoundtrack(
		chapters,
		recap,
	);
	for (const section of ["songs", "artists"] as const) {
		const winningCue =
			chapterCues[chapters.findIndex(({ id }) => id === section)];
		const entries = recap[section]
			.slice(0, section === "songs" ? 3 : 5)
			.reverse();
		const previews = reveals[section] ?? [];
		expect(previews.map(({ id }) => id)).toEqual(entries.map(({ id }) => id));
		expect(previews.map(({ cue }) => cue?.tracks[0]?.id)).toEqual(
			entries.map((entry) => ("tracks" in entry ? entry.favoriteId : entry.id)),
		);
		expect(previews.at(-1)?.cue).toBe(winningCue);
		expect(previews.every(({ cue }) => cues.includes(cue))).toBe(true);
	}
});

test("the story overview reports listening minutes using measured time", () => {
	const { recap, insights, range } = wrappedPreviewSnapshot("eclipse");
	const chapter = wrappedChapters(
		user,
		{ ...recap, listeningSeconds: 240 },
		insights,
		["overview"],
		range,
	)[1];
	expect(chapter.headline).toBe("4");
	expect(chapter.caption).toBe("minutes listened");
	expect(chapter.metrics).toBeUndefined();
});

test("Wrapped uses known English artist aliases in collaboration credits and honors the title mode", () => {
	const { recap } = wrappedPreviewSnapshot("eclipse");
	const artists = [
		{
			...recap.artists[0],
			label: "眠雲ツクリ",
			alternateName: "Nemukumo Tsukuri",
		},
	];
	const credit = "眠雲ツクリ & Northbound";
	expect(wrappedCreditFormatter(artists, "original")(credit)).toBe(credit);
	expect(wrappedCreditFormatter(artists, "translation")(credit)).toBe(
		"Nemukumo Tsukuri & Northbound",
	);
	expect(wrappedCreditFormatter(artists, "both")(credit)).toBe(
		"眠雲ツクリ / Nemukumo Tsukuri & Northbound",
	);
	expect(wrappedTitleLabel("夜景", "translation", "Nightscape")).toBe(
		"Nightscape",
	);
});

test("Wrapped restores Hatsune Miku's portrait and dual-language name for a name-only artist", () => {
	const { recap, insights, range } = wrappedPreviewSnapshot("eclipse");
	const artist = {
		id: "name:初音ミク",
		label: "初音ミク",
		count: 4,
		tracks: 1,
	};
	const restored = wrappedRecapWithSoundtrackNames(
		{ ...recap, artists: [artist] },
		[],
	);
	expect(restored.artists[0].cover).toStartWith(
		"https://yt3.googleusercontent.com/",
	);
	for (const [mode, name, alternate] of [
		["original", "初音ミク", undefined],
		["translation", "Hatsune Miku", undefined],
		["both", "初音ミク", "Hatsune Miku"],
	] as const) {
		const [, chapter] = wrappedChapters(
			user,
			restored,
			insights,
			["artists"],
			range,
			mode,
		);
		expect(chapter).toMatchObject({
			headline: name,
			alternateName: alternate,
			art: restored.artists[0].cover,
		});
	}
	expect(wrappedArtistLabel({ label: "Hatsune Miku" }, "original")).toBe(
		"初音ミク",
	);
	expect(
		wrappedCreditFormatter([], "translation")("Producer feat. 初音ミク"),
	).toBe("Producer feat. Hatsune Miku");
});

test("date ranges include the end date and stop at generation time", () => {
	const now = new Date(2024, 2, 12, 14, 30, 0, 900);
	const range = wrappedRange("custom", "2024-02-29", "2024-03-10", now);
	expect(range?.start).toBe(new Date(2024, 1, 29).getTime() / 1000);
	expect(range?.end).toBe(new Date(2024, 2, 11).getTime() / 1000);
	expect(wrappedRange("custom", "2023-02-29", "2024-03-10", now)).toBeNull();
	expect(wrappedRange("custom", "2024-03-11", "2024-03-10", now)).toBeNull();
	expect(wrappedRange("custom", "2024-03-11", "2024-03-15", now)).toBeNull();
	expect(wrappedRange("days-30", "", "", now)?.from).toBe("2024-02-12");
	expect(wrappedRange("year", "", "", now)?.end).toBe(
		Math.floor(now.getTime() / 1000) + 1,
	);
	expect(wrappedRange("all", "", "", now)?.start).toBeNull();
});

test("listening time uses known lengths for repeat plays and counts duration coverage", () => {
	const range = wrappedRange("2024", "", "");
	if (!range) throw new Error("Missing range");
	const listen: WrappedListen = {
		at: (range.start ?? 0) + 10,
		title: "Timed song",
		trackName: "Timed song",
		credit: "Artist",
		artists: [{ name: "Artist" }],
		album: "Album",
		durationSeconds: 180,
	};
	const recap = makeRecap(
		[
			listen,
			{ ...listen, at: listen.at + 200, durationSeconds: undefined },
			{
				...listen,
				at: listen.at + 400,
				title: "Unknown",
				trackName: "Unknown",
				durationSeconds: undefined,
			},
		],
		range,
		["overview"],
	);
	expect(recap.listeningSeconds).toBe(360);
	expect(recap.timedListens).toBe(2);
	expect(recap.total).toBe(3);
	expect(recap.artists[0]).toMatchObject({ count: 3, listeningSeconds: 360 });
	expect(recap.albums[0]).toMatchObject({ count: 3, listeningSeconds: 360 });
});

test("generation saves shared chorus timing for the exact soundtrack video", async () => {
	const range = wrappedRange("2024", "", "");
	if (!range?.start) throw new Error("Missing range");
	const song = {
		id: "abcdefghijk",
		title: "Catalog song",
		artist: "Artist",
		thumbnail: "",
	};
	const highlight = {
		startMs: 42_500,
		endMs: 66_000,
		durationMs: 180_000,
		label: "chorus",
	} as const;
	const lookup = spyOn(musicCatalog, "lookupCatalogTracks").mockResolvedValue([
		{
			videoId: song.id,
			title: song.title,
			artistCredit: song.artist,
			credits: [{ name: song.artist }],
			metadataVersion: musicCatalog.CATALOG_METADATA_VERSION,
			highlight,
		},
	]);
	const prepare = spyOn(trackSource, "prepareTrackSource");
	const supported = spyOn(highlights, "canAnalyzeWrappedAudio");
	const contribute = spyOn(musicCatalog, "contributeCatalogVideo");
	const prefetch = spyOn(
		catalogBrowse,
		"queueCatalogBrowseTargets",
	).mockImplementation(() => undefined);
	const runtime = Object.getOwnPropertyDescriptor(globalThis, "isTauri");
	Object.defineProperty(globalThis, "isTauri", {
		configurable: true,
		value: true,
	});
	try {
		const { snapshot } = await generateWrapped({
			username: user,
			token: "",
			range,
			sections: ["overview", "songs"],
			listens: [
				{
					at: range.start + 10,
					title: "Unprocessed video title",
					trackName: "Unprocessed video title",
					videoId: song.id,
					credit: song.artist,
					artists: [{ name: song.artist }],
					durationSeconds: 180,
				},
			],
			metadata: new WrappedMetadata(),
			progress: () => undefined,
			signal: new AbortController().signal,
			owner: "wrapped-owner",
		});
		const reopened = readWrappedSnapshot(JSON.parse(JSON.stringify(snapshot)));
		expect(reopened.soundtrack).toHaveLength(1);
		expect(reopened.soundtrack?.[0]).toMatchObject({ song, highlight });
		expect(prepare).not.toHaveBeenCalled();
		expect(supported).not.toHaveBeenCalled();
		expect(contribute).not.toHaveBeenCalled();
		expect(prefetch).toHaveBeenCalledWith([{ videoId: song.id }]);
		expect(lookup).toHaveBeenCalledTimes(1);
		expect(lookup.mock.calls[0]?.[0]).toMatchObject({
			videoIds: [song.id],
			analyzer: highlights.WRAPPED_ANALYZER,
		});
	} finally {
		lookup.mockRestore();
		prepare.mockRestore();
		supported.mockRestore();
		contribute.mockRestore();
		prefetch.mockRestore();
		if (runtime) Object.defineProperty(globalThis, "isTauri", runtime);
		else Reflect.deleteProperty(globalThis, "isTauri");
	}
});

test("generation contributes compatible timing for the redirected media ID", async () => {
	const range = wrappedRange("2024", "", "");
	if (!range?.start) throw new Error("Missing range");
	const originalId = "abcdefghijk";
	const song = {
		id: "lmnopqrstuv",
		title: "Album track",
		artist: "Artist",
		thumbnail: "",
	};
	const highlight = {
		startMs: 42_500,
		endMs: 66_000,
		durationMs: 180_000,
		label: "chorus",
	} as const;
	const lookup = spyOn(catalog, "lookupWrappedCatalog").mockImplementation(
		async (tracks) =>
			tracks.some(({ videoId }) => videoId === song.id)
				? [{ song, highlight: { ...highlight, durationMs: 200_000 } }]
				: [],
	);
	const prepare = spyOn(trackSource, "prepareTrackSource").mockImplementation(
		async (_song, _options, consume) => ({
			track: { song },
			prepared: await consume({
				kind: "file",
				path: "downloaded-track",
				duration: 180,
				videoId: song.id,
			}),
		}),
	);
	const supported = spyOn(
		highlights,
		"canAnalyzeWrappedAudio",
	).mockResolvedValue(true);
	const analyze = spyOn(highlights, "analyzeWrappedAudio").mockResolvedValue(
		highlight,
	);
	const contribute = spyOn(
		musicCatalog,
		"contributeCatalogVideo",
	).mockResolvedValue(undefined);
	const runtime = Object.getOwnPropertyDescriptor(globalThis, "isTauri");
	Object.defineProperty(globalThis, "isTauri", {
		configurable: true,
		value: true,
	});
	try {
		const signal = new AbortController().signal;
		const { snapshot } = await generateWrapped({
			username: user,
			token: "",
			range,
			sections: ["songs"],
			listens: [
				{
					at: range.start + 10,
					title: "Music video",
					trackName: "Music video",
					videoId: originalId,
					credit: song.artist,
					artists: [{ name: song.artist }],
					durationSeconds: 180,
				},
			],
			metadata: new WrappedMetadata(),
			progress: () => undefined,
			signal,
			owner: "wrapped-owner",
		});
		expect(snapshot.soundtrack?.[0]).toMatchObject({ song, highlight });
		expect(
			lookup.mock.calls.map(([tracks]) => tracks.map(({ videoId }) => videoId)),
		).toEqual([[originalId], [song.id]]);
		expect(analyze).toHaveBeenCalledTimes(1);
		expect(contribute.mock.calls).toEqual([
			[
				song.id,
				{ ...highlight, analyzer: highlights.WRAPPED_ANALYZER },
				signal,
				"wrapped-owner",
			],
		]);
	} finally {
		lookup.mockRestore();
		prepare.mockRestore();
		supported.mockRestore();
		analyze.mockRestore();
		contribute.mockRestore();
		if (runtime) Object.defineProperty(globalThis, "isTauri", runtime);
		else Reflect.deleteProperty(globalThis, "isTauri");
	}
});

test("Wrapped prettifies saved YouTube titles in their original language", async () => {
	const range = wrappedRange("2024", "", "");
	if (!range?.start) throw new Error("Missing range");
	const report = await generateWrapped({
		username: user,
		token: "",
		range,
		sections: ["overview"],
		listens: [
			{
				at: range.start + 10,
				title: "眠らない夜 // Sleepless Night (Official Video)",
				trackName: "眠らない夜 // Sleepless Night (Official Video)",
				titleFromYouTube: true,
				videoId: "abcdefghijk",
				credit: "眠雲ツクリ",
				artists: [{ name: "眠雲ツクリ" }],
				durationSeconds: 180,
			},
		],
		metadata: new WrappedMetadata(),
		progress: () => undefined,
		signal: new AbortController().signal,
	});
	const snapshot = readWrappedSnapshot(
		JSON.parse(JSON.stringify(report.snapshot)),
	);
	expect(snapshot).not.toHaveProperty("summaryNames");
	const track = snapshot.recap.songs[0];
	expect(track.label).toBe("眠らない夜 // Sleepless Night (Official Video)");
	expect(wrappedTrackTitle(track)).toBe("眠らない夜");
	expect(
		wrappedTrackTitle({
			...track,
			titleFromYouTube: false,
		}),
	).toBe(track.label);
	expect(snapshot.recap.artists[0].label).toBe("眠雲ツクリ");
	expect(wrappedTrackNames(track)).toEqual({
		name: "眠らない夜",
		alternate: "Sleepless Night",
	});
	expect(
		wrappedTrackNames({
			...track,
			label: "眠らない夜",
			titleFromYouTube: false,
		}),
	).toEqual({
		name: "眠らない夜",
		alternate: "Sleepless Night",
	});
	const recap = wrappedRecapWithSoundtrackNames(snapshot.recap, [
		{
			key: "songs",
			trackId: track.id,
			song: {
				id: "abcdefghijk",
				title: track.label,
				artist: "眠雲ツクリ / Nemukumo Tsukuri",
				thumbnail: "",
			},
		},
	]);
	expect(wrappedArtistNames(recap.artists[0])).toEqual({
		name: "眠雲ツクリ",
		alternate: "Nemukumo Tsukuri",
	});
	const chapters = wrappedChapters(
		user,
		recap,
		{},
		["songs", "artists"],
		range,
	);
	expect(chapters[1]).toMatchObject({
		headline: "眠らない夜",
		alternateName: "Sleepless Night",
	});
	expect(chapters[2]).toMatchObject({
		headline: "眠雲ツクリ",
		alternateName: "Nemukumo Tsukuri",
	});
	expect(wrappedTrackLabel(track, "both")).toBe("眠らない夜 / Sleepless Night");
	expect(wrappedTrackLabel(track, "original")).toBe("眠らない夜");
	expect(wrappedTrackLabel(track, "translation")).toBe("Sleepless Night");
	for (const [mode, title, artist] of [
		["original", "眠らない夜", "眠雲ツクリ"],
		["translation", "Sleepless Night", "Nemukumo Tsukuri"],
	] as const) {
		const localized = wrappedChapters(
			user,
			recap,
			{},
			["songs", "artists"],
			range,
			mode,
		);
		expect(localized[1]).toMatchObject({
			headline: title,
			alternateName: undefined,
		});
		expect(localized[2]).toMatchObject({
			headline: artist,
			alternateName: undefined,
		});
		expect(wrappedSoundtrack(localized)).toEqual(wrappedSoundtrack(chapters));
	}
	expect(
		wrappedArtistLabel(
			{ label: "Nemukumo Tsukuri", alternateName: "眠雲ツクリ" },
			"original",
		),
	).toBe("眠雲ツクリ");
	expect(
		wrappedTrackLabel(
			{ ...track, label: "Single title", trackName: undefined },
			"translation",
		),
	).toBe("Single title");
});

test("generation stays pending for supported highlights and rejects an analysis failure", async () => {
	const range = wrappedRange("2024", "", "");
	if (!range?.start) throw new Error("Missing range");
	const runtime = Object.getOwnPropertyDescriptor(globalThis, "isTauri");
	Object.defineProperty(globalThis, "isTauri", {
		configurable: true,
		value: true,
	});
	const song = {
		id: "abcdefghijk",
		title: "Featured track",
		artist: "Example",
		thumbnail: "",
	};
	const lookup = spyOn(catalog, "lookupWrappedCatalog").mockResolvedValue([
		{ song },
	]);
	const youtube = spyOn(youtubeSession, "getYoutubeClient").mockResolvedValue({
		music: { search: async () => ({ contents: [] }) },
	} as unknown as Innertube);
	const supported = spyOn(
		highlights,
		"canAnalyzeWrappedAudio",
	).mockResolvedValue(true);
	const prepare = spyOn(trackSource, "prepareTrackSource").mockImplementation(
		async (song, _options, consume) => ({
			track: { song },
			prepared: await consume({
				kind: "file",
				path: "track",
				duration: 180,
				videoId: song.id,
			}),
		}),
	);
	const started = Promise.withResolvers<void>();
	const result = Promise.withResolvers<highlights.WrappedHighlight>();
	const analysis = spyOn(highlights, "analyzeWrappedAudio").mockImplementation(
		() => {
			started.resolve();
			return result.promise;
		},
	);
	try {
		const progress: string[] = [];
		let completed = false;
		const report = generateWrapped({
			username: user,
			token: "",
			range,
			sections: ["songs"],
			listens: [
				{
					at: range.start + 10,
					title: song.title,
					trackName: song.title,
					videoId: song.id,
					credit: song.artist,
					artists: [{ name: song.artist }],
					durationSeconds: 180,
				},
			],
			metadata: new WrappedMetadata(),
			progress: (message) => progress.push(message),
			signal: new AbortController().signal,
		}).finally(() => {
			completed = true;
		});
		await Promise.race([started.promise, report]);
		expect(completed).toBe(false);
		expect(progress.at(-1)).toBe(
			"Finding a highlight in Featured track (1 of 1)…",
		);
		result.reject(new Error("Analyzer temporarily unavailable"));
		await expect(report).rejects.toThrow(
			"Could not finish analyzing Featured track",
		);
	} finally {
		lookup.mockRestore();
		youtube.mockRestore();
		supported.mockRestore();
		prepare.mockRestore();
		analysis.mockRestore();
		if (runtime) Object.defineProperty(globalThis, "isTauri", runtime);
		else Reflect.deleteProperty(globalThis, "isTauri");
	}
});

test("catalog lengths fill missing plays without counting timed plays again", async () => {
	const range = wrappedRange("2024", "", "");
	if (!range?.start) throw new Error("Missing range");
	const id = recording(60);
	const listen: WrappedListen = {
		at: range.start + 10,
		title: "Catalog song",
		trackName: "Catalog song",
		credit: "Artist",
		artists: [{ name: "Artist" }],
		album: "Album",
		recording: id,
	};
	const listens = [
		listen,
		{ ...listen, playedSeconds: 100 },
		{ ...listen, credit: "Guest", artists: [{ name: "Guest" }], album: "EP" },
	];
	const sections = ["overview", "artists", "albums"] as const;
	const recap = makeRecap(listens, range, [...sections]);
	stubFetch((url, init) => {
		expect(url.pathname).toBe("/1/metadata/recording/");
		expect(init?.body).toContain(id);
		return Response.json({ [id]: { recording: { length: 180_000 } } });
	});
	const cache = new WrappedMetadata();
	const signal = new AbortController().signal;
	const updated = await fillListeningTime(
		recap,
		"",
		cache,
		() => undefined,
		signal,
		{
			listens,
			range,
			sections: [...sections],
		},
	);
	expect(updated.listeningSeconds).toBe(460);
	expect(updated.timedListens).toBe(3);
	expect(updated.songs[0].timedListens).toBe(3);
	expect(
		updated.artists.map(({ listeningSeconds }) => listeningSeconds),
	).toEqual([280, 180]);
	expect(
		updated.albums.map(({ listeningSeconds }) => listeningSeconds),
	).toEqual([280, 180]);
});

test("rankings group album editions, preserve recording versions and count credited collaborators once", () => {
	const range = wrappedRange("2024", "", "");
	if (!range) throw new Error("Missing range");
	const play = (day: number, version: string, id?: string): WrappedListen => ({
		at: new Date(2024, 2, day, 12).getTime() / 1000,
		title: version,
		trackName: version,
		credit: "First & Second",
		artists: [
			{ name: "First", mbid: recording(8) },
			{ name: "Second", mbid: recording(9) },
			{ name: "First", mbid: recording(8) },
		],
		recording: id,
		album: day % 2 ? "An album (deluxe)" : "An album",
		group: recording(10),
	});
	const recap = makeRecap(
		[
			play(9, "Song", recording(1)),
			play(9, "Song"),
			play(10, "Song", recording(1)),
			play(11, "Song (live)", recording(2)),
			play(13, "Song (live)", recording(2)),
		],
		range,
		["overview", "artists", "albums", "repeat"],
	);
	expect(recap.songs.map(({ label, count }) => [label, count])).toEqual([
		["Song", 3],
		["Song (live)", 2],
	]);
	expect(recap.artists.map(({ count }) => count)).toEqual([5, 5]);
	expect(recap.albums.map(({ count, tracks }) => [count, tracks])).toEqual([
		[5, 2],
	]);
	expect(recap.albums[0].topTracks).toEqual([
		{ id: `recording:${recording(1)}`, count: 3 },
		{ id: `recording:${recording(2)}`, count: 2 },
	]);
	expect(recap.streak).toEqual({
		start: "2024-03-09",
		end: "2024-03-11",
		length: 3,
	});
	expect(recap.replay?.count).toBe(2);
});

test("a bounded range on a large account uses direct listens and preserves full page boundaries", async () => {
	const range = wrappedRange("custom", "2024-03-09", "2024-12-31");
	if (!range?.start) throw new Error("Missing range");
	const start = range.start;
	const tie = start + 120;
	const row = (listened_at: number, recording_msid: string) => ({
		listened_at,
		recording_msid,
		track_metadata: {
			track_name: recording_msid,
			artist_name: "Fixture",
			additional_info: {
				origin_url: "https://music.youtube.com/watch?v=KULEu9Z52sg",
			},
		},
	});
	const newer = Array.from({ length: 997 }, (_, index) =>
		row(tie + 1, `new-${index}`),
	);
	const tied = Array.from({ length: 6 }, (_, index) =>
		row(tie, `tie-${index}`),
	);
	const cursors: number[] = [];
	const paths: string[] = [];
	stubFetch((url) => {
		paths.push(url.pathname);
		if (url.pathname.endsWith("/listen-count"))
			return Response.json({ payload: { count: 50_000 } });
		if (!url.pathname.endsWith("/listens"))
			return new Response(null, { status: 404 });
		const cursor = Number(url.searchParams.get("max_ts"));
		cursors.push(cursor);
		const listens =
			cursor === range.end
				? [...newer, ...tied.slice(0, 3)]
				: [...tied, row(start, "start"), row(start - 1, "outside")];
		return Response.json({ payload: { listens } });
	});
	const history = await loadWrappedHistory(
		user,
		"fixture-token",
		range,
		() => undefined,
		new AbortController().signal,
	);
	expect(paths).toEqual([`/1/user/${user}/listens`, `/1/user/${user}/listens`]);
	expect(cursors).toEqual([range.end, tie + 1]);
	expect(history).toHaveLength(1_004);
	expect(history.filter(({ at }) => at === tie)).toHaveLength(6);
	expect(history.at(-1)?.title).toBe("start");
	expect(makeRecap(history, range, ["songs"]).songs[0]?.videoId).toBe(
		"KULEu9Z52sg",
	);
}, 10_000);

test.each(["waiting", "completed"] as const)(
	"all-time history downloads a large ListenBrainz export starting from %s",
	async (status) => {
		const range = wrappedRange("all", "", "");
		if (!range) throw new Error("Missing range");
		const count = 50_000;
		const records = Array.from({ length: count }, (_, index) =>
			JSON.stringify({
				listened_at: 1590969600 + index,
				recording_msid: "export-recording",
				track_metadata: {
					track_name: "Song from archive",
					artist_name: "Artist",
				},
			}),
		);
		const archive = zipSync({
			"user.json": strToU8(JSON.stringify({ username: user })),
			"listens/2020/6.jsonl": strToU8(`${records.join("\n")}\n${records[0]}\n`),
			"feedback.jsonl": strToU8("Unused data"),
		});
		const completed = {
			export_id: 42,
			status: "completed",
			start_time: null,
			end_time: range.end - 1,
			created: new Date().toISOString(),
			available_until: new Date(Date.now() + 60_000).toISOString(),
		};
		const requests: string[] = [];
		stubFetch((url, init) => {
			requests.push(url.pathname);
			if (url.pathname.endsWith("/listen-count"))
				return Response.json({ payload: { count } });
			if (url.pathname.endsWith("/export/list"))
				return Response.json(status === "completed" ? [completed] : []);
			if (url.pathname.endsWith("/export/") && init?.method === "POST")
				return Response.json({
					...completed,
					status: "waiting",
					available_until: null,
				});
			if (url.pathname.endsWith("/export/42")) return Response.json(completed);
			if (url.pathname.endsWith("/export/42/download"))
				return new Response(
					archive.buffer.slice(
						archive.byteOffset,
						archive.byteOffset + archive.byteLength,
					) as ArrayBuffer,
				);
			throw new Error(`Unexpected request ${url.pathname}`);
		});
		const history = await loadWrappedHistory(
			user,
			"fixture-token",
			range,
			() => undefined,
			new AbortController().signal,
		);
		expect(history).toHaveLength(count);
		expect(requests.filter((path) => path.startsWith("/1/export/"))).toEqual(
			status === "waiting"
				? [
						"/1/export/list",
						"/1/export/",
						"/1/export/42",
						"/1/export/42/download",
					]
				: ["/1/export/list", "/1/export/42/download"],
		);
		const recap = makeRecap(history, range, ["songs", "habits", "repeat"]);
		expect(recap.songs[0].count).toBe(count);
		expect(recap.activity.unit).toBe("year");
	},
	15_000,
);

test("taste rarity assigns an event at each threshold when listener data is available", () => {
	expect(
		[null, 0, 0.149, 0.15, 0.399, 0.4, 0.699, 0.7, 1].map(
			(share) => wrappedRarity(share)?.scene,
		),
	).toEqual([
		undefined,
		"sunrise",
		"sunrise",
		"conjunction",
		"conjunction",
		"meteors",
		"meteors",
		"eclipse",
		"eclipse",
	]);
});

test("genre aliases collapse by ID and rarity excludes recordings with unknown popularity", async () => {
	const range = wrappedRange("2024", "", "");
	if (!range?.start) throw new Error("Missing range");
	const at = range.start;
	const group = recording(7);
	const tracks = Array.from(
		{ length: 6 },
		(_, index): WrappedListen => ({
			at,
			title: `Song ${index}`,
			trackName: `Song ${index}`,
			credit: "Artist",
			artists: [{ name: "Artist" }],
			recording: recording(index),
			group,
		}),
	);
	const listens = [tracks[0], ...tracks];
	const ids = tracks.map((track) => track.recording ?? "");
	const sections = ["genres", "rarity", "eras"] as const;
	stubFetch((url) => {
		if (url.pathname.endsWith("/metadata/release_group/"))
			return Response.json({
				[group]: { release_group: { name: "Catalog album" } },
			});
		if (url.pathname.endsWith("/metadata/recording/"))
			return Response.json(
				Object.fromEntries(
					ids.map((id, index) => [
						id,
						{
							recording: {
								first_release_date:
									index === 0
										? "2016-04-04"
										: index === 5
											? "2016-12-01"
											: "1996-04-04",
							},
							tag: {
								recording:
									index === 0
										? [{ genre_mbid: recording(10), tag: "metal", count: 4 }]
										: [
												{ genre_mbid: recording(8), tag: "trip hop", count: 4 },
												{ genre_mbid: recording(8), tag: "trip-hop", count: 1 },
												{
													genre_mbid: recording(9),
													tag: "electronic",
													count: 1,
												},
												{ tag: "favorites", count: 20 },
											],
							},
						},
					]),
				),
			);
		if (url.pathname.endsWith("/popularity/recording"))
			return Response.json(
				ids.map((id, index) => ({
					recording_mbid: id,
					total_user_count: index < 3 ? 100 : index < 5 ? 2_000 : null,
				})),
			);
		throw new Error(`Unexpected request ${url.pathname}`);
	});
	const cache = new WrappedMetadata();
	const signal = new AbortController().signal;
	const enriched = await fillAlbumTitles(
		listens,
		"fixture-token",
		cache,
		() => undefined,
		signal,
	);
	const recap = makeRecap(enriched, range, [...sections]);
	expect(recap.albums[0]?.label).toBe("Catalog album");
	expect(recap.albums[0]?.count).toBe(7);
	const insights = await makeInsights(
		enriched,
		recap,
		[...sections],
		"fixture-token",
		cache,
		() => undefined,
		signal,
	);
	expect(insights.genres?.classified).toBe(7);
	expect(insights.genres?.genres.map(({ count }) => count)).toEqual([
		2.5, 2.5, 2,
	]);
	expect(insights.rarity?.covered).toBe(6);
	expect(insights.rarity?.share).toBeCloseTo(4 / 6);
	expect(insights.rarity?.gems[0]?.track.label).toBe("Song 0");
	expect(insights.eras?.decades).toEqual([
		{ label: "1990s", count: 4 },
		{ label: "2010s", count: 3 },
	]);
	expect(insights.eras?.newest).toEqual({
		title: "Song 5",
		year: 2016,
		trackId: `recording:${recording(5)}`,
	});
	const saved = newSavedWrapped(user, range, [...sections], recap, insights);
	const payload = JSON.parse(JSON.stringify(saved.snapshot));
	expect(readWrappedSnapshot(payload)).toEqual(payload);
	expect(() => readWrappedSnapshot({ ...payload, version: 2 })).toThrow();
	expect(() =>
		readWrappedSnapshot({
			...payload,
			recap: { ...payload.recap, listeningSeconds: undefined },
		}),
	).toThrow();
	const chapters = wrappedChapters(
		user,
		recap,
		insights,
		["songs", "genres", "rarity", "eras"],
		range,
	);
	expect(chapters.map(({ id }) => id)).toEqual([
		"opening",
		"songs",
		"genres",
		"rarity",
		"eras",
		"finale",
	]);
	expect(chapters[1]?.track?.label).toBe("Song 0");
	expect(chapters[2]?.track?.label).toBe("Song 1");
	expect(chapters[3]).toMatchObject({
		headline: "Deep-cut explorer",
		rarity: { event: "Meteor shower" },
		track: { label: "Song 0" },
	});
	const stops = chapters[2]?.genreRoute?.stops;
	expect(stops?.map(({ label }) => label)).toEqual([
		"electronic",
		"trip hop",
		"metal",
	]);
	expect(stops?.[2].tracks.map(({ label }) => label)).toEqual(["Song 0"]);
	const [stop] = stops ?? [];
	if (!stop) throw new Error("Missing genre stop");
	expect(stop.tracks.map(({ label }) => label)).toEqual([
		"Song 1",
		"Song 2",
		"Song 3",
		"Song 4",
		"Song 5",
	]);
	const first = nextGenreCue(stop, 1, undefined, undefined);
	const next = nextGenreCue(stop, 2, first.tracks[0].id, "current-video");
	expect(next.key).not.toBe(first.key);
	expect(next.avoidSongId).toBe("current-video");
	expect(next.tracks.map(({ label }) => label)).toEqual([
		"Song 2",
		"Song 3",
		"Song 4",
		"Song 5",
		"Song 1",
	]);
	expect(
		nextGenreCue(stop, 3, stop.tracks.at(-1)?.id, undefined).tracks[0].id,
	).toBe(first.tracks[0].id);
	expect(chapters[4]?.headline).toBe("Listening Age 47");
	expect(insights.eras?.years).toEqual([
		{ year: 1996, count: 4 },
		{ year: 2016, count: 3 },
	]);
	expect(chapters[4]?.track?.label).toBe("Song 5");
	const cues = wrappedSoundtrack(chapters);
	expect(cues[0]).toBe(cues[1]);
	expect(cues[1]).not.toBe(cues[2]);
	expect(cues[4]).toBe(cues[5]);
}, 10_000);

test("Listening Age plays the newest release in older snapshots without a track ID", () => {
	const { recap, insights, range } = wrappedPreviewSnapshot("eclipse");
	const eras = insights.eras;
	if (!eras?.newest) throw new Error("Missing release dates");
	const { title, year } = eras.newest;
	const chapters = wrappedChapters(
		user,
		recap,
		{ eras: { ...eras, newest: { title, year } } },
		["eras"],
		range,
	);
	const [, age, finale] = wrappedSoundtrack(chapters);
	expect(age?.tracks[0].label).toBe(title);
	expect(finale).toBe(age);
});

test("switching genre stops skips candidates that resolve to the current video", async () => {
	const track = (id: string, videoId: string) =>
		({
			id,
			videoId,
			label: id,
			credit: "Artist",
			count: 1,
			titleFromYouTube: false,
			timedListens: 0,
			first: 0,
			last: 0,
		}) satisfies Track;
	const first = track("First", "abcdefghijk");
	const shared = track("Same video from another recording", "abcdefghijk");
	const other = track("Other", "lmnopqrstuv");
	const candidates = spyOn(
		soundtrack,
		"wrappedSongCandidates",
	).mockImplementation(async function* (item) {
		yield {
			id: item.videoId ?? "",
			title: item.label,
			artist: item.credit,
			duration: "",
			thumbnail: "",
		};
	});
	const loaded: string[] = [];
	const source = spyOn(trackSource, "loadTrack").mockImplementation(
		async (_deck, song) => {
			loaded.push(song.id);
			return { song };
		},
	);
	const initial = Promise.withResolvers<WrappedAudioState>();
	const switched = Promise.withResolvers<WrappedAudioState>();
	const media = Object.assign(new EventTarget(), {
		src: "",
		volume: 1,
		pause: () => undefined,
		play: async () => undefined,
	});
	const player = new WrappedPreviewPlayer(
		[media as unknown as HTMLVideoElement],
		1,
		(state) => {
			if (state.status === "ready") initial.resolve(state);
			if (state.status === "playing") switched.resolve(state);
		},
	);
	try {
		player.select({
			cue: nextGenreCue(
				{ id: "first", label: "First genre", count: 1, tracks: [first] },
				1,
				undefined,
				undefined,
			),
			position: 0,
			playing: false,
			background: false,
		});
		const current = await initial.promise;
		player.select({
			cue: nextGenreCue(
				{
					id: "other",
					label: "Other genre",
					count: 2,
					tracks: [shared, other],
				},
				2,
				current.trackId,
				current.song?.id,
			),
			position: 0,
			playing: true,
			background: false,
		});
		expect(await switched.promise).toMatchObject({
			trackId: other.id,
			song: { id: other.videoId },
		});
		expect(loaded).toEqual([first.videoId, other.videoId]);
	} finally {
		player.dispose();
		source.mockRestore();
		candidates.mockRestore();
	}
});

test("Listening habits uses songs from the busiest hour and keeps their finale cue playing", () => {
	const range = wrappedRange("2024", "", "");
	if (!range) throw new Error("Missing range");
	const play = (title: string, hour: number, minute = 0): WrappedListen => ({
		at: new Date(2024, 0, 3, hour, minute).getTime() / 1000,
		title,
		trackName: title,
		credit: "Example",
		artists: [{ name: "Example" }],
	});
	const recap = makeRecap(
		[
			...[1, 2, 3, 4].map((hour) => play("Overall favorite", hour)),
			play("Third afternoon song", 14),
			play("Afternoon favorite", 15),
			play("Afternoon favorite", 15, 5),
			play("Afternoon favorite", 15, 10),
			play("Another afternoon song", 15, 15),
			play("Another afternoon song", 15, 20),
			play("Third afternoon song", 15, 25),
			play("Third afternoon song", 17),
		],
		range,
		["songs", "habits"],
	);
	const { snapshot } = newSavedWrapped(
		user,
		range,
		["songs", "habits"],
		recap,
		{},
	);
	const saved = readWrappedSnapshot(JSON.parse(JSON.stringify(snapshot)));
	const chapters = wrappedChapters(
		user,
		saved.recap,
		saved.insights,
		saved.sections,
		saved.range,
	);
	const [opening, , habits, finale] = wrappedSoundtrack(chapters);
	expect(habits?.tracks.map(({ label }) => label)).toEqual([
		"Afternoon favorite",
		"Another afternoon song",
		"Third afternoon song",
	]);
	expect(habits).toBe(finale);
	expect(opening).not.toBe(finale);
});

test("soundtrack search preserves the recording version and artist", () => {
	const track = {
		label: "Song (Live)",
		credit: "Example",
		id: "live",
		count: 2,
		titleFromYouTube: false,
		timedListens: 0,
		first: 0,
		last: 0,
	};
	const album = {
		id: "KULEu9Z52sg",
		title: "Song",
		artist: "Example",
		thumbnail: "",
	};
	const cover = {
		...album,
		id: "ZYmNyLRiz7w",
		title: "Song (Live)",
		artist: "Different artist",
	};
	const live = {
		...album,
		id: "s8wq3nW2Gj8",
		title: "Song — Live",
		artist: "Example",
	};
	expect(matchWrappedSongs(track, [album, cover])).toEqual([]);
	expect(matchWrappedSongs(track, [album, cover, live])).toEqual([live]);
});

test("soundtrack matches saved scrobble titles and video decorations", () => {
	const track = {
		id: "fixture",
		label: "夜駆け",
		trackName: "Night Run",
		credit: "Beyoncé",
		count: 2,
		titleFromYouTube: false,
		timedListens: 0,
		first: 0,
		last: 0,
	};
	const video = {
		id: "KULEu9Z52sg",
		title: "Beyoncé - Night Run (Official Video)",
		artist: "Beyonce - Topic",
		thumbnail: "",
	};
	const otherArtist = { ...video, id: "ZYmNyLRiz7w", artist: "Example" };
	const remix = { ...video, id: "s8wq3nW2Gj8", title: "Night Run (Remix)" };
	expect(matchWrappedSongs(track, [remix, otherArtist, video])).toEqual([
		video,
	]);
});

const musicColumn = (text: string) => ({
	musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text }] } },
});

const releaseTrack = (id: string, title: string) =>
	new YTNodes.MusicResponsiveListItem({
		flexColumns: [musicColumn(title)],
		navigationEndpoint: { watchEndpoint: { videoId: id } },
	});

test("artist portraits use verified Supabase channels before trying artist names", async () => {
	const examples = [
		{
			id: "130d679a-9a92-4373-8348-0800b6b93a30",
			name: "初音ミク",
			channel: "UCJwGWV914kBlV4dKRn7AEFA",
		},
		{
			id: "9df7ddfb-75fe-4470-9269-5810d9263b09",
			name: "HOYO‐MiX",
			channel: "UC6pM_fjt__KO-KS61goPlGQ",
		},
	];
	stubFetch(() => {
		throw new Error("Artist metadata must come from the catalog");
	});
	const lookup = spyOn(musicCatalog, "lookupCatalogArtists").mockResolvedValue(
		examples.map(({ id, channel, name }) => ({
			musicbrainzId: id,
			channelId: channel,
			name,
			verifiedAt: "2026-12-05",
		})),
	);
	const fetched: string[] = [];
	const client = spyOn(youtubeSession, "getYoutubeClient").mockResolvedValue({
		getChannel: async (id: string) => {
			fetched.push(id);
			return {
				metadata: { thumbnail: [{ url: `https://yt3.ggpht.com/${id}` }] },
			};
		},
	} as unknown as Innertube);
	try {
		const signal = new AbortController().signal;
		const channels = await loadWrappedArtistChannels(
			[...examples.map(({ id }) => id), "name:unknown"],
			signal,
		);
		for (const { id, name, channel } of examples) {
			const portraits = wrappedRankedArtistProfiles(
				{ id, label: name, count: 1, tracks: 1 },
				signal,
				Promise.resolve(channels),
			);
			let portrait = await portraits.next();
			while (!portrait.done && !portrait.value.cover)
				portrait = await portraits.next();
			expect(portrait.value?.cover).toBe(
				`https://yt3.ggpht.com/${channel}=w384-h384-l90-rj`,
			);
			await portraits.return(undefined);
		}
		expect(fetched).toEqual(examples.map(({ channel }) => channel));
	} finally {
		client.mockRestore();
		lookup.mockRestore();
	}
});

test("artist portraits try the matching music profile before its channel avatar", async () => {
	const result = (id: string, label: string, pageType: string) => ({
		musicResponsiveListItemRenderer: {
			flexColumns: [musicColumn(label), musicColumn("Artist")],
			navigationEndpoint: {
				browseEndpoint: {
					browseId: id,
					browseEndpointContextSupportedConfigs: {
						browseEndpointContextMusicConfig: { pageType },
					},
				},
			},
			thumbnail: {
				musicThumbnailRenderer: {
					thumbnail: {
						thumbnails: [
							{ url: `https://yt3.ggpht.com/${id}`, width: 144, height: 144 },
						],
					},
				},
			},
		},
	});
	const search = spyOn(youtubeSession, "getYoutubeClient").mockResolvedValue({
		getChannel: async (id: string) => {
			expect(id).toBe("UCartist");
			return {
				metadata: { avatar: [{ url: "https://yt3.ggpht.com/avatar" }] },
			};
		},
		music: {
			search: async () => ({
				contents: [
					new YTNodes.MusicShelf({
						contents: [
							result(
								"UCperson",
								"Example Artist",
								"MUSIC_PAGE_TYPE_USER_CHANNEL",
							),
							result("UCunrelated", "Someone Else", "MUSIC_PAGE_TYPE_ARTIST"),
							result("UCartist", "Example Artist", "MUSIC_PAGE_TYPE_ARTIST"),
						],
					}),
				],
			}),
		},
	} as unknown as Innertube);
	try {
		expect(
			await Array.fromAsync(
				wrappedArtistPortraitCandidates(
					"example artist",
					new AbortController().signal,
				),
			),
		).toEqual([
			{
				cover: "https://yt3.ggpht.com/UCartist=w384-h384-l90-rj",
				name: "Example Artist",
			},
			{
				cover: "https://yt3.ggpht.com/avatar=w384-h384-l90-rj",
				name: "Example Artist",
			},
		]);
	} finally {
		search.mockRestore();
	}
});

test("artist portraits fall back to an unambiguous YouTube channel when music search fails", async () => {
	const channel = (id: string, name: string) => ({
		id,
		author: { name, thumbnails: [{ url: `https://yt3.ggpht.com/${id}` }] },
	});
	const search = spyOn(youtubeSession, "getYoutubeClient").mockResolvedValue({
		music: {
			search: async () => {
				throw new Error("Music search unavailable");
			},
		},
		search: async () => ({
			channels: [
				channel("UCfan", "Example Fan Channel"),
				channel("UCmain", "Example Artist"),
			],
		}),
	} as unknown as Innertube);
	try {
		expect(
			await Array.fromAsync(
				wrappedArtistPortraitCandidates(
					"example artist",
					new AbortController().signal,
				),
			),
		).toEqual([
			{
				cover: "https://yt3.ggpht.com/UCmain=w384-h384-l90-rj",
				name: "Example Artist",
			},
		]);
	} finally {
		search.mockRestore();
	}
});

test("a catalog alias resolves the artist's localized profile", async () => {
	const artist = {
		id: recording(987),
		label: "鸣潮先约电台",
		count: 8,
		tracks: 1,
	};
	stubFetch(() => {
		throw new Error("Artist aliases must come from the catalog");
	});
	const verified = {
		channelId: "UC1111111111111111111111",
		name: artist.label,
		alternativeNames: ["Wuthering Waves"],
		verifiedAt: "2026-12-05",
		musicbrainzId: artist.id,
	};
	const client = spyOn(youtubeSession, "getYoutubeClient").mockResolvedValue({
		music: { search: async () => ({ contents: [] }) },
		search: async (name: string) => ({
			channels:
				name === "Wuthering Waves"
					? [
							{
								id: "UClocalized",
								author: {
									name,
									thumbnails: [{ url: "https://yt3.ggpht.com/localized" }],
								},
							},
						]
					: [],
		}),
	} as unknown as Innertube);
	try {
		const profiles = wrappedRankedArtistProfiles(
			artist,
			new AbortController().signal,
			Promise.resolve(
				new Map([
					[
						artist.id,
						[verified, { ...verified, channelId: "UC2222222222222222222222" }],
					],
				]),
			),
		);
		const alias = (await profiles.next()).value;
		const profile = (await profiles.next()).value;
		await profiles.return(undefined);
		expect(alias).toEqual({ name: "Wuthering Waves" });
		expect(profile && withWrappedArtistProfile(artist, profile)).toMatchObject({
			alternateName: "Wuthering Waves",
			cover: "https://yt3.ggpht.com/localized=w384-h384-l90-rj",
		});
	} finally {
		client.mockRestore();
	}
});

test("the top album cue finds a release track when an older scrobble uses another title", async () => {
	const range = wrappedRange("2024", "", "");
	if (!range?.start) throw new Error("Missing range");
	const label = "1% Battery Girl";
	const artist = "Sān-Z";
	const recap = makeRecap(
		[
			{
				at: range.start,
				title: "1% Low Battery Girl (feat. ChiliChill)",
				trackName: "1% Low Battery Girl (feat. ChiliChill)",
				credit: artist,
				artists: [{ name: artist }],
				album: label,
			},
		],
		range,
		["albums"],
	);
	const [opening, album, finale] = wrappedSoundtrack(
		wrappedChapters(user, recap, {}, ["albums"], range),
	);
	expect(album?.album?.label).toBe(label);
	expect(opening).not.toBe(album);
	expect(opening?.album).toBeUndefined();
	expect(finale).toBe(album);
	if (!album?.album) throw new Error("Missing album cue");

	const result = (id: string, credit: string) => ({
		musicResponsiveListItemRenderer: {
			flexColumns: [
				musicColumn(label),
				musicColumn(`Single • ${credit} • 2026`),
			],
			navigationEndpoint: { browseEndpoint: { browseId: id } },
		},
	});
	const search = spyOn(youtubeSession, "getYoutubeClient").mockResolvedValue({
		music: {
			search: async (query: string, filter: { type: string }) => {
				expect(query).toBe(`${label} ${artist}`);
				expect(filter).toEqual({ type: "album" });
				return {
					contents: [
						new YTNodes.MusicShelf({
							contents: [
								result("MPREwrong", "Other"),
								result("MPREright", artist),
							],
						}),
					],
				};
			},
			getAlbum: async (id: string) => ({
				header: new YTNodes.MusicResponsiveHeader({
					title: { simpleText: label },
					straplineTextOne: {
						runs: [{ text: id === "MPREright" ? artist : "Other" }],
					},
				}),
				contents:
					id === "MPREright"
						? [
								releaseTrack(
									"lQJQvEsVfZ0",
									"1% Battery Girl (feat. ChiliChill)",
								),
								releaseTrack("j4rgODi2H8M", "1% Battery Girl (Instrumental)"),
							]
						: [releaseTrack("KULEu9Z52sg", label)],
			}),
		},
	} as unknown as Innertube);
	try {
		const candidates = await Array.fromAsync(
			wrappedAlbumCandidates(
				album.album,
				album.tracks,
				new AbortController().signal,
			),
		);
		expect(candidates.map(({ id }) => id)).toEqual([
			"lQJQvEsVfZ0",
			"j4rgODi2H8M",
		]);
	} finally {
		search.mockRestore();
	}
});

test("a saved compilation uses its favorite even when the album carries a different artist's credit", async () => {
	const range = wrappedRange("2024", "", "");
	if (!range?.start) throw new Error("Missing range");
	const label = "Blue Archive 4th Anniversary (Original Soundtrack)";
	const recap = makeRecap(
		[
			{
				at: range.start,
				title: "F1ghtback",
				trackName: "F1ghtback",
				credit: "KARUT",
				artists: [{ name: "KARUT" }],
				album: label,
			},
		],
		range,
		["albums"],
	);
	recap.albums[0] = {
		...recap.albums[0],
		credit: "EmoCosine",
	};
	const [, cue] = wrappedSoundtrack(
		wrappedChapters(user, recap, {}, ["albums"], range),
	);
	expect(cue?.tracks[0]?.credit).toBe("KARUT");
	expect(cue?.album?.favorite).toBe("F1ghtback");
	if (!cue?.album) throw new Error("Missing album cue");

	const queries: string[] = [];
	const search = spyOn(youtubeSession, "getYoutubeClient").mockResolvedValue({
		music: {
			search: async (query: string) => {
				queries.push(query);
				return {
					contents:
						query === label
							? [
									new YTNodes.MusicShelf({
										contents: [
											{
												musicResponsiveListItemRenderer: {
													flexColumns: [
														musicColumn(label),
														musicColumn("Album • Various Artists • 2026"),
													],
													navigationEndpoint: {
														browseEndpoint: { browseId: "MPREcompilation" },
													},
												},
											},
										],
									}),
								]
							: [],
				};
			},
			getAlbum: async () => ({
				header: new YTNodes.MusicResponsiveHeader({
					title: { simpleText: label },
					straplineTextOne: { runs: [{ text: "KARUT" }] },
				}),
				contents: [
					releaseTrack("yKsXe8dMOLw", "Usagi Flap"),
					releaseTrack("CaTiiF16iEs", "F1ghtback"),
				],
			}),
		},
	} as unknown as Innertube);
	try {
		const signal = new AbortController().signal;
		for (const tracks of [cue.tracks, []]) {
			const candidates = await Array.fromAsync(
				wrappedAlbumCandidates(cue.album, tracks, signal),
			);
			expect(candidates.map(({ title }) => title)).toEqual([
				"F1ghtback",
				"Usagi Flap",
			]);
		}
		expect(queries).toEqual([
			`${label} EmoCosine`,
			label,
			`${label} EmoCosine`,
			label,
		]);
	} finally {
		search.mockRestore();
	}
});

test("Wrapped finds the official soundtrack audio and video from an older scrobble", async () => {
	const track = {
		id: "fixture",
		label: "Decensus Ad Nihilum",
		credit: "Wuthering Waves",
		count: 2,
		titleFromYouTube: false,
		timedListens: 0,
		first: 0,
		last: 0,
	};
	const card = (videoId: string, title: string, subtitle: string) =>
		new YTNodes.MusicCardShelf({
			title: { simpleText: title },
			subtitle: { simpleText: subtitle },
			onTap: { watchEndpoint: { videoId } },
		});
	const search = spyOn(youtubeSession, "getYoutubeClient").mockResolvedValue({
		music: {
			search: async () => ({
				contents: [
					card(
						"KULEu9Z52sg",
						"Decensus Ad Nihilum (Instrumental)",
						"Song • Wuthering Waves",
					),
					card(
						"ZYmNyLRiz7w",
						"Decensus Ad Nihilum (Edit)",
						"Song • Wuthering Waves",
					),
					card(
						"s8wq3nW2Gj8",
						'Denia EP3.3 - "Decensus Ad Nihilum" 歌ってみた',
						"Video • Wuthering Waves",
					),
					card(
						"H6fSsLmIhW4",
						"Decensus Ad Nihilum (Feat. kahoca from Empty old City)",
						"Song • Wuthering Waves, Crywolf",
					),
					card(
						"cuVADrQ3fQI",
						'Wuthering Waves EP3.3 — Denia - "Decensus Ad Nihilum"',
						"Video • Wuthering Waves",
					),
				],
			}),
		},
	} as unknown as Innertube);
	try {
		const candidates = await Array.fromAsync(
			wrappedSongCandidates(track, new AbortController().signal),
		);
		expect(candidates.map(({ id }) => id)).toEqual([
			"H6fSsLmIhW4",
			"cuVADrQ3fQI",
		]);
		expect(
			matchWrappedSongs(
				{ ...track, trackName: "Decensus Ad Nihilum (feat. Another Singer)" },
				[candidates[0]],
			),
		).toEqual([]);
	} finally {
		search.mockRestore();
	}
});
