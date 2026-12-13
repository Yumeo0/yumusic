import { createClient } from "npm:@supabase/supabase-js@2.119.2";
import {
	catalogAliases,
	catalogEntryValues,
	MAX_CATALOG_ALIAS_LENGTH,
	MAX_CATALOG_ALIASES,
	normalizeCatalogLanguage,
	normalizeCatalogNameEntries,
	readCatalogArtistNameType,
	readCatalogNameEntries,
	readCatalogTitleType,
} from "../../../src/lib/music/catalog-aliases.ts";
import { CATALOG_METADATA_VERSION } from "../../../src/lib/music/catalog-policy.ts";
import {
	channelIdPattern,
	videoIdPattern,
} from "../../../src/lib/music/catalog-submission.ts";
import { mbid } from "../../../src/lib/music/musicbrainz.ts";
import { readSongArtistRole } from "../../../src/lib/music/song-artist-role.ts";
import { readSongClassification } from "../../../src/lib/music/song-title-metadata.ts";
import type { Database, Json } from "../../../src/lib/sync/database.types.ts";
import { isCatalogAdmin } from "../_shared/catalog-admin.ts";

// biome-ignore lint/correctness/noUndeclaredVariables: Supabase Edge runtime global.
const env = Deno.env;
const url = env.get("SUPABASE_URL");
const key = env.get("SUPABASE_SERVICE_ROLE_KEY");
if (!url || !key) throw new Error("Missing Supabase runtime configuration");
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
	"approve-artist",
	"reject-artist",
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

function nullableField(
	value: unknown,
	read: (raw: unknown) => string | undefined,
) {
	if (value === undefined || value === null) return value;
	const field = read(value);
	if (!field) throw new RequestError(400, "invalid_fields");
	return field;
}

function editedAt(value: unknown) {
	if (value == null) return null;
	if (
		typeof value !== "string" ||
		value.length > 40 ||
		!Number.isFinite(Date.parse(value))
	)
		throw new RequestError(400, "invalid_request");
	return value;
}

function reason(value: unknown) {
	return value === undefined || (typeof value === "string" && !value.trim())
		? ""
		: requiredText(value, 1000);
}

function artistFields(input: Record<string, unknown>, name?: string) {
	const entries = readCatalogNameEntries(
		input.alternativeNameEntries,
		"artist",
	);
	if (input.alternativeNameEntries !== undefined && !entries)
		throw new RequestError(400, "invalid_aliases");
	const alternativeNames =
		input.alternativeNames === undefined
			? undefined
			: requiredAliases(input.alternativeNames, name);
	return {
		nameLanguage: nullableField(input.nameLanguage, normalizeCatalogLanguage),
		nameType: nullableField(input.nameType, readCatalogArtistNameType),
		alternativeNameEntries:
			entries && normalizeCatalogNameEntries(entries, name),
		alternativeNames: entries
			? catalogEntryValues(
					entries.filter((entry) => entry.type !== "legal"),
					name,
				)
			: alternativeNames,
		...(input.musicbrainzId !== undefined && {
			musicbrainzId: optionalMbid(input.musicbrainzId),
		}),
	};
}

function proposedArtistCorrection(raw: unknown) {
	const input = record(raw);
	const name = requiredText(input.name, 512);
	return {
		name,
		...artistFields(input, name),
		channelId:
			input.channelId == null
				? input.channelId
				: identifier(input.channelId, channelIdPattern),
		reason: reason(input.reason),
	};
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
	const entries = readCatalogNameEntries(
		input.alternativeTitleEntries,
		"title",
	);
	if (input.alternativeTitleEntries !== undefined && !entries)
		throw new RequestError(400, "invalid_aliases");
	const alternativeTitles =
		input.alternativeTitles === undefined
			? undefined
			: requiredAliases(input.alternativeTitles, title);
	return {
		title,
		titleLanguage: nullableField(input.titleLanguage, normalizeCatalogLanguage),
		titleType: nullableField(input.titleType, readCatalogTitleType),
		alternativeTitleEntries:
			entries && normalizeCatalogNameEntries(entries, title),
		alternativeTitles: entries
			? catalogEntryValues(entries, title)
			: alternativeTitles,
		reason: reason(input.reason),
		...(input.recordingMbid !== undefined && {
			recordingMbid: optionalMbid(input.recordingMbid),
		}),
		metadataVersion: CATALOG_METADATA_VERSION,
		credits,
		...(input.classification !== undefined && {
			classification: proposedClassification(input.classification),
		}),
	};
}

async function correctionSourceTitle(videoId: string, value: unknown) {
	if (value !== undefined) return requiredText(value, 512);
	const { data, error } = await admin
		.from("music_catalog_songs")
		.select("verified_at")
		.eq("youtube_id", videoId)
		.maybeSingle();
	if (error) throw error;
	if (!data?.verified_at) throw new RequestError(422, "visibility_unavailable");
	return null;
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
		case "approve-artist":
		case "reject-artist":
		case "reject": {
			data = { id: requiredUuid(body.id) };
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
				...artistFields(body, name),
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
				...artistFields(body, name),
			};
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
		if (input.operation === "submit-artist") {
			const artistId =
				input.artistId == null ? null : requiredUuid(input.artistId);
			const channelId =
				input.channelId == null
					? null
					: identifier(input.channelId, channelIdPattern);
			if (!artistId && !channelId) throw new RequestError(400, "invalid_id");
			const proposed = proposedArtistCorrection(input.proposed);
			const result = await admin.rpc("catalog_submit_artist_correction", {
				p_actor: user.id,
				p_artist: artistId,
				p_channel: channelId,
				p_base: editedAt(input.editedAt),
				p_proposed: proposed,
				p_admin: isAdmin,
			});
			if (result.error) throw result.error;
			return statusResult(record(result.data).status);
		}
		if (input.operation === "submit") {
			const video = identifier(input.videoId, videoIdPattern);
			const proposed = proposedCorrection(input.proposed);
			const base = editedAt(input.editedAt);
			const title = await correctionSourceTitle(video, input.sourceTitle);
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
