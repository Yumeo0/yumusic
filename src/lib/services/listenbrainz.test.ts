import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import packageJson from "../../../package.json";
import * as catalog from "../music/catalog";
import * as contributions from "../music/catalog-browse";
import { findRecording, submitListen } from "./listenbrainz";

const store = new Map<string, string>();

/** Minimal localStorage stub for the MBID/artist caches. */
function installLocalStorageStub() {
	store.clear();
	Object.defineProperty(globalThis, "localStorage", {
		configurable: true,
		writable: true,
		value: {
			getItem: (key: string) => store.get(key) ?? null,
			setItem: (key: string, value: string) => {
				store.set(key, value);
			},
			removeItem: (key: string) => {
				store.delete(key);
			},
		},
	});
}

const realFetch = globalThis.fetch;
const requests: string[] = [];

/** Serves the handler's JSON body (or its Response) to every MB request. */
function stubMusicBrainz(handler: (url: URL) => unknown) {
	const stub = async (input: RequestInfo | URL) => {
		const url = new URL(String(input));
		requests.push(decodeURIComponent(url.pathname + url.search));
		const result = handler(url);
		if (result instanceof Response) return result;
		return new Response(JSON.stringify(result), {
			headers: { "Content-Type": "application/json" },
			status: 200,
		});
	};
	globalThis.fetch = Object.assign(stub, {
		preconnect: () => undefined,
	}) as typeof fetch;
}

beforeEach(() => {
	installLocalStorageStub();
	requests.length = 0;
});

afterEach(() => {
	globalThis.fetch = realFetch;
});

