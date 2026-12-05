import { expect, spyOn, test } from "bun:test";
import * as youtube from "./client-session";
import {
	fetchSongDescription,
	rememberSongDescription,
} from "./song-description";

test("explicit source inspection reuses descriptions already seen during playback", async () => {
	const client = spyOn(youtube, "getYoutubeClient");
	try {
		rememberSongDescription("zAmCpX9rmzE", "Original YouTube description");
		expect(await fetchSongDescription("zAmCpX9rmzE")).toBe(
			"Original YouTube description",
		);
		expect(client).not.toHaveBeenCalled();
	} finally {
		client.mockRestore();
	}
});
