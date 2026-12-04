import { isTauri } from "@tauri-apps/api/core";
import { YTNodes } from "youtubei.js/web";
import { contributeCatalogArtist } from "../music/catalog";
import { musicBrainzEnglishArtistName } from "../services/listenbrainz";
import { listenBrainzRequest } from "../services/listenbrainz-api";
import { formatArtistName, translatedArtistName } from "../utils/title";
import { biggestThumb, hiResThumb, type ThumbCandidate } from "../utils/utils";
import {
	channelSearchEntries,
	getArtistChannelProfile,
	musicArtistProfile,
} from "../youtube/channel-data";
import { getYoutubeClient } from "../youtube/client-session";
import { findYouTubeLink } from "../youtube/entity-links";
import { wrappedTrackCover } from "./artwork";
import { lookupWrappedArtistChannels } from "./catalog";
import { knownWrappedArtistProfile, wrappedArtistNames } from "./display";
import { mbid } from "./history";
import type { RankedEntity, Track, WrappedRecap } from "./recap";
import { wrappedSongCandidates } from "./soundtrack";

type ArtistChannel = Extract<
	ReturnType<typeof findYouTubeLink>,
	{ kind: "channel" }
>;
type ArtistPortrait = { cover: string; name?: string };
export type WrappedArtistProfile = { cover?: string; name?: string };

export async function loadWrappedArtistChannels(
	artistIds: string[],
	signal: AbortSignal,
) {
	const ids = new Set(artistIds.map(mbid).filter((id) => id !== undefined));
	const channels = new Map<string, ArtistChannel>();
	if (!ids.size) return channels;
	if (isTauri()) {
		const cached = await lookupWrappedArtistChannels([...ids], signal).catch(
			() => [],
		);
		signal.throwIfAborted();
		for (const { musicbrainzId, youtubeId } of cached) {
			if (!ids.has(musicbrainzId)) continue;
			const link = findYouTubeLink(
				`https://www.youtube.com/channel/${youtubeId}`,
			);
			if (link?.kind !== "channel") continue;
			channels.set(musicbrainzId, link);
			ids.delete(musicbrainzId);
		}
		if (!ids.size) return channels;
	}
	// The artist metadata response includes MusicBrainz's YouTube URL relationships.
	const query = new URLSearchParams({
		inc: "artist",
		artist_mbids: [...ids].join(","),
	});
	const artists = await listenBrainzRequest(
		`/metadata/artist/?${query}`,
		"",
		signal,
		undefined,
		false,
	)
		.then(
			(response) =>
				response.json() as Promise<
					{
						artist_mbid?: string;
						rels?: { youtube?: string };
					}[]
				>,
		)
		.catch((error: unknown) => {
			signal.throwIfAborted();
			if (!channels.size) throw error;
			return [];
		});
	for (const artist of artists) {
		const id = mbid(artist.artist_mbid);
		const url = artist.rels?.youtube;
		if (!id || !ids.has(id) || typeof url !== "string") continue;
		const link = findYouTubeLink(url);
		if (link?.kind !== "channel") continue;
		channels.set(id, link);
		if (link.id) void contributeCatalogArtist(link.id);
	}
	return channels;
}

