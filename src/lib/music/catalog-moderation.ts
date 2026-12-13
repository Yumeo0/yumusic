import { FunctionsHttpError } from "@supabase/supabase-js";
import { useEffect, useState } from "react";
import { supabase, watchSyncAccount } from "../sync/client";
import {
	matchesYouTubeAccount,
	syncSessionToken,
} from "../sync/youtube-account";
import {
	getCatalogYouTubeChannel,
	getCatalogYouTubeVideo,
} from "../youtube/catalog-source";
import type { CatalogCredit } from "./catalog";
import type {
	CatalogArtistNameEntry,
	CatalogArtistNameType,
	CatalogMusicBrainzAlias,
	CatalogTitleEntry,
	CatalogTitleType,
} from "./catalog-aliases";
import { mbid } from "./musicbrainz";
import type { SongArtistRole } from "./song-artist-role";
import type {
	SongClassification,
	SongTitleMetadata,
} from "./song-title-metadata";

export type CorrectionCredit = {
	name: string;
	role?: SongArtistRole;
	channelId?: string;
	artistMbid?: string;
};
export type SongCorrectionData = {
	title: string;
	credits: CorrectionCredit[];
	recordingMbid?: string | null;
	classification?: SongClassification | null;
	alternativeTitles?: string[];
	titleLanguage?: string | null;
	titleType?: CatalogTitleType | null;
	alternativeTitleEntries?: CatalogTitleEntry[];
};
export type SongCorrection = SongCorrectionData & { reason: string };
export type SongCatalogSnapshot = SongCorrectionData & {
	editedAt?: string | null;
	titleMetadata?: SongTitleMetadata | null;
};
export type CatalogSongEntry = {
	videoId: string;
	song: SongCatalogSnapshot;
	recordingStatus?: string;
	recordingSource?: string;
	candidates: string[];
};
export type ArtistCorrectionData = {
	name: string;
	nameLanguage?: string | null;
	nameType?: CatalogArtistNameType | null;
	alternativeNames?: string[];
	alternativeNameEntries?: CatalogArtistNameEntry[];
	musicbrainzId?: string | null;
	channelId?: string | null;
};
export type ArtistCorrection = ArtistCorrectionData & { reason: string };
export type ArtistCatalogSnapshot = ArtistCorrectionData & {
	artistId?: string | null;
	editedAt?: string | null;
};
type ArtistEntryMetadata = Pick<
	ArtistCatalogSnapshot,
	"nameLanguage" | "nameType" | "alternativeNameEntries" | "editedAt"
>;
export type CatalogArtistEntry = ArtistEntryMetadata & {
	id: string;
	artistId: string | null;
	name: string;
	musicbrainzId: string | null;
	alternativeNames: string[];
	musicbrainzAliases?: CatalogMusicBrainzAlias[] | null;
	channels: (ArtistEntryMetadata & {
		channelId: string;
		name: string;
		alternativeNames: string[];
	})[];
};
export type CatalogCorrectionEntry = {
	id: string;
	state: "pending" | "published" | "rejected";
	createdAt: string;
	submittedBy: string | null;
} & (
	| {
			kind?: "song";
			videoId: string;
			before: Partial<SongCatalogSnapshot>;
			proposed: SongCorrection;
	  }
	| {
			kind: "artist";
			artistId: string | null;
			channelId: string | null;
			before: Partial<ArtistCatalogSnapshot>;
			proposed: ArtistCorrection;
	  }
);
export type CatalogTimingEntry = {
	videoId: string;
	title: string;
	analyzer: string;
	startMs: number;
	endMs: number;
	durationMs: number;
	label: string;
	state: "pending" | "published";
};
export type CatalogUserEntry = {
	id: string;
	email: string;
	trusted: boolean;
	corrections: number;
};
export type CatalogSections = {
	songs: CatalogSongEntry;
	artists: CatalogArtistEntry;
	corrections: CatalogCorrectionEntry;
	timings: CatalogTimingEntry;
	users: CatalogUserEntry;
};
export type CatalogSection = keyof CatalogSections;
export type CatalogAction =
	| "approve"
	| "approve-artist"
	| "reject-artist"
	| "reject"
	| "trust"
	| "untrust"
	| "save-artist"
	| "save-artist-aliases"
	| "clear-artist"
	| "clear-song"
	| "approve-timing"
	| "reject-timing"
	| "clear-timing";

