import { createClient } from "npm:@supabase/supabase-js@2.119.2";
import {
	catalogAliases,
	MAX_CATALOG_ALIAS_LENGTH,
	MAX_CATALOG_ALIASES,
} from "../../../src/lib/music/catalog-aliases.ts";
import { CATALOG_METADATA_VERSION } from "../../../src/lib/music/catalog-policy.ts";
import { mbid } from "../../../src/lib/music/musicbrainz.ts";
import { readSongArtistRole } from "../../../src/lib/music/song-artist-role.ts";
import { readSongClassification } from "../../../src/lib/music/song-title-metadata.ts";
import type { Database, Json } from "../../../src/lib/sync/database.types.ts";
import { isCatalogAdmin } from "../_shared/catalog-admin.ts";
import {
	channelIdPattern,
	fetchPublicSource,
	videoIdPattern,
} from "../music-catalog/providers.ts";

// biome-ignore lint/correctness/noUndeclaredVariables: Supabase Edge runtime global.
const env = Deno.env;
const url = env.get("SUPABASE_URL");
const key = env.get("SUPABASE_SERVICE_ROLE_KEY");
if (!url || !key) throw new Error("Missing Supabase runtime configuration");
const youtubeKey = env.get("YOUTUBE_DATA_API_KEY");
const admin = createClient<Database>(url, key, {
	auth: { persistSession: false, autoRefreshToken: false },
});
const cors = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Headers":
		"authorization, apikey, content-type, x-client-info, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
	"Access-Control-Allow-Methods": "POST, OPTIONS",
	"Cache-Control": "no-store",
};
const reply = (status: number, body: unknown) =>
	Response.json(body, { status, headers: cors });

class RequestError extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
	) {
		super(code);
	}
}

const sections = new Set([
	"songs",
	"artists",
	"grouped-artists",
	"corrections",
	"timings",
	"users",
]);
const actions = new Set([
	"approve",
	"reject",
	"trust",
	"untrust",
	"save-artist",
	"save-artist-aliases",
	"clear-artist",
	"clear-song",
	"approve-timing",
	"reject-timing",
	"clear-timing",
]);
const recent = 24 * 60 * 60_000;

function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new RequestError(400, "invalid_request");
	return value as Record<string, unknown>;
}

function requiredText(value: unknown, limit: number) {
	if (
		typeof value !== "string" ||
		!value.trim() ||
		Array.from(value.trim()).length > limit
	)
		throw new RequestError(400, "invalid_fields");
	return value.trim();
}

function identifier(value: unknown, pattern: RegExp) {
	if (typeof value !== "string" || !pattern.test(value))
		throw new RequestError(400, "invalid_id");
	return value;
}

function optionalMbid(value: unknown) {
	if (value === null || value === "" || value === undefined) return null;
	const id = mbid(value);
	if (!id) throw new RequestError(400, "invalid_musicbrainz_id");
	return id;
}

function requiredUuid(value: unknown) {
	const id = optionalMbid(value);
	if (!id) throw new RequestError(400, "invalid_id");
	return id;
}

function requiredAliases(value: unknown, canonical = "") {
	if (
		!Array.isArray(value) ||
		value.length > MAX_CATALOG_ALIASES ||
		value.some(
			(name) =>
				typeof name !== "string" ||
				Array.from(name.trim()).length > MAX_CATALOG_ALIAS_LENGTH,
		)
	)
		throw new RequestError(400, "invalid_aliases");
	return catalogAliases(value, canonical);
}

function proposedClassification(value: unknown) {
	const classification = readSongClassification(value);
	if (
		!classification ||
		classification.tags.length > 3 ||
		classification.remixTypes.length > 21 ||
		classification.credits.length > 32 ||
		classification.mixNames.length > 12 ||
		classification.versions.length > 32 ||
		new TextEncoder().encode(JSON.stringify(classification)).length > 24_576
	)
		throw new RequestError(400, "invalid_classification");
	return {
		tags: [...new Set(classification.tags)],
		remixTypes: [...new Set(classification.remixTypes)],
		mixNames: [
			...new Set(
				classification.mixNames.map((name) => requiredText(name, 512)),
			),
		],
		versions: [
			...new Set(
				classification.versions.map((version) => requiredText(version, 160)),
			),
		],
		credits: classification.credits.map(({ tag, author }) => ({
			tag,
			...(author !== undefined && { author: requiredText(author, 512) }),
		})),
	};
}

