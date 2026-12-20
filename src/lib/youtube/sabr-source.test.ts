import { afterEach, expect, mock, spyOn, test } from "bun:test";
import {
	FormatInitializationMetadata,
	MediaHeader,
	UMPPartId,
	VideoPlaybackAbrRequest,
} from "googlevideo/protos";
import type { FormatStream } from "googlevideo/shared-types";
import { CompositeBuffer, UmpWriter } from "googlevideo/ump";
import { Constants } from "youtubei.js";
import type { Innertube, YT } from "youtubei.js/web";
import { botguardService, type PlaybackProof } from "./botguard-service";
import { createSabrAudioSource } from "./sabr-source";

afterEach(() => mock.restore());

const videoId = "test-video";
const format = { itag: 140, mimeType: "audio/mp4", bitrate: 128000 };
const primary = "rr4---sn-first.googlevideo.com";
const fallback = "rr3---sn-second.googlevideo.com";

function audioSegment(rendition = format, segment = 1, total = 1) {
	const buffer = new CompositeBuffer();
	const writer = new UmpWriter(buffer);
	writer.write(
		UMPPartId.FORMAT_INITIALIZATION_METADATA,
		FormatInitializationMetadata.encode({
			videoId,
			formatId: { itag: rendition.itag },
			mimeType: rendition.mimeType,
			endSegmentNum: String(total),
		}).finish(),
	);
	writer.write(
		UMPPartId.MEDIA_HEADER,
		MediaHeader.encode({
			videoId,
			itag: rendition.itag,
			headerId: 1,
			segmentNum: segment,
			durationMs: "1000",
		}).finish(),
	);
	writer.write(UMPPartId.MEDIA, new Uint8Array([1, 42, 43]));
	writer.write(UMPPartId.MEDIA_END, new Uint8Array([1]));
	return new Response(Buffer.concat(buffer.chunks), {
		headers: { "content-type": "application/vnd.yt-ump" },
	});
}

function audioSource(
	formats: FormatStream[],
	playerClient: "WEB" | "YTMUSIC",
	url: string,
) {
	spyOn(botguardService, "getPlaybackProof").mockResolvedValue({
		context: {
			client: {
				clientName: "WEB",
				clientVersion: "web-version",
				userAgent: "test",
			},
		},
	} as PlaybackProof);
	return createSabrAudioSource(
		videoId,
		{
			streaming_data: { adaptive_formats: formats },
		} as unknown as YT.VideoInfo,
		{
			session: { player: { decipher: async () => url } },
		} as unknown as Innertube,
		new AbortController().signal,
		{ playerClient },
	);
}

async function playMedia(
	firstResponse: Response,
	playerClient: "WEB" | "YTMUSIC" = "WEB",
	url = `https://${primary}/videoplayback?mn=sn-first%2Csn-second&fvip=3&sabr=1`,
) {
	const request = spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(firstResponse)
		.mockResolvedValueOnce(audioSegment());
	const open = await audioSource([format], playerClient, url);
	const session = open();
	try {
		const reader = session.audio.getReader();
		expect((await reader.read()).value).toEqual(new Uint8Array([42, 43]));
		expect((await reader.read()).done).toBe(true);
		for (const [, init] of request.mock.calls) {
			const body = VideoPlaybackAbrRequest.decode(init?.body as Uint8Array);
			const music = playerClient === "YTMUSIC";
			expect(body.streamerContext?.clientInfo).toMatchObject({
				clientName: Number(
					music
						? Constants.CLIENT_NAME_IDS.WEB_REMIX
						: Constants.CLIENT_NAME_IDS.WEB,
				),
				clientVersion: music
					? Constants.CLIENTS.YTMUSIC.VERSION
					: "web-version",
			});
		}
		return request.mock.calls.map(([input, init]) => {
			const query = new URL(String(input)).searchParams;
			const headers = new Headers(init?.headers);
			return {
				host: query.get("__host"),
				signature: query.get("sig"),
				requestNumber: query.get("rn"),
				fallbackCount: query.get("fallback_count"),
				hasBackup: headers.has("X-Proxy-Media-Fallback"),
				body: init?.body,
			};
		});
	} finally {
		session.dispose();
		request.mockRestore();
	}
}

