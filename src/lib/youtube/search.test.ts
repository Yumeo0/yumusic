import { expect, mock, spyOn, test } from "bun:test";
import type { Innertube } from "youtubei.js/web";
import * as youtubeSession from "./client-session";
import { getTrackDurations, searchAll } from "./search";

test("the results route shares just the latest submitted search for its client", async () => {
	const search = mock(async (query: string) => ({ query }));
	const client = { music: { search } } as unknown as Innertube;
	const other = { music: { search } } as unknown as Innertube;
	const clock = spyOn(Date, "now").mockReturnValue(100);
	try {
		const initial = searchAll(client, "piano");
		expect(searchAll(client, "piano")).toBe(initial);
		await initial;
		expect(searchAll(client, "piano")).toBe(initial);
		expect(searchAll(other, "piano")).not.toBe(initial);
		clock.mockReturnValue(30_100);
		expect(searchAll(client, "piano")).not.toBe(initial);
		await searchAll(client, "violin");
		await searchAll(client, "piano");
		expect(search).toHaveBeenCalledTimes(5);
	} finally {
		clock.mockRestore();
	}
});

test("a failed search can be retried and cannot evict a newer result", async () => {
	const delayed = Promise.withResolvers<never>();
	const search = mock(async () => ({}))
		.mockRejectedValueOnce(new Error("offline"))
		.mockReturnValueOnce(delayed.promise);
	const client = { music: { search } } as unknown as Innertube;
	await expect(searchAll(client, "piano")).rejects.toThrow("offline");
	const retry = searchAll(client, "piano");
	const next = searchAll(client, "violin");
	delayed.reject(new Error("timeout"));
	await expect(retry).rejects.toThrow("timeout");
	expect(searchAll(client, "violin")).toBe(next);
	expect(search).toHaveBeenCalledTimes(3);
});

function mockQueueFetch(fetch: Innertube["session"]["http"]["fetch"]) {
	const client = { session: { http: { fetch } } } as unknown as Innertube;
	return spyOn(youtubeSession, "getYoutubeClient").mockResolvedValue(client);
}

test("duration backfill preserves the music queue request with an abort signal", async () => {
	const fetch = mock(async () =>
		Response.json({
			contents: [
				{
					playlistPanelVideoRenderer: {
						videoId: "ABCDEFGHIJK",
						lengthText: { runs: [{ text: "3:26" }] },
					},
				},
			],
		}),
	);
	const client = mockQueueFetch(fetch);
	const { signal } = new AbortController();
	try {
		const durations = await getTrackDurations(["ABCDEFGHIJK"], signal);
		expect(durations.get("ABCDEFGHIJK")).toBe("3:26");
		expect(fetch).toHaveBeenCalledWith(
			"/music/get_queue",
			expect.objectContaining({
				method: "POST",
				body: JSON.stringify({
					videoIds: ["ABCDEFGHIJK"],
					client: "YTMUSIC",
					isAudioOnly: true,
				}),
				signal,
			}),
		);
	} finally {
		client.mockRestore();
	}
});

test("duration backfill drops a response that arrives after cancellation", async () => {
	const response = Promise.withResolvers<Response>();
	const started = Promise.withResolvers<void>();
	const fetch = mock(() => {
		started.resolve();
		return response.promise;
	});
	const client = mockQueueFetch(fetch);
	const controller = new AbortController();
	try {
		const durations = getTrackDurations(["ABCDEFGHIJK"], controller.signal);
		await started.promise;
		controller.abort();
		response.resolve(Response.json({}));
		await expect(durations).rejects.toHaveProperty("name", "AbortError");
	} finally {
		client.mockRestore();
	}
});