function proposedCorrection(raw: unknown) {
	const input = record(raw);
	const title = requiredText(input.title, 512);
	if (
		!Array.isArray(input.credits) ||
		input.credits.length < 1 ||
		input.credits.length > 32
	)
		throw new RequestError(400, "invalid_credits");
	const credits = input.credits.map((rawCredit: unknown) => {
		const credit = record(rawCredit);
		const name = requiredText(credit.name, 512);
		const channelId = credit.channelId
			? identifier(credit.channelId, channelIdPattern)
			: undefined;
		const artistMbid = optionalMbid(credit.artistMbid) ?? undefined;
		const role = readSongArtistRole(credit.role);
		if (credit.role !== undefined && !role)
			throw new RequestError(400, "invalid_credit_role");
		return { name, channelId, artistMbid, role };
	});
	return {
		title,
		...(input.alternativeTitles !== undefined && {
			alternativeTitles: requiredAliases(input.alternativeTitles, title),
		}),
		reason:
			typeof input.reason === "string" && input.reason.trim()
				? requiredText(input.reason, 1000)
				: "",
		recordingMbid: optionalMbid(input.recordingMbid),
		metadataVersion: CATALOG_METADATA_VERSION,
		credits,
		...(input.classification !== undefined && {
			classification: proposedClassification(input.classification),
		}),
	};
}

async function checkVisibility(
	kind: "videos" | "channels",
	id: string,
	userId: string,
) {
	const table =
		kind === "videos" ? "music_catalog_songs" : "music_catalog_artist_channels";
	const { data, error } = await admin
		.from(table)
		.select("verified_at")
		.eq("youtube_id", id)
		.maybeSingle();
	if (error) throw error;
	if (data?.verified_at && Date.now() - Date.parse(data.verified_at) < recent)
		return null;
	if (!youtubeKey) throw new RequestError(503, "visibility_unavailable");
	const budget = await admin.rpc("allow_music_catalog_submission", {
		p_user_id: userId,
	});
	if (budget.error) throw budget.error;
	if (!budget.data) throw new RequestError(429, "rate_limited");
	const source = await fetchPublicSource(kind, id, youtubeKey);
	if (!source) throw new RequestError(422, "not_public");
	return source.snippet?.title?.slice(0, 512) ?? null;
}

async function list(section: string, query: string, offset: number) {
	const search = { p_query: query, p_offset: offset };
	const { data, error } =
		section === "grouped-artists"
			? await admin.rpc("catalog_admin_list_artists", search)
			: await admin.rpc("catalog_admin_list", {
					...search,
					p_section: section,
				});
	if (error) throw error;
	return Array.isArray(data) ? data : [];
}

async function update(action: string, input: unknown, actor: string) {
	const body = record(input);
	let data: Json;
	switch (action) {
		case "approve":
		case "reject": {
			const id = requiredUuid(body.id);
			if (action === "approve") {
				const [correction] = await list("corrections", id, 0);
				const match = correction && record(correction);
				if (!match || match.id !== id) throw new RequestError(404, "missing");
				if (match.state === "pending")
					await checkVisibility(
						"videos",
						identifier(match.videoId, videoIdPattern),
						actor,
					);
			}
			data = { id };
			break;
		}
		case "trust":
		case "untrust":
			data = { userId: requiredUuid(body.userId) };
			break;
		case "save-artist-aliases": {
			const name =
				body.name === undefined ? undefined : requiredText(body.name, 512);
			data = {
				id: requiredUuid(body.id),
				...(name && { name }),
				alternativeNames: requiredAliases(body.alternativeNames, name),
			};
			break;
		}
		case "save-artist":
		case "clear-artist": {
			const channelId = identifier(body.channelId, channelIdPattern);
			if (action === "clear-artist") {
				data = { channelId };
				break;
			}
			const name = requiredText(body.name, 512);
			data = {
				channelId,
				name,
				musicbrainzId: optionalMbid(body.musicbrainzId),
				...(body.alternativeNames !== undefined && {
					alternativeNames: requiredAliases(body.alternativeNames, name),
				}),
			};
			await checkVisibility("channels", channelId, actor);
			break;
		}
		case "clear-song":
			data = { videoId: identifier(body.videoId, videoIdPattern) };
			break;
		default: {
			const videoId = identifier(body.videoId, videoIdPattern);
			const analyzer = identifier(body.analyzer, /^[a-z0-9-]{1,48}$/);
			const { startMs, endMs, durationMs, label } = body;
			if (
				typeof startMs !== "number" ||
				typeof endMs !== "number" ||
				typeof durationMs !== "number" ||
				![startMs, endMs, durationMs].every(Number.isInteger) ||
				startMs < 0 ||
				endMs > durationMs ||
				durationMs > 480_000 ||
				typeof label !== "string" ||
				!["chorus", "verse", "bridge", "solo", "inst", "start"].includes(label)
			)
				throw new RequestError(400, "invalid_timing");
			if (action === "approve-timing")
				await checkVisibility("videos", videoId, actor);
			data = { videoId, analyzer, startMs, endMs, durationMs, label };
		}
	}
	const { data: status, error } = await admin.rpc("catalog_admin_update", {
		p_actor: actor,
		p_action: action,
		p_data: data,
	});
	if (error) throw error;
	return statusResult(status);
}