export async function* wrappedArtistPortraitCandidates(
	name: string,
	signal: AbortSignal,
	linkedChannel?: ArtistChannel,
	alternateName?: string,
): AsyncGenerator<ArtistPortrait> {
	signal.throwIfAborted();
	const key = (label: string) =>
		label
			.normalize("NFKC")
			.replace(/\p{Dash_Punctuation}/gu, "-")
			.trim()
			.toLowerCase();
	const aliases = (label: string) =>
		[formatArtistName(label), translatedArtistName(label)].map((part) =>
			key(part.replace(/\s+-\s+Topic$/iu, "")),
		);
	const expected = new Set(
		[name, alternateName ?? ""].flatMap(aliases).filter(Boolean),
	);
	const matches = new Map<string, ArtistPortrait>();
	const sameName = (label: string) =>
		aliases(label).some((alias) => expected.has(alias));
	const portrait = (url: string | null | undefined) => {
		const thumbnail = hiResThumb(url, 384);
		return thumbnail.startsWith("//") ? `https:${thumbnail}` : thumbnail;
	};
	let linkedAvatar = "";
	if (linkedChannel) {
		const id =
			linkedChannel.id ??
			(await getYoutubeClient()
				.then((client) => client.resolveURL(linkedChannel.url))
				.then((endpoint) => endpoint.payload?.browseId)
				.catch(() => undefined));
		signal.throwIfAborted();
		if (typeof id === "string" && id.startsWith("UC")) {
			const channel = await getArtistChannelProfile(id);
			signal.throwIfAborted();
			linkedAvatar = portrait(channel?.thumbnail);
			if (linkedAvatar) yield { cover: linkedAvatar, name: channel?.name };
			const music = await getYoutubeClient()
				.then((client) => client.music.getArtist(id))
				.then(({ header }) => musicArtistProfile(header))
				.catch(() => undefined);
			signal.throwIfAborted();
			const cover = portrait(music?.thumbnail);
			if (cover && cover !== linkedAvatar) yield { cover, name: music?.name };
		}
	}
	if (!expected.size) return;
	signal.throwIfAborted();
	const remember = (
		payload:
			| {
					browseId?: string;
					browseEndpointContextSupportedConfigs?: {
						browseEndpointContextMusicConfig?: { pageType?: string };
					};
			  }
			| undefined,
		label: string,
		thumbnails: ThumbCandidate[] | undefined,
		artistRow = false,
	) => {
		const id = payload?.browseId;
		const pageType =
			payload?.browseEndpointContextSupportedConfigs
				?.browseEndpointContextMusicConfig?.pageType;
		if (
			!id?.startsWith("UC") ||
			(pageType ? pageType !== "MUSIC_PAGE_TYPE_ARTIST" : !artistRow) ||
			!sameName(label)
		)
			return;
		const thumbnail = portrait(biggestThumb(thumbnails)?.url);
		matches.set(id, {
			cover: thumbnail || matches.get(id)?.cover || "",
			name: label,
		});
	};
	const client = await getYoutubeClient();
	signal.throwIfAborted();
	const result = await client.music
		.search(name, { type: "artist" })
		.catch(() => undefined);
	signal.throwIfAborted();
	for (const section of result?.contents ?? []) {
		if (section.is(YTNodes.MusicCardShelf))
			remember(
				section.on_tap?.payload ?? section.title?.endpoint?.payload,
				section.title?.toString() ?? "",
				section.thumbnail?.contents,
			);
		if (!section.is(YTNodes.MusicShelf)) continue;
		for (const row of section.contents) {
			if (row.item_type !== "artist") continue;
			remember(
				row.endpoint?.payload,
				row.title || row.flex_columns?.at(0)?.title?.toString() || "",
				row.thumbnail?.contents,
				true,
			);
		}
	}
	if (matches.size === 1) {
		const [[id, primary]] = matches;
		if (primary.cover && primary.cover !== linkedAvatar) yield primary;
		signal.throwIfAborted();
		const channel = await getArtistChannelProfile(id);
		signal.throwIfAborted();
		const avatar = portrait(channel?.thumbnail);
		if (avatar && avatar !== primary.cover && avatar !== linkedAvatar) {
			yield { cover: avatar, name: channel?.name ?? primary.name };
			return;
		}
		if (!primary.cover && !avatar) {
			const music = await client.music
				.getArtist(id)
				.then(({ header }) => musicArtistProfile(header))
				.catch(() => undefined);
			signal.throwIfAborted();
			const cover = portrait(music?.thumbnail);
			if (cover && cover !== linkedAvatar)
				yield { cover, name: music?.name ?? primary.name };
		}
	}
	signal.throwIfAborted();
	const results = await client.search(name, { type: "channel" });
	signal.throwIfAborted();
	const channels = channelSearchEntries(results.channels ?? []).filter(
		(channel) =>
			sameName(channel.name) && (!matches.size || matches.has(channel.id)),
	);
	if (channels.length === 1) {
		const avatar = portrait(
			channels[0].thumbnail ||
				(await getArtistChannelProfile(channels[0].id))?.thumbnail,
		);
		signal.throwIfAborted();
		if (avatar && avatar !== linkedAvatar)
			yield { cover: avatar, name: channels[0].name };
	}
}

