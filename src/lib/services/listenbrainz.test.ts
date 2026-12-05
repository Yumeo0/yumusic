import { afterEach, describe, expect, spyOn, test } from "bun:test";
import packageJson from "../../../package.json";
import * as catalog from "../music/catalog";
import * as contributions from "../music/catalog-browse";
import { resolveListenMetadata, submitListen } from "./listenbrainz";

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

const song = {
	id: "zAmCpX9rmzE",
	title: "YouTube listing",
	artist: "Unprocessed credits",
	thumbnail: "",
};
const recording = "6e4d1d8c-9ec0-477e-bfa5-edcfdbe5303b";
const aiobahn = "85188b12-0c2a-4879-a98d-fa0f6efb4e89";

test("scrobbles use published Supabase recording and artist IDs for the exact media URL", async () => {
	const mediaId = "tLfXkvQ-ZDg";
	const track = spyOn(catalog, "getCatalogTrack").mockResolvedValue({
		videoId: mediaId,
		title: "Published title",
		artistCredit: "Aiobahn",
		editedAt: new Date().toISOString(),
		recording,
		credits: [{ name: "Aiobahn", musicbrainzId: aiobahn }],
	});
	const queue = spyOn(
		contributions,
		"prioritizeCatalogVideo",
	).mockImplementation(() => undefined);
	const fetch = spyOn(globalThis, "fetch");
	try {
		expect(await resolveListenMetadata(song, mediaId)).toEqual({
			trackName: "Published title",
			artistName: "Aiobahn",
			artistMbids: [aiobahn],
			mbids: { recording },
		});
		expect(track).toHaveBeenCalledWith(mediaId);
		expect(fetch).not.toHaveBeenCalled();
	} finally {
		fetch.mockRestore();
		track.mockRestore();
		queue.mockRestore();
	}
});

test("scrobbles keep provisional labels and request catalog processing when IDs are missing", async () => {
	const track = spyOn(catalog, "getCatalogTrack").mockResolvedValue(null);
	const queue = spyOn(
		contributions,
		"prioritizeCatalogVideo",
	).mockImplementation(() => undefined);
	const fetch = spyOn(globalThis, "fetch");
	try {
		const cached = {
			...song,
			artists: [{ name: "Aiobahn", musicbrainzId: aiobahn }],
		};
		expect(await resolveListenMetadata(cached)).toEqual({
			trackName: song.title,
			artistName: song.artist,
			artistMbids: [],
			mbids: null,
		});
		expect(queue).toHaveBeenCalledWith(song.id);
		expect(fetch).not.toHaveBeenCalled();
	} finally {
		fetch.mockRestore();
		track.mockRestore();
		queue.mockRestore();
	}
});

describe("submitListen", () => {
	/** Captures the next ListenBrainz request body. */
	function stubListenBrainz(): { request: () => unknown } {
		let captured: unknown = null;
		const stub = async (_input: RequestInfo | URL, init?: RequestInit) => {
			captured = JSON.parse(String(init?.body ?? "null"));
			return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
		};
		globalThis.fetch = Object.assign(stub, {
			preconnect: () => undefined,
		}) as typeof fetch;
		return { request: () => captured };
	}

	test("a scrobble is a single listen carrying listened_at", async () => {
		const { request } = stubListenBrainz();
		await submitListen({
			token: "tok",
			trackName: "Victory Over Truth",
			artistName: "Fox Stevenson",
			album: "Songs",
			videoId: "KULEu9Z52sg",
			listenedAt: 1_700_000_000,
		});
		const body = request() as {
			listen_type: string;
			payload: Array<Record<string, unknown>>;
		};
		expect(body.listen_type).toBe("single");
		expect(body.payload[0]).toMatchObject({
			listened_at: 1_700_000_000,
			track_metadata: {
				track_name: "Victory Over Truth",
				artist_name: "Fox Stevenson",
				release_name: "Songs",
				additional_info: {
					origin_url: "https://music.youtube.com/watch?v=KULEu9Z52sg",
					submission_client_version: packageJson.version,
				},
			},
		});
	});

	test("playing now can include a known artist without a recording match", async () => {
		const { request } = stubListenBrainz();
		const artist = "439f95cd-0799-4090-b6e3-f2a9fa331fcb";
		await submitListen({
			token: "tok",
			trackName: "愛の残滓 - Remnants of Love",
			artistName: "Nakuru Aitsuki",
			artistMbids: [artist],
		});
		const body = request() as {
			listen_type: string;
			payload: Array<Record<string, unknown>>;
		};
		expect(body.listen_type).toBe("playing_now");
		expect(body.payload[0]).not.toHaveProperty("listened_at");
		expect(body.payload[0]).toMatchObject({
			track_metadata: {
				additional_info: {
					artist_mbids: [artist],
					submission_client_version: packageJson.version,
				},
			},
		});
		expect(body.payload[0]).not.toHaveProperty(
			"track_metadata.additional_info.recording_mbid",
		);
	});
});
