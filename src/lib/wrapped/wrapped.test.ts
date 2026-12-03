import { afterEach, expect, spyOn, test } from "bun:test";
import { strToU8, zipSync } from "fflate";
import { type Innertube, YTNodes } from "youtubei.js/web";
import * as trackSource from "../player/track-source";
import * as youtubeSession from "../youtube/client-session";
import { wrappedCoverSources } from "./artwork";
import { loadWrappedHistory, type WrappedListen } from "./history";
import {
	fillAlbumTitles,
	legacyWrappedCues,
	makeInsights,
	WrappedMetadata,
} from "./insights";
import { type WrappedAudioState, WrappedPreviewPlayer } from "./preview-player";
import { eligibleWrappedYear, wrappedRange } from "./range";
import { makeRecap, type Track } from "./recap";
import {
	hasYearlyWrapped,
	isWrappedId,
	newSavedWrapped,
	readWrappedSnapshot,
	type WrappedSummary,
	yearlyWrappedId,
} from "./saved";
import * as soundtrack from "./soundtrack";
import {
	matchWrappedSongs,
	wrappedAlbumCandidates,
	wrappedSongCandidates,
} from "./soundtrack";
import { nextGenreCue, wrappedChapters, wrappedSoundtrack } from "./story";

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

test("existing year-end Wraps count for the linked listener, including legacy reports", () => {
	const report: WrappedSummary = {
		id: recording(1),
		username: user,
		createdAt: "2027-01-03T11:00:00.000Z",
		from: "2026-01-01",
		through: "2026-12-01",
		total: 20,
	};
	expect(hasYearlyWrapped([report], user, 2026)).toBe(true);
	expect(
		hasYearlyWrapped([{ ...report, through: "2026-12-31" }], user, 2026),
	).toBe(true);
	expect(
		hasYearlyWrapped([{ ...report, through: "2026-11-30" }], user, 2026),
	).toBe(false);
	expect(
		hasYearlyWrapped([{ ...report, through: "2027-01-01" }], user, 2026),
	).toBe(false);
	expect(hasYearlyWrapped([{ ...report, from: null }], user, 2026)).toBe(false);
	expect(hasYearlyWrapped([report], "different-listener", 2026)).toBe(false);
	expect(hasYearlyWrapped([report], user, 2025)).toBe(false);
});

test("automatic yearly Wraps share a UUID across devices for the same listener and year", async () => {
	const id = await yearlyWrappedId(user, 2026);
	expect(isWrappedId(id)).toBe(true);
	expect(await yearlyWrappedId(user, 2026)).toBe(id);
	expect(await yearlyWrappedId(user, 2025)).not.toBe(id);
	expect(await yearlyWrappedId("different-listener", 2026)).not.toBe(id);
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
								first_release_date: index === 0 ? "2016-04-04" : "1996-04-04",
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
		{ label: "1990s", count: 5 },
		{ label: "2010s", count: 2 },
	]);
	const saved = newSavedWrapped(user, range, [...sections], recap, insights);
	const payload = JSON.parse(JSON.stringify(saved.snapshot));
	expect(readWrappedSnapshot(payload)).toEqual(payload);
	expect(() => readWrappedSnapshot({ ...payload, version: 2 })).toThrow();
	const chapters = wrappedChapters(user, recap, insights, [
		"songs",
		"genres",
		"rarity",
		"eras",
	]);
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
	expect(first.fullTrack).toBe(true);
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
	expect(chapters[4]?.headline).toBe("The 1990s");
	expect(chapters[4]?.track?.label).toBe("Song 1");
	const cues = wrappedSoundtrack(chapters);
	expect(cues[0]).toBe(cues[1]);
	expect(cues[0]?.seconds).toBeGreaterThan(23);
	expect(cues[1]).not.toBe(cues[2]);
	const legacy = {
		genres: insights.genres && {
			...insights.genres,
			genres: insights.genres.genres.map((genre) => ({
				...genre,
				trackIds: undefined,
			})),
			trackIds: undefined,
		},
		eras: insights.eras && { ...insights.eras, trackIds: undefined },
	};
	expect(
		wrappedChapters(user, recap, legacy, ["genres"])[1]?.track,
	).toBeUndefined();
	const recovered = await legacyWrappedCues(
		recap.songs,
		legacy,
		"fixture-token",
		signal,
	);
	const restored = wrappedChapters(
		user,
		recap,
		legacy,
		["genres"],
		recovered,
	)[1];
	expect(restored?.track?.label).toBe("Song 1");
	expect(
		restored?.genreRoute?.stops.map(({ tracks }) => tracks.length),
	).toEqual([5, 5, 1]);
}, 10_000);

test("switching genre stops skips candidates that resolve to the current video", async () => {
	const track = (id: string, videoId: string) =>
		({
			id,
			videoId,
			label: id,
			credit: "Artist",
			count: 1,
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
			play("Afternoon favorite", 15),
			play("Afternoon favorite", 15, 5),
			play("Afternoon favorite", 15, 10),
			play("Another afternoon song", 15, 15),
			play("Another afternoon song", 15, 20),
			play("Third afternoon song", 15, 25),
		],
		range,
		["songs", "habits"],
	);
	expect(recap.peakHourFavoriteId).toBe(recap.songs[1].id);
	const saved = { ...recap, peakHourFavoriteId: undefined };
	const chapters = wrappedChapters(
		user,
		saved,
		{},
		["songs", "habits"],
		{},
		range.timezone,
	);
	const [opening, , habits, finale] = wrappedSoundtrack(chapters);
	expect(habits?.tracks.map(({ label }) => label)).toEqual([
		"Afternoon favorite",
		"Another afternoon song",
		"Third afternoon song",
	]);
	expect(habits).toBe(finale);
	expect(finale?.fullTrack).toBe(true);
	expect(opening?.fullTrack).toBeUndefined();
});

test("soundtrack search preserves the recording version and artist", () => {
	const track = {
		label: "Song (Live)",
		credit: "Example",
		id: "live",
		count: 2,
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
		wrappedChapters(user, recap, {}, ["albums"]),
	);
	expect(album?.album?.label).toBe(label);
	expect(opening).not.toBe(album);
	expect(opening?.album).toBeUndefined();
	expect(opening?.seconds).toBeGreaterThan(33);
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

		const legacy = { ...recap, songs: [] };
		const [, legacyAlbum] = wrappedSoundtrack(
			wrappedChapters(user, legacy, {}, ["albums"]),
		);
		expect(legacyAlbum?.tracks).toEqual([]);
		expect(legacyAlbum?.album?.label).toBe(label);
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
		favoriteId: undefined,
	};
	const [, cue] = wrappedSoundtrack(
		wrappedChapters(user, recap, {}, ["albums"]),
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