const errors: Record<string, string> = {
	sign_in_required: "Enable account sync in Settings to use the catalog.",
	admin_required: "This Google account does not have catalog admin access.",
	conflict: "A newer correction was published. Reopen the entry to review it.",
	already_reviewed: "This correction has already been reviewed.",
	not_public: "This video or channel is no longer public on YouTube.",
	visibility_unavailable:
		"The catalog cannot verify YouTube visibility right now.",
	invalid_fields: "Check the text fields and try again.",
	invalid_credits: "Enter at least one artist credit.",
	invalid_credit_role: "Choose a valid artist credit role.",
	invalid_classification: "Check the version labels and credits and try again.",
	invalid_aliases:
		"Enter up to 32 alternatives with at most 512 characters each.",
	request_too_large:
		"The correction is too long. Shorten the details and try again.",
	invalid_id: "Check the YouTube ID and try again.",
	invalid_musicbrainz_id: "Check the MusicBrainz ID and try again.",
	missing: "This catalog entry no longer exists.",
	rate_limited: "The catalog has reached its request limit. Try again later.",
};

async function catalogRequest<T>(
	body: object,
	signal?: AbortSignal,
	owner?: string,
): Promise<T> {
	const {
		data: { session },
		error: sessionError,
	} = await supabase.auth.getSession();
	if (sessionError || !session) throw new Error(errors.sign_in_required);
	let token: string;
	try {
		token = syncSessionToken(owner ?? session.user.id, session);
	} catch {
		throw new Error(errors.sign_in_required);
	}
	const { data, error } = await supabase.functions.invoke<T>(
		"catalog-moderation",
		{
			body,
			headers: { Authorization: `Bearer ${token}` },
			signal,
			timeout: 15_000,
		},
	);
	if (error instanceof FunctionsHttpError) {
		const details = (await error.context.json().catch(() => undefined)) as
			| { error?: string }
			| undefined;
		if (details?.error && Object.hasOwn(errors, details.error))
			throw new Error(errors[details.error]);
	}
	if (error || !data)
		throw new Error("The catalog is unavailable. Try again shortly.");
	return data;
}

const adminAccess = new Map<string, boolean>();
const adminAccessPending = new Map<string, Promise<boolean>>();

function checkCatalogAdminAccess(userId: string): Promise<boolean> {
	const cached = adminAccess.get(userId);
	if (cached !== undefined) return Promise.resolve(cached);
	const inFlight = adminAccessPending.get(userId);
	if (inFlight) return inFlight;
	const request = catalogRequest<{ admin: boolean }>(
		{ operation: "access" },
		undefined,
		userId,
	)
		.then(({ admin }) => {
			adminAccess.set(userId, admin);
			return admin;
		})
		.catch(() => false)
		.finally(() => {
			adminAccessPending.delete(userId);
		});
	adminAccessPending.set(userId, request);
	return request;
}

export function useCatalogAdmin(enabled: boolean) {
	const [owner, setOwner] = useState<string | null>();
	useEffect(() => {
		if (!enabled) {
			setOwner(undefined);
			return;
		}
		let sequence = 0;
		const unsubscribe = watchSyncAccount((session) => {
			const current = ++sequence;
			if (!session || !matchesYouTubeAccount(session.user)) {
				adminAccess.clear();
				setOwner(null);
				return;
			}
			const cached = adminAccess.get(session.user.id);
			if (cached !== undefined) {
				setOwner(cached ? session.user.id : null);
				return;
			}
			setOwner((previous) =>
				previous === session.user.id ? previous : undefined,
			);
			void checkCatalogAdminAccess(session.user.id).then((admin) => {
				if (current === sequence) setOwner(admin ? session.user.id : null);
			});
		});
		return () => {
			sequence++;
			unsubscribe();
		};
	}, [enabled]);
	return enabled ? owner : null;
}

