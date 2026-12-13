import { createClient } from "npm:@supabase/supabase-js@2.119.2";
import {
	CATALOG_ARTIST_CHANNEL_CHECK_VERSION,
	CATALOG_SUBMISSION_BATCH_SIZE,
} from "../../../src/lib/music/catalog-policy.ts";
import {
	type CatalogVideoSnapshot,
	readCatalogArtistSnapshot,
	readCatalogVideoSnapshot,
	readTiming,
	videoIdPattern,
} from "../../../src/lib/music/catalog-submission.ts";
import { readSongTitleMetadata } from "../../../src/lib/music/song-title-metadata.ts";
import type { Database } from "../../../src/lib/sync/database.types.ts";
import { isCatalogAdmin } from "../_shared/catalog-admin.ts";

// biome-ignore lint/correctness/noUndeclaredVariables: Supabase Edge runtime global.
const env = Deno.env;
const projectUrl = env.get("SUPABASE_URL");
const serverKey = env.get("SUPABASE_SERVICE_ROLE_KEY");
if (!projectUrl || !serverKey)
	throw new Error("Missing Supabase runtime configuration");
const admin = createClient<Database>(projectUrl, serverKey, {
	auth: { persistSession: false, autoRefreshToken: false },
});
const trustedContributors = new Set(
	(env.get("MUSIC_CATALOG_TIMING_CONTRIBUTORS") ?? "")
		.split(",")
		.map((id: string) => id.trim())
		.filter(Boolean),
);
const cors = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Headers":
		"authorization, apikey, content-type, x-client-info, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
	"Access-Control-Allow-Methods": "POST, OPTIONS",
	"Cache-Control": "no-store",
};
const reply = (status: number, body: unknown) =>
	Response.json(body, { status, headers: cors });

async function publishVideo(snapshot: CatalogVideoSnapshot) {
	const { videoId, metadata, baseVerifiedAt, artists, channelChecks } =
		snapshot;
	const result = await admin.rpc("publish_client_catalog_video", {
		p_youtube_id: videoId,
		p_base_verified_at: baseVerifiedAt,
		p_metadata: metadata,
		p_artists: artists,
		p_channel_checks: channelChecks,
		p_channel_check_version: CATALOG_ARTIST_CHANNEL_CHECK_VERSION,
	});
	if (result.error) {
		console.warn(
			"[music-catalog] Publication pending",
			videoId,
			result.error.code,
		);
		return { videoId, status: "pending" };
	}
	return { videoId, status: result.data };
}

// biome-ignore lint/correctness/noUndeclaredVariables: Supabase Edge runtime global.
Deno.serve(async (request: Request) => {
	if (request.method === "OPTIONS")
		return new Response(null, { headers: cors });
	if (request.method !== "POST")
		return reply(405, { status: "method_not_allowed" });
	const authorization = request.headers.get("Authorization");
	if (!authorization?.startsWith("Bearer "))
		return reply(401, { status: "sign_in_required" });
	const {
		data: { user },
		error,
	} = await admin.auth.getUser(authorization.slice(7));
	if (error || !user || user.is_anonymous)
		return reply(401, { status: "sign_in_required" });
	let input: Record<string, unknown>;
	try {
		const body = await request.text();
		if (body.length > 200_000)
			return reply(413, { status: "request_too_large" });
		const decoded: unknown = JSON.parse(body);
		if (!decoded || typeof decoded !== "object" || Array.isArray(decoded))
			return reply(400, { status: "invalid_request" });
		input = decoded as Record<string, unknown>;
	} catch {
		return reply(400, { status: "invalid_request" });
	}
	try {
		if (input.videos !== undefined) {
			if (
				!Array.isArray(input.videos) ||
				!input.videos.length ||
				input.videos.length > CATALOG_SUBMISSION_BATCH_SIZE
			)
				return reply(400, { status: "invalid_request" });
			const videos = new Map<string, CatalogVideoSnapshot>();
			for (const value of input.videos) {
				const snapshot = readCatalogVideoSnapshot(value);
				if (!snapshot || videos.has(snapshot.videoId))
					return reply(422, { status: "invalid_metadata" });
				videos.set(snapshot.videoId, snapshot);
			}
			return reply(200, {
				items: await Promise.all([...videos.values()].map(publishVideo)),
			});
		}
		if (input.artist !== undefined) {
			const artist = readCatalogArtistSnapshot(input.artist);
			if (!artist) return reply(422, { status: "invalid_metadata" });
			const result = await admin.rpc("publish_client_catalog_artist", {
				p_youtube_id: artist.youtubeId,
				p_name: artist.name,
				p_musicbrainz_id: artist.artistMbid ?? null,
				p_alternative_names: artist.alternativeNames,
				p_musicbrainz_aliases: artist.musicbrainzAliases ?? null,
				p_name_language: artist.nameLanguage,
				p_name_type: artist.nameType,
				p_alternative_name_entries: artist.alternativeNameEntries,
			});
			if (result.error) throw result.error;
			return reply(200, { status: "accepted" });
		}
		const { videoId } = input;
		if (
			typeof videoId === "string" &&
			videoIdPattern.test(videoId) &&
			input.highlight !== undefined
		) {
			const highlight = readTiming(input.highlight);
			if (!highlight) return reply(422, { status: "invalid_timing" });
			const song = await admin
				.from("music_catalog_songs")
				.select("verified_at,title_metadata")
				.eq("youtube_id", videoId)
				.maybeSingle();
			if (song.error) throw song.error;
			if (!song.data?.verified_at)
				return reply(409, { status: "catalog_source_missing" });
			const duration = readSongTitleMetadata(
				song.data.title_metadata,
			)?.durationMs;
			if (duration && Math.abs(duration - highlight.durationMs) > 3_000)
				return reply(422, { status: "timing_duration_mismatch" });
			let trusted =
				trustedContributors.has(user.id) || (await isCatalogAdmin(user));
			if (!trusted) {
				const permission = await admin.rpc("catalog_is_trusted_user", {
					p_user_id: user.id,
				});
				if (permission.error) throw permission.error;
				trusted = permission.data === true;
			}
			const result = await admin.rpc("publish_music_catalog_video", {
				p_youtube_id: videoId,
				p_metadata: null,
				p_highlight: highlight,
				p_trusted: trusted,
			});
			if (result.error) throw result.error;
			return reply(200, { status: "accepted" });
		}
		return reply(400, { status: "client_metadata_required" });
	} catch (error) {
		console.warn(
			"[music-catalog] Publication failed",
			error instanceof Error ? error.message : "Database operation failed",
		);
		return reply(503, { status: "temporarily_unavailable" });
	}
});
