import { expect, spyOn, test } from "bun:test";
import * as trackSource from "../player/track-source";
import { WrappedPreviewPlayer } from "./preview-player";
import type { WrappedCue } from "./story";

function mediaElement() {
	return Object.assign(new EventTarget(), {
		src: "",
		paused: true,
		volume: 0,
		async play() {
			this.paused = false;
		},
		pause() {
			this.paused = true;
		},
	});
}

function cue(key: string, videoId: string): WrappedCue {
	return {
		key,
		seconds: 13,
		tracks: [
			{
				id: key,
				label: key,
				credit: "Artist",
				videoId,
				count: 1,
				first: 0,
				last: 0,
			},
		],
	};
}

test("rewinding stops an unrelated preview while the earlier track loads", async () => {
	const earlier = cue("Earlier", "CaTiiF16iEs");
	const later = cue("Later", "H6fSsLmIhW4");
	const earlierLoad = Promise.withResolvers<void>();
	const earlierPlaying = Promise.withResolvers<void>();
	const laterPlaying = Promise.withResolvers<void>();
	const media = [mediaElement(), mediaElement()];
	const load = spyOn(trackSource, "loadTrack").mockImplementation(
		async (_, song) => {
			if (song.title === earlier.key) await earlierLoad.promise;
			return { song };
		},
	);
	const player = new WrappedPreviewPlayer(
		media as unknown as HTMLVideoElement[],
		0.5,
		({ status, song }) => {
			if (status !== "playing") return;
			if (song?.title === later.key) laterPlaying.resolve();
			if (song?.title === earlier.key) earlierPlaying.resolve();
		},
	);
	try {
		player.select({
			position: 2,
			cue: later,
			playing: true,
			background: false,
		});
		await laterPlaying.promise;
		expect(media.some(({ paused }) => !paused)).toBe(true);

		player.select({
			position: 1,
			cue: earlier,
			playing: true,
			background: false,
		});
		expect(media.every(({ paused }) => paused)).toBe(true);
		earlierLoad.resolve();
		await earlierPlaying.promise;

		const playingDeck = media.find(({ paused }) => !paused);
		const sameSong = {
			...earlier,
			key: "Same song in another chapter",
			tracks: earlier.tracks.map((track) => ({ ...track, videoId: undefined })),
		};
		player.select({
			position: 0,
			cue: sameSong,
			playing: true,
			background: false,
		});
		expect(playingDeck?.paused).toBe(false);
		expect(load).toHaveBeenCalledTimes(2);
	} finally {
		player.dispose();
		load.mockRestore();
	}
});
