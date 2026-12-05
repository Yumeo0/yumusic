import { expect, spyOn, test } from "bun:test";
import * as catalog from "../music/catalog";
import * as contributions from "../music/catalog-browse";
import * as youtube from "./client-session";
import { getSongPreview } from "./song-info";
import * as metadata from "./track-meta";

test("a pasted song immediately reuses its verified artist and queues the video for publication", async () => {
	const videoId = "zAmCpX9rmzE";
	const channelId = "UCFuipONWugAXoz4eqzuaN3A";
	const musicbrainzId = "439f95cd-0799-4090-b6e3-f2a9fa331fcb";
	const artist = { name: "Nakuru Aitsuki", id: channelId };
	const client = spyOn(youtube, "getYoutubeClient").mockResolvedValue({
		getBasicInfo: async () => ({
			basic_info: {
				title: "INTERNET YAMERO",
				author: "Nakuru Aitsuki - Topic",
				channel_id: channelId,
				is_private: false,
				is_unlisted: false,
			},
		}),
	} as unknown as Awaited<ReturnType<typeof youtube.getYoutubeClient>>);
	const trackMeta = spyOn(metadata, "getTrackMeta").mockResolvedValue({
		artists: [artist],
	});
	const track = spyOn(catalog, "getCatalogTrack").mockResolvedValue(null);
	const artists = spyOn(catalog, "lookupCatalogArtists").mockResolvedValue([
		{ channelId, musicbrainzId, verifiedAt: "2026-12-05T00:00:00Z" },
	]);
	const queue = spyOn(
		contributions,
		"prioritizeCatalogVideo",
	).mockImplementation(() => undefined);
	try {
		expect((await getSongPreview(videoId))?.song.artists).toEqual([
			{ ...artist, musicbrainzId },
		]);
		expect(queue).toHaveBeenCalledWith(videoId);
	} finally {
		for (const spy of [client, trackMeta, track, artists, queue])
			spy.mockRestore();
	}
});