export async function* wrappedRankedArtistProfiles(
	artist: RankedEntity,
	signal: AbortSignal,
	linked: Promise<Map<string, ArtistChannel>> | undefined,
): AsyncGenerator<WrappedArtistProfile> {
	const { name, alternate } = wrappedArtistNames(artist);
	const id = mbid(artist.id);
	const english =
		alternate ??
		(id && /\p{L}/u.test(name.replace(/\p{Script=Latin}/gu, ""))
			? await musicBrainzEnglishArtistName(
					id,
					AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
				).catch(() => undefined)
			: undefined);
	signal.throwIfAborted();
	if (english) yield { name: english };
	if (artist.cover) yield { cover: artist.cover, name: english };
	const known = knownWrappedArtistProfile(artist.label);
	if (known && known.cover !== artist.cover)
		yield { cover: known.cover, name: known.alternate };
	const channel = id ? (await linked)?.get(id) : undefined;
	yield* wrappedArtistPortraitCandidates(
		english ?? artist.label,
		signal,
		channel,
		artist.label,
	);
	if (english && english !== name)
		yield* wrappedArtistPortraitCandidates(name, signal, undefined, english);
}

export function withWrappedArtistProfile(
	artist: RankedEntity,
	profile: WrappedArtistProfile,
) {
	const alternateName =
		wrappedArtistNames(artist).alternate ??
		wrappedArtistNames({ label: artist.label, alternateName: profile.name })
			.alternate;
	return { ...artist, cover: profile.cover ?? artist.cover, alternateName };
}

export async function fillWrappedArtistProfiles(
	recap: WrappedRecap,
	signal: AbortSignal,
) {
	const missing = recap.artists.slice(0, 5).filter(({ cover }) => !cover);
	if (!missing.length || typeof window === "undefined") return recap;
	const budget = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
	const links = loadWrappedArtistChannels(
		missing.map(({ id }) => id),
		AbortSignal.any([budget, AbortSignal.timeout(3_000)]),
	).catch(() => new Map());
	const results = new Map<string, WrappedArtistProfile>();
	const work = Promise.all(
		missing.map(async (artist) => {
			try {
				for await (const profile of wrappedRankedArtistProfiles(
					artist,
					budget,
					links,
				)) {
					if (budget.aborted) break;
					const previous = results.get(artist.id);
					results.set(artist.id, {
						...profile,
						name: previous?.name ?? profile.name,
					});
					if (profile.cover) break;
				}
			} catch {
				// A ranked artist can remain visible when a profile is unavailable.
			}
		}),
	);
	await Promise.race([
		work,
		new Promise<void>((resolve) => {
			if (budget.aborted) resolve();
			else budget.addEventListener("abort", () => resolve(), { once: true });
		}),
	]);
	signal.throwIfAborted();
	return {
		...recap,
		artists: recap.artists.map((artist) => {
			const profile = results.get(artist.id);
			return profile ? withWrappedArtistProfile(artist, profile) : artist;
		}),
	};
}

export async function findWrappedSongCover(track: Track, signal: AbortSignal) {
	for await (const song of wrappedSongCandidates(track, signal)) {
		if (song.thumbnail) return song.thumbnail;
		const thumbnail = wrappedTrackCover({ ...track, videoId: song.id });
		if (thumbnail) return thumbnail;
	}
}