export async function submitSongCorrection(
	videoId: string,
	editedAt: string | null,
	proposed: SongCorrection,
	signal?: AbortSignal,
) {
	const sourceTitle = (await getCatalogYouTubeVideo(videoId))?.snippet?.title;
	if (!sourceTitle) throw new Error(errors.not_public);
	return catalogRequest<{ status: "pending" | "published" | "unchanged" }>(
		{
			operation: "submit",
			videoId,
			editedAt,
			proposed,
			sourceTitle: sourceTitle.slice(0, 512),
		},
		signal,
	);
}

export function submitArtistCorrection(
	{
		artistId,
		channelId,
		editedAt,
		proposed,
	}: {
		artistId?: string | null;
		channelId?: string | null;
		editedAt: string | null;
		proposed: ArtistCorrection;
	},
	signal?: AbortSignal,
) {
	return catalogRequest<{ status: "pending" | "published" | "unchanged" }>(
		{ operation: "submit-artist", artistId, channelId, editedAt, proposed },
		signal,
	);
}

export function listCatalogAdmin<S extends CatalogSection>(
	owner: string,
	section: S,
	query: string,
	offset: number,
	signal: AbortSignal,
) {
	return catalogRequest<{ rows: CatalogSections[S][]; more: boolean }>(
		{
			operation: "list",
			section: section === "artists" ? "grouped-artists" : section,
			query,
			offset,
		},
		signal,
		owner,
	);
}

export async function updateCatalogAdmin(
	owner: string,
	action: CatalogAction,
	data: object,
) {
	if (action === "save-artist") {
		const channelId = "channelId" in data ? data.channelId : undefined;
		if (typeof channelId !== "string") throw new Error(errors.invalid_id);
		if (!(await getCatalogYouTubeChannel(channelId)))
			throw new Error(errors.not_public);
	}
	if (action === "approve" || action === "approve-timing") {
		const videoId = "videoId" in data ? data.videoId : undefined;
		if (typeof videoId !== "string") throw new Error(errors.invalid_id);
		if (!(await getCatalogYouTubeVideo(videoId)))
			throw new Error(errors.not_public);
	}
	return catalogRequest<{ status: string }>(
		{ operation: "update", action, data },
		undefined,
		owner,
	);
}

export function catalogMusicBrainzInput(
	value: string,
	entity: "artist" | "recording",
) {
	const trimmed = value.trim();
	if (!trimmed) return null;
	const match = trimmed.match(
		new RegExp(
			`^https?://(?:www\\.)?musicbrainz\\.org/${entity}/([^/?#]+)(?:[/?#].*)?$`,
			"i",
		),
	);
	return match?.[1] ?? trimmed;
}

export function inheritedCorrectionCreditChannel(
	credit: CorrectionCredit,
	knownCredits: CatalogCredit[],
) {
	if (credit.channelId?.trim()) return;
	const artistMbid = mbid(
		catalogMusicBrainzInput(credit.artistMbid ?? "", "artist"),
	);
	if (!artistMbid) return;
	const artistCredits = knownCredits.filter(
		({ musicbrainzId }) => musicbrainzId === artistMbid,
	);
	const namedCredits = artistCredits.filter(
		({ name }) => name === credit.name.trim(),
	);
	const channels = new Set(
		(namedCredits.length ? namedCredits : artistCredits).map(
			({ channelFromArtist, youtubeId }) =>
				channelFromArtist ? youtubeId : undefined,
		),
	);
	if (channels.size === 1) return channels.values().next().value;
}
