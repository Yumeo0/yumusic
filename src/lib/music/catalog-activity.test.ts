import { expect, test } from "bun:test";
import {
	catalogActivitySnapshot,
	rememberCatalogActivityTitles,
	trackCatalogActivity,
} from "./catalog-activity";

test("overlapping catalog requests share a song row until all requests settle", async () => {
	const videoId = "Activity001";
	const otherId = "Activity002";
	const lookup = Promise.withResolvers<void>();
	const match = Promise.withResolvers<void>();
	const first = trackCatalogActivity(
		[videoId, otherId, videoId],
		"supabase",
		() => lookup.promise,
	);
	const second = trackCatalogActivity(
		[videoId],
		"musicbrainz",
		() => match.promise,
	);
	rememberCatalogActivityTitles([{ id: videoId, title: "First song" }]);
	expect(catalogActivitySnapshot().songs).toEqual([
		{ videoId, title: "First song", stages: ["supabase", "musicbrainz"] },
		{ videoId: otherId, title: undefined, stages: ["supabase"] },
	]);
	lookup.resolve();
	await first;
	expect(catalogActivitySnapshot().songs).toEqual([
		{ videoId, title: "First song", stages: ["musicbrainz"] },
	]);
	const outcome = second.catch((error: unknown) => error);
	match.reject(new Error("Request failed"));
	expect(await outcome).toEqual(new Error("Request failed"));
	expect(catalogActivitySnapshot().songs).toEqual([]);
});
