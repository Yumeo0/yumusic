import { expect, spyOn, test } from "bun:test";
import * as tauri from "../utils/tauri";
import {
	getCatalogMusicBrainz,
	lookupRecordingLinks,
	searchRecordingBatch,
} from "./catalog-recording-links";

const first = "657d208d-0c1a-456b-97fd-d42239da7400";
const second = "6a4b67a5-acec-4e16-acc7-a444f6a32f73";
const artist = "aa0e6aad-4966-4f3f-9581-deca30219636";

test("catalog URL batches use the app identity and a cancellable device request", async () => {
	const proxy = spyOn(tauri, "proxiedFetch").mockResolvedValue(
		Response.json({ urls: [] }),
	);
	try {
		await lookupRecordingLinks(["TestVideo00"]);
		expect(proxy).toHaveBeenCalledWith(
			expect.stringContaining("https://musicbrainz.org/ws/2/url?"),
			{ "User-Agent": tauri.USER_AGENT },
			{ signal: expect.any(AbortSignal) },
		);
	} finally {
		proxy.mockRestore();
	}
});

test("a short MusicBrainz Retry-After retries once at the provider pace", async () => {
	const started: number[] = [];
	const proxy = spyOn(tauri, "proxiedFetch").mockImplementation(async () => {
		started.push(performance.now());
		return started.length === 1
			? new Response(null, { status: 503, headers: { "Retry-After": "1" } })
			: Response.json({ id: artist });
	});
	try {
		expect(await getCatalogMusicBrainz(`artist/${artist}`, {})).toEqual({
			id: artist,
		});
		expect(started).toHaveLength(2);
		expect(started[1] - started[0]).toBeGreaterThanOrEqual(1_000);
	} finally {
		proxy.mockRestore();
	}
});

test("URL batches, searches, and detail lookups share a request interval after a failed lookup", async () => {
	const started: { path: string; at: number }[] = [];
	const proxy = spyOn(tauri, "proxiedFetch").mockImplementation(async (url) => {
		const path = new URL(url).pathname;
		started.push({ path, at: performance.now() });
		if (path.endsWith("/url")) return new Response(null, { status: 400 });
		if (path.endsWith("/recording"))
			return Response.json({ count: 0, recordings: [] });
		return Response.json({ id: artist });
	});
	try {
		const [links, search, details] = await Promise.allSettled([
			lookupRecordingLinks(["TestVideo00"]),
			searchRecordingBatch([
				{
					videoId: "TestVideo00",
					title: "Catalog song",
					sourceTitle: "Catalog song",
					durationMs: 180_000,
					artists: ["Lead"],
				},
			]),
			getCatalogMusicBrainz(`artist/${artist}`, { inc: "aliases" }),
		]);
		expect(links).toEqual({
			status: "rejected",
			reason: new Error("MusicBrainz returned 400"),
		});
		expect(search).toMatchObject({ status: "fulfilled" });
		expect(details).toEqual({ status: "fulfilled", value: { id: artist } });
		expect(started.map(({ path }) => path)).toEqual([
			"/ws/2/url",
			"/ws/2/recording",
			`/ws/2/artist/${artist}`,
		]);
		for (const [index, call] of started.slice(1).entries())
			expect(call.at - started[index].at).toBeGreaterThanOrEqual(1_000);
	} finally {
		proxy.mockRestore();
	}
});

test("one hundred MusicBrainz resources cover fifty videos and keep ambiguous direct links distinct", async () => {
	const ids = Array.from(
		{ length: 50 },
		(_, index) => `TestVideo${String(index).padStart(2, "0")}`,
	);
	let requests = 0;
	const results = await lookupRecordingLinks(ids, async (input) => {
		requests++;
		const url = new URL(String(input));
		const resources = url.searchParams.getAll("resource");
		expect(resources).toHaveLength(100);
		return Response.json({
			urls: [
				{ resource: resources[0], relations: [{ recording: { id: first } }] },
				{ resource: resources[1], relations: [{ recording: { id: first } }] },
				{
					resource: resources[2],
					relations: [
						{ recording: { id: first } },
						{ recording: { id: second } },
					],
				},
				{
					resource: resources[4],
					relations: [{ ended: true, recording: { id: second } }],
				},
			],
		});
	});
	expect(requests).toBe(1);
	expect(results.size).toBe(50);
	expect(results.get(ids[0])).toEqual([first]);
	expect(results.get(ids[1])).toEqual([first, second]);
	expect(results.get(ids[2])).toEqual([]);
	expect(results.get(ids[49])).toEqual([]);
});

test("a shared search only proposes unambiguous release recordings with a close duration", async () => {
	const songs = [
		{
			videoId: "TestVideo00",
			title: "First song",
			sourceTitle: "First song",
			durationMs: 180_000,
			artists: ["Lead"],
		},
		{
			videoId: "TestVideo01",
			title: "Second song",
			sourceTitle: "Second song",
			durationMs: 182_000,
			artists: ["Lead"],
		},
	];
	const recordings = [
		{
			id: first,
			title: "First song",
			length: 179_500,
			"artist-credit": [{ name: "Lead", artist: { name: "Lead", id: artist } }],
		},
		{
			id: second,
			title: "Second song",
			length: 185_000,
			"artist-credit": [{ name: "Lead", artist: { name: "Lead", id: artist } }],
		},
	];
	const matches = await searchRecordingBatch(songs, async (input) => {
		const query = new URL(String(input)).searchParams.get("query");
		expect(query).toContain(') OR (+recording:"Second song"');
		return Response.json({ count: recordings.length, recordings });
	});
	expect(matches.get(songs[0].videoId)).toBe(first);
	expect(matches.get(songs[1].videoId)).toBeUndefined();
	const incomplete = await searchRecordingBatch(songs, async () =>
		Response.json({ count: 101, recordings }),
	);
	expect(incomplete.size).toBe(0);
});