describe("findRecording artist resolution", () => {
	test("an uncached or cached scrobble match reaches the catalog for verification", async () => {
		const videoId = "lQJQvEsVfZ0";
		const recording = "6e4d1d8c-9ec0-477e-bfa5-edcfdbe5303b";
		const title = "1% Battery Girl";
		const artist = "Sān-Z";
		const lookup = spyOn(catalog, "getCatalogTrack").mockResolvedValue({
			videoId,
			title,
			artistCredit: artist,
			credits: [],
			recordingCheckedAt: new Date().toISOString(),
		});
		const contribute = spyOn(
			contributions,
			"contributeCatalogRecording",
		).mockImplementation(() => undefined);
		stubMusicBrainz((url) => {
			if (url.pathname.endsWith("/url"))
				return new Response(null, { status: 404 });
			return url.pathname.endsWith("/artist")
				? { artists: [{ name: artist }] }
				: {
						recordings: [
							{
								id: recording,
								title,
								length: 208546,
								"artist-credit": [{ name: artist }],
							},
						],
					};
		});
		try {
			expect(
				await findRecording(title, artist, 209, ["ChiliChill"], videoId),
			).toMatchObject({ recording });
			expect(contribute).toHaveBeenLastCalledWith(videoId, recording);
			const firstRequestCount = requests.length;
			expect(
				await findRecording(title, artist, 209, ["ChiliChill"], videoId),
			).toMatchObject({ recording });
			expect(requests).toHaveLength(firstRequestCount);
			expect(contribute).toHaveBeenCalledTimes(2);
		} finally {
			lookup.mockRestore();
			contribute.mockRestore();
		}
	});

	test("scrobbling prefers the catalog IDs for the exact playing video", async () => {
		const recording = "1415eedb-4249-44f4-8651-7f38cb46577f";
		const artist = "c902f8a9-d4a7-4e31-b764-34b8edc108e4";
		const lookup = spyOn(catalog, "getCatalogTrack").mockResolvedValue({
			videoId: "abcdefghijk",
			title: "Catalog song",
			artistCredit: "Catalog artist",
			recording,
			artist: { name: "Catalog artist", musicbrainzId: artist },
			credits: [{ name: "Catalog artist", musicbrainzId: artist }],
		});
		const previouslyMatched = "ceac13ed-3a5d-4c79-a138-2401b8c17b41";
		store.set(
			"yumusic:mbids",
			JSON.stringify({
				"catalog artist::catalog song::": { recording: previouslyMatched },
			}),
		);
		stubMusicBrainz((url) => {
			if (url.pathname.endsWith("/url"))
				return {
					relations: [
						{ recording: { id: recording } },
						{ recording: { id: previouslyMatched } },
					],
				};
			throw new Error("An exact catalog hit should skip MusicBrainz search");
		});
		try {
			expect(
				await findRecording(
					"Catalog song",
					"Catalog artist",
					180,
					[],
					"abcdefghijk",
				),
			).toEqual({ recording, artists: [artist] });
			expect(lookup).toHaveBeenCalledWith("abcdefghijk");
			expect(requests).toEqual([]);
			lookup.mockResolvedValue(null);
			expect(
				await findRecording(
					"Catalog song",
					"Catalog artist",
					180,
					[],
					"lmnopqrstuv",
				),
			).toEqual({ recording: previouslyMatched });
			expect(requests).toEqual([
				"/ws/2/url?resource=https://www.youtube.com/watch?v=lmnopqrstuv&inc=recording-rels&fmt=json",
			]);
		} finally {
			lookup.mockRestore();
		}
	});

	test("scrobbling prefers the exact video link over a cached title match", async () => {
		const videoId = "K0WRNxEgnoE";
		const recording = "732b9b10-33d1-4aaf-a753-f8190f4aac1c";
		const artist = "6ac7acd1-2720-4733-9f98-cc5163bdce21";
		const lookup = spyOn(catalog, "getCatalogTrack").mockResolvedValue(null);
		const contribute = spyOn(
			contributions,
			"contributeCatalogRecording",
		).mockImplementation(() => undefined);
		store.set(
			"yumusic:mbids",
			JSON.stringify({
				"muto::flos::": { recording: "08bece8d-8695-47d0-b361-61fd1955987f" },
			}),
		);
		stubMusicBrainz((url) => {
			if (url.pathname === "/ws/2/url") {
				expect(url.searchParams.get("resource")).toBe(
					`https://www.youtube.com/watch?v=${videoId}`,
				);
				expect(url.searchParams.get("inc")).toBe("recording-rels");
				return {
					id: "af151c92-7d2a-47a8-a1f7-2aad35aa32d7",
					relations: [{ recording: { id: recording } }],
				};
			}
			expect(url.pathname).toBe(`/ws/2/recording/${recording}`);
			return { id: recording, "artist-credit": [{ artist: { id: artist } }] };
		});
		try {
			const [playing, finished] = await Promise.all([
				findRecording("flos", "Muto", 257, [], videoId),
				findRecording("flos", "Muto", 257, [], videoId),
			]);
			expect(playing).toMatchObject({ recording, artists: [artist] });
			expect(finished).toEqual(playing);
			// A localized credit for the same video reuses the verified match.
			expect(await findRecording("flos", "むﾄ", 257, [], videoId)).toEqual(
				playing,
			);
			expect(contribute).toHaveBeenLastCalledWith(videoId, recording);
			expect(requests).toHaveLength(2);
		} finally {
			lookup.mockRestore();
			contribute.mockRestore();
		}
	});

	test("resolves an aliased artist before searching the recording", async () => {
		stubMusicBrainz((url) => {
			if (url.pathname.endsWith("/artist")) {
				return {
					artists: [
						{
							score: 100,
							name: "沙花叉クロヱ",
							"sort-name": "Sakamata, Chloe",
							aliases: [{ name: "Sakamata Chloe" }],
						},
					],
				};
			}
			return {
				recordings: [
					{
						id: "dce0a347-c29e-46c4-8d84-7ede8745dcd2",
						title: "モードク",
						length: 167900,
						"artist-credit": [
							{
								name: "沙花叉クロヱ",
								artist: {
									id: "d57e1081-75c6-4b6c-89e8-967c763f6829",
									name: "沙花叉クロヱ",
								},
							},
						],
						releases: [{ id: "c62c93d9-0ce0-4370-ba6c-c7aaea4ed6cc" }],
					},
				],
			};
		});

		const mbids = await findRecording("モードク", "Sakamata Chloe", 168);
		expect(mbids?.recording).toBe("dce0a347-c29e-46c4-8d84-7ede8745dcd2");
		expect(mbids?.artists).toEqual(["d57e1081-75c6-4b6c-89e8-967c763f6829"]);
		expect(mbids?.release).toBe("c62c93d9-0ce0-4370-ba6c-c7aaea4ed6cc");
		// The artist search runs first; the recording search uses its name.
		expect(requests).toHaveLength(2);
		expect(requests[0]).toContain("artist?query=Sakamata Chloe");
		expect(requests[1]).toContain(
			'recording?query=recording:"モードク" AND artist:"沙花叉クロヱ"',
		);
	});

	test("falls back to the given artist name when no artist matches", async () => {
		stubMusicBrainz((url) => {
			if (url.pathname.endsWith("/artist")) {
				return { artists: [{ score: 100, name: "Someone Else" }] };
			}
			return { recordings: [] };
		});

		const mbids = await findRecording("モードク", "Nobody At All", 168);
		expect(mbids).toBeNull();
		// The unmatched artist search must not redirect the recording query;
		// after the fielded attempt the unfielded "title artist" fallback runs.
		expect(requests).toHaveLength(3);
		expect(requests[1]).toContain('artist:"Nobody At All"');
		expect(requests[2]).toContain("query=モードク Nobody At All");
	});

	test("a title the catalog doesn't carry finds its recording unfielded", async () => {
		// "❥ バッドエンドメーカー" is stored as "バッドエンドメーカー": the
		// fielded query misses, the unfielded page search finds the cover.
		stubMusicBrainz((url) => {
			if (url.pathname.endsWith("/artist")) {
				return { artists: [{ score: 100, name: "月乃" }] };
			}
			const query = url.searchParams.get("query") ?? "";
			if (query.startsWith("recording:")) return { recordings: [] };
			return {
				recordings: [
					{
						id: "45903c96-d764-4c7f-8db7-ea82b98070e6",
						title: "バッドエンドメーカー",
						length: 195000,
						"artist-credit": [
							{ name: "月乃", artist: { id: "tsukino-id", name: "月乃" } },
						],
						releases: [],
					},
				],
			};
		});

		const mbids = await findRecording("❥ バッドエンドメーカー", "月乃", 195);
		expect(mbids?.recording).toBe("45903c96-d764-4c7f-8db7-ea82b98070e6");
		expect(requests[2]).toContain("query=❥ バッドエンドメーカー 月乃");
	});

	test("an artist that isn't on MusicBrainz matches nothing", async () => {
		// The title search returns the original by another artist; without an
		// artist match nothing may be linked.
		stubMusicBrainz((url) => {
			if (url.pathname.endsWith("/artist")) return { artists: [] };
			return {
				recordings: [
					{
						id: "original-id",
						title: "ときめきちゅるぴかきゅるるらった",
						length: 159000,
						"artist-credit": [
							{
								name: "p-katsu",
								artist: { id: "p-katsu-id", name: "p-katsu" },
							},
						],
						releases: [],
					},
				],
			};
		});

		const mbids = await findRecording(
			"ときめきちゅるぴかきゅるるらった",
			"加猫 のか",
			159,
		);
		expect(mbids).toBeNull();
	});

	test("a busy MusicBrainz is retried on the next lookup", async () => {
		let recordingCalls = 0;
		stubMusicBrainz((url) => {
			if (url.pathname.endsWith("/artist")) {
				return {
					artists: [
						{
							score: 100,
							name: "ナナヲアカリ",
							aliases: [{ name: "NANAOAKARI" }],
						},
					],
				};
			}
			recordingCalls += 1;
			// The lookup and its single retry are busy; later ones get through.
			if (recordingCalls <= 2) return new Response("busy", { status: 503 });
			return {
				recordings: [
					{
						id: "36a03f56-8ef5-47f0-a293-225bd52b40c0",
						title: "キュートフィクション",
						length: 220000,
						"artist-credit": [
							{
								name: "ナナヲアカリ",
								artist: { id: "nanawo-id", name: "ナナヲアカリ" },
							},
						],
						releases: [],
					},
				],
			};
		});

		// The busy attempt must not poison the session: the next call retries.
		expect(
			await findRecording("キュートフィクション", "NANAOAKARI", 221),
		).toBeNull();
		const mbids = await findRecording(
			"キュートフィクション",
			"NANAOAKARI",
			221,
		);
		expect(mbids?.recording).toBe("36a03f56-8ef5-47f0-a293-225bd52b40c0");
	});

	test("an artist matched only through its linked profiles still resolves", async () => {
		// "Exsy" finds えくしい through twitter.com/exsy_ugoemo; there is no
		// alias, so the linked profiles corroborate the top hit.
		stubMusicBrainz((url) => {
			if (url.pathname.startsWith("/ws/2/artist/")) {
				return {
					relations: [{ url: { resource: "https://twitter.com/exsy_ugoemo" } }],
				};
			}
			if (url.pathname.endsWith("/artist")) {
				return {
					artists: [
						{
							id: "exsy-id",
							score: 100,
							name: "えくしい",
							"sort-name": "えくしい",
						},
					],
				};
			}
			return {
				recordings: [
					{
						id: "5e3197cf-0b99-48c5-9907-73e44fdb5538",
						title: "なんとかしてよ",
						length: 129000,
						"artist-credit": [
							{ name: "えくしい", artist: { id: "exsy-id", name: "えくしい" } },
							{ name: "重音テト", artist: { id: "teto-id", name: "重音テト" } },
						],
						releases: [],
					},
				],
			};
		});

		const mbids = await findRecording("なんとかしてよ", "Exsy", 130);
		expect(mbids?.recording).toBe("5e3197cf-0b99-48c5-9907-73e44fdb5538");
		expect(requests[1]).toContain("/ws/2/artist/exsy-id?inc=url-rels");
	});

	test("an unrelated top hit stays unmatched without link evidence", async () => {
		// "加猫 のか" doesn't exist; MB's top hit is another artist (score 100)
		// whose links don't carry the name, so it must not be adopted.
		stubMusicBrainz((url) => {
			if (url.pathname.startsWith("/ws/2/artist/")) {
				return {
					relations: [{ url: { resource: "https://twitter.com/catsystem" } }],
				};
			}
			if (url.pathname.endsWith("/artist")) {
				return { artists: [{ id: "cat-id", score: 100, name: "猫 シ Corp." }] };
			}
			return {
				recordings: [
					{
						id: "original-id",
						title: "ときめきちゅるぴかきゅるるらった",
						length: 159000,
						"artist-credit": [
							{
								name: "p-katsu",
								artist: { id: "p-katsu-id", name: "p-katsu" },
							},
						],
						releases: [],
					},
				],
			};
		});

		const mbids = await findRecording(
			"ときめきちゅるぴかきゅるるらった",
			"加猫 のか",
			159,
		);
		expect(mbids).toBeNull();
	});

	test("matches a name whose words are in a different order", async () => {
		stubMusicBrainz((url) => {
			if (url.pathname.endsWith("/artist")) {
				return {
					artists: [
						{
							score: 100,
							name: "藍月なくる",
							"sort-name": "Aitsuki, Nakuru",
							aliases: [{ name: "Aitsuki Nakuru" }],
						},
					],
				};
			}
			return {
				recordings: [
					{
						id: "f9bef3ac-65d5-46e3-bd46-a2f9d3a6d465",
						title: "ヘヴンリィ",
						length: 194000,
						"artist-credit": [
							{
								name: "藍月なくる",
								artist: {
									id: "439f95cd-0799-4090-b6e3-f2a9fa331fcb",
									name: "藍月なくる",
								},
							},
						],
						releases: [{ id: "05124fd0-88c5-40a8-afba-68325c677756" }],
					},
				],
			};
		});

		const mbids = await findRecording("ヘヴンリィ", "Nakuru Aitsuki", 195);
		expect(mbids?.recording).toBe("f9bef3ac-65d5-46e3-bd46-a2f9d3a6d465");
		expect(requests[1]).toContain('artist:"藍月なくる"');
	});

	test("retries once when the search server reports being busy", async () => {
		let artistCalls = 0;
		stubMusicBrainz((url) => {
			if (url.pathname.endsWith("/artist")) {
				artistCalls += 1;
				if (artistCalls === 1) return new Response("busy", { status: 503 });
				return { artists: [{ score: 100, name: "Ado" }] };
			}
			return {
				recordings: [
					{
						id: "11111111-2222-3333-4444-555555555555",
						title: "唱",
						length: 200000,
						"artist-credit": [
							{ name: "Ado", artist: { id: "ado-id", name: "Ado" } },
						],
						releases: [{ id: "release-id" }],
					},
				],
			};
		});

		const mbids = await findRecording("唱", "Ado", 200);
		expect(mbids?.recording).toBe("11111111-2222-3333-4444-555555555555");
		expect(artistCalls).toBe(2);
	});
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
