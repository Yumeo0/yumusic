import { expect, spyOn, test } from "bun:test";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "../sync/client";
import {
	getYouTubeSyncAccount,
	setYouTubeSyncAccount,
} from "../sync/youtube-account";
import {
	catalogContributionResumeAt,
	contributeCatalogBrowseTarget,
	contributeCatalogPlayback,
	getCatalogTrack,
} from "./catalog";

test("playback can publish and refresh a song after the browse quota is exhausted", async () => {
	const videoId = "tLfXkvQ-ZDg";
	const recording = "d885830c-1c4c-47e5-ae8d-457e66764383";
	const owner = "test-catalog-account";
	const email = "test@example.com";
	const windowBefore = Object.getOwnPropertyDescriptor(globalThis, "window");
	const accountBefore = getYouTubeSyncAccount();
	Object.defineProperty(globalThis, "window", {
		configurable: true,
		value: new EventTarget(),
	});
	setYouTubeSyncAccount({ status: "ready", email });
	const time = spyOn(Date, "now").mockReturnValue(Date.now() - 15_000);
	const session = spyOn(supabase.auth, "getSession").mockResolvedValue({
		data: {
			session: {
				access_token: "test",
				refresh_token: "test-refresh",
				token_type: "bearer",
				expires_in: 3_600,
				user: {
					id: owner,
					aud: "authenticated",
					created_at: new Date().toISOString(),
					app_metadata: {},
					user_metadata: {},
					identities: [
						{
							id: owner,
							identity_id: owner,
							user_id: owner,
							provider: "google",
							identity_data: { email },
						},
					],
				},
			},
		},
		error: null,
	});
	const requests: unknown[] = [];
	Object.defineProperty(supabase, "functions", {
		configurable: true,
		value: {
			async invoke(_name: string, { body }: { body: unknown }) {
				requests.push(body);
				if (requests.length === 1)
					return {
						data: null,
						error: new FunctionsHttpError(
							Response.json(
								{ status: "rate_limited", followup: false },
								{ status: 429, headers: { "Retry-After": "1" } },
							),
						),
					};
				return { data: { status: "accepted" }, error: null };
			},
		},
	});
	const query = {
		select: () => query,
		in: () => query,
		abortSignal: () => query,
		overrideTypes: async () => ({
			data: [
				{
					youtube_id: videoId,
					title: "美人局",
					recording_mbid: recording,
					music_catalog_song_credits: [],
				},
			],
			error: null,
		}),
	};
	const from = spyOn(supabase, "from").mockReturnValue(query as never);
	try {
		expect(
			await contributeCatalogBrowseTarget(
				{ videoId },
				owner,
				new AbortController().signal,
			),
		).toBe("paused");
		expect(catalogContributionResumeAt()).toBeGreaterThan(Date.now());
		await contributeCatalogPlayback(videoId);
		expect(requests).toEqual([{ videoId }, { videoId, playback: true }]);
		expect(from).toHaveBeenCalledWith("music_catalog_songs");
		expect((await getCatalogTrack(videoId))?.recording).toBe(recording);
	} finally {
		from.mockRestore();
		Reflect.deleteProperty(supabase, "functions");
		session.mockRestore();
		time.mockRestore();
		setYouTubeSyncAccount(accountBefore);
		if (windowBefore) Object.defineProperty(globalThis, "window", windowBefore);
		else Reflect.deleteProperty(globalThis, "window");
	}
});
