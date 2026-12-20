import { afterEach, expect, mock, spyOn, test } from "bun:test";
import {
	FormatInitializationMetadata,
	MediaHeader,
	UMPPartId,
} from "googlevideo/protos";
import { CompositeBuffer, UmpWriter } from "googlevideo/ump";
import type { Innertube, YT } from "youtubei.js/web";
import { botguardService, type PlaybackProof } from "./botguard-service";
import { createSabrAudioSource } from "./sabr-source";

afterEach(() => mock.restore());

const videoId = "test-video";
const format = { itag: 140, mimeType: "audio/mp4", bitrate: 128000 };
const primary = "rr4---sn-first.googlevideo.com";
const fallback = "rr3---sn-second.googlevideo.com";

function audioSegment() {
	const buffer = new CompositeBuffer();
	const writer = new UmpWriter(buffer);
	writer.write(
		UMPPartId.FORMAT_INITIALIZATION_METADATA,
		FormatInitializationMetadata.encode({
			videoId,
			formatId: { itag: format.itag },
			mimeType: format.mimeType,
			endSegmentNum: "1",
		}).finish(),
	);
	writer.write(
		UMPPartId.MEDIA_HEADER,
		MediaHeader.encode({
			videoId,
			itag: format.itag,
			headerId: 1,
			segmentNum: 1,
			durationMs: "1000",
		}).finish(),
	);
	writer.write(UMPPartId.MEDIA, new Uint8Array([1, 42, 43]));
	writer.write(UMPPartId.MEDIA_END, new Uint8Array([1]));
	return new Response(Buffer.concat(buffer.chunks), {
		headers: { "content-type": "application/vnd.yt-ump" },
	});
}

async function playAfterError(status: number) {
	const url = `https://${primary}/videoplayback?mn=sn-first%2Csn-second&fvip=3&sabr=1`;
	spyOn(botguardService, "getPlaybackProof").mockResolvedValue({
		context: { client: { clientName: "WEB", userAgent: "test" } },
	} as PlaybackProof);
	const request = spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(new Response(null, { status }))
		.mockResolvedValueOnce(audioSegment());
	const open = await createSabrAudioSource(
		videoId,
		{
			streaming_data: { adaptive_formats: [format] },
		} as unknown as YT.VideoInfo,
		{
			session: { player: { decipher: async () => url } },
		} as unknown as Innertube,
		new AbortController().signal,
	);
	const session = open();
	try {
		const reader = session.audio.getReader();
		expect((await reader.read()).value).toEqual(new Uint8Array([42, 43]));
		expect((await reader.read()).done).toBe(true);
		return request.mock.calls.map(([input]) =>
			new URL(String(input)).searchParams.get("__host"),
		);
	} finally {
		session.dispose();
	}
}

test("SABR retries a failed proxy connection on the advertised fallback and delivers audio", async () => {
	expect(await playAfterError(500)).toEqual([primary, fallback]);
});

test("SABR keeps the original host for an authorization error", async () => {
	expect(await playAfterError(403)).toEqual([primary, primary]);
});