function statusResult(status: unknown) {
	if (status === "rate_limited") throw new RequestError(429, status);
	if (status === "conflict" || status === "already_reviewed")
		throw new RequestError(409, status);
	if (status === "missing") throw new RequestError(404, status);
	return reply(200, { status });
}

// biome-ignore lint/correctness/noUndeclaredVariables: Supabase Edge runtime global.
Deno.serve(async (request: Request) => {
	if (request.method === "OPTIONS")
		return new Response(null, { headers: cors });
	if (request.method !== "POST")
		return reply(405, { error: "method_not_allowed" });
	try {
		const authorization = request.headers.get("Authorization");
		if (!authorization?.startsWith("Bearer "))
			throw new RequestError(401, "sign_in_required");
		const {
			data: { user },
			error,
		} = await admin.auth.getUser(authorization.slice(7));
		if (error || !user || user.is_anonymous)
			throw new RequestError(401, "sign_in_required");
		const text = await request.text();
		if (text.length > 36_000) throw new RequestError(413, "request_too_large");
		let decoded: unknown;
		try {
			decoded = JSON.parse(text);
		} catch {
			throw new RequestError(400, "invalid_request");
		}
		const input = record(decoded);
		const isAdmin = await isCatalogAdmin(user);
		if (input.operation === "access") return reply(200, { admin: isAdmin });
		if (input.operation === "submit") {
			const video = identifier(input.videoId, videoIdPattern);
			const proposed = proposedCorrection(input.proposed);
			const base = input.editedAt ?? null;
			if (
				base !== null &&
				(typeof base !== "string" ||
					base.length > 40 ||
					!Number.isFinite(Date.parse(base)))
			)
				throw new RequestError(400, "invalid_request");
			const title = await checkVisibility("videos", video, user.id);
			const result = await admin.rpc("catalog_submit_correction", {
				p_actor: user.id,
				p_video: video,
				p_base: base,
				p_proposed: proposed,
				p_original_title: title,
				p_admin: isAdmin,
			});
			if (result.error) throw result.error;
			return statusResult(record(result.data).status);
		}
		if (!isAdmin) throw new RequestError(403, "admin_required");
		if (
			input.operation === "list" &&
			typeof input.section === "string" &&
			sections.has(input.section)
		) {
			const offset =
				typeof input.offset === "number" &&
				Number.isSafeInteger(input.offset) &&
				input.offset >= 0
					? Math.min(input.offset, 1_000_000)
					: 0;
			const query =
				typeof input.query === "string" ? input.query.trim().slice(0, 512) : "";
			const rows = await list(input.section, query, offset);
			return reply(200, { rows: rows.slice(0, 30), more: rows.length > 30 });
		}
		if (
			input.operation === "update" &&
			typeof input.action === "string" &&
			actions.has(input.action)
		)
			return await update(input.action, input.data, user.id);
		throw new RequestError(400, "invalid_request");
	} catch (error) {
		if (error instanceof RequestError)
			return reply(error.status, { error: error.code });
		console.warn(
			"[catalog-moderation] request failed",
			error instanceof Error ? error.message : "Database operation failed",
		);
		return reply(503, { error: "temporarily_unavailable" });
	}
});