const opus = {
	itag: 251,
	mimeType: 'audio/webm; codecs="opus"',
	audioQuality: "AUDIO_QUALITY_MEDIUM",
	bitrate: 135000,
	content_length: 3606402,
};
const highOpus = {
	...opus,
	itag: 774,
	audioQuality: "AUDIO_QUALITY_HIGH",
	bitrate: 266000,
	content_length: 7114910,
};

for (const chosen of [opus, highOpus]) {
	test(`SABR offers compatible audio together and keeps format ${chosen.itag} for segments and seeks`, async () => {
		const request = spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(audioSegment(chosen, 1, 2))
			.mockResolvedValueOnce(audioSegment(chosen, 2, 2))
			.mockResolvedValueOnce(audioSegment(chosen));
		const open = await audioSource(
			[
				highOpus,
				{ ...opus, itag: 252, bitrate: 160000, audioTrack: { id: "dub" } },
				{ ...opus, itag: 140, bitrate: 150000, mimeType: "audio/mp4" },
				opus,
			],
			"YTMUSIC",
			`https://${primary}/videoplayback?sabr=1`,
		);
		for (const offset of [0, 1000]) {
			const session = open(offset);
			try {
				const reader = session.audio.getReader();
				expect((await reader.read()).value).toEqual(new Uint8Array([42, 43]));
				expect(session.contentLength).toBe(chosen.content_length);
				if (!offset) expect((await reader.read()).done).toBe(false);
				expect((await reader.read()).done).toBe(true);
			} finally {
				session.dispose();
			}
		}
		const bodies = request.mock.calls.map(([, init]) =>
			VideoPlaybackAbrRequest.decode(init?.body as Uint8Array),
		);
		expect(
			bodies.map((body) => body.selectedAudioFormatIds.map((id) => id.itag)),
		).toEqual([[774, 251], [chosen.itag], [chosen.itag]]);
		expect(bodies[2].clientAbrState?.playerTimeMs).toBe("1000");
	});
}

test("a failed handshake moves the unsent request straight to the advertised backup", async () => {
	const slow = "rr4---sn-slow.googlevideo.com";
	const url = `https://${slow}/videoplayback?mn=sn-slow%2Csn-second&fvip=3&sabr=1`;
	const requests = await playMedia(
		new Response(null, {
			status: 502,
			headers: { "X-Proxy-Connect-Error": "1" },
		}),
		"YTMUSIC",
		url,
	);
	expect(requests).toHaveLength(2);
	expect(requests[0]).toMatchObject({ host: slow, hasBackup: true });
	expect(requests[1]).toMatchObject({
		host: fallback,
		fallbackCount: "1",
		hasBackup: false,
		requestNumber: requests[0].requestNumber,
	});
	expect(requests[1].body).toBe(requests[0].body);

	// A new song can skip a stalled host, but must use its own backup and signature.
	const next = `${url.replace("sn-second", "sn-third")}&sig=new`;
	const warm = await playMedia(audioSegment(), "YTMUSIC", next);
	expect(warm).toHaveLength(1);
	expect(warm[0]).toMatchObject({
		host: "rr3---sn-third.googlevideo.com",
		signature: "new",
	});

	spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60 * 1000);
	const recovered = await playMedia(audioSegment(), "YTMUSIC", next);
	expect(recovered[0].host).toBe(slow);
});

test("a single media host keeps the full connection window", async () => {
	const requests = await playMedia(
		audioSegment(),
		"WEB",
		`https://${primary}/videoplayback?mn=sn-first&fvip=3&sabr=1`,
	);
	expect(requests).toHaveLength(1);
	expect(requests[0]).toMatchObject({ host: primary, hasBackup: false });
});

test("an ordinary server error keeps the normal SABR retry on the advertised fallback", async () => {
	const requests = await playMedia(
		new Response(null, { status: 502 }),
		"YTMUSIC",
	);
	expect(requests.map(({ host }) => host)).toEqual([primary, fallback]);
	expect(requests[1].requestNumber).not.toBe(requests[0].requestNumber);
});

test("SABR keeps the original host for an authorization error", async () => {
	const requests = await playMedia(new Response(null, { status: 403 }));
	expect(requests.map(({ host }) => host)).toEqual([primary, primary]);
});
