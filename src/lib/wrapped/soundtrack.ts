import { type YTMusic, YTNodes } from "youtubei.js/web";
import type { Song } from "../music/song";
import {
	type SongClassification,
	type SongTitleMetadata,
	songVersions,
} from "../music/song-title-metadata";
import {
	formatArtistName,
	formatTitleParts,
	splitDualTitle,
} from "../utils/title";
import { getYoutubeClient } from "../youtube/client-session";
import { songFromMusicCard, songFromMusicRow } from "../youtube/music-row";
import { loadPlaylistView } from "../youtube/playlist-data";
import { artistListOf, isAlbumId, isVideoId } from "../youtube/youtube.utils";
import type { Track } from "./recap";
import type { WrappedAlbum, WrappedCue } from "./story";

export async function resolveWrappedCue<T extends { song: Song }>(
	cue: WrappedCue,
	known: Map<string, Song | null>,
	signal: AbortSignal,
	prepare: (song: Song) => Promise<T | undefined>,
	saved?: { song: Song; trackId?: string },
): Promise<(T & { trackId?: string }) | undefined> {
	const { album, tracks } = cue;
	const tried = new Set<string>();
	const trySong = (song: Song) => {
		signal.throwIfAborted();
		if (song.id === cue.avoidSongId || tried.has(song.id)) return;
		tried.add(song.id);
		return prepare(song);
	};
	const tryAlbum = async () => {
		if (!album) return;
		try {
			for await (const song of wrappedAlbumCandidates(album, tracks, signal)) {
				const prepared = await trySong(song);
				if (prepared) {
					const matched = tracks.filter(
						(track) => matchWrappedSongs(track, [song]).length,
					);
					return {
						...prepared,
						trackId: matched.length === 1 ? matched[0].id : undefined,
					};
				}
			}
		} catch {
			signal.throwIfAborted();
		}
	};

	if (saved) {
		const prepared = await trySong(saved.song);
		if (prepared) return { ...prepared, trackId: saved.trackId };
	}
	const favorite = tracks[0];
	const catalogFirst =
		album && (!favorite || (!favorite.videoId && !known.get(favorite.id)));
	if (catalogFirst) {
		const prepared = await tryAlbum();
		if (prepared) return prepared;
	}
	for (const track of tracks) {
		const preferred = known.get(track.id);
		if (preferred === null) continue;
		try {
			let matched = false;
			for await (const song of wrappedSongCandidates(
				track,
				signal,
				preferred,
			)) {
				matched = true;
				const prepared = await trySong(song);
				if (!prepared) continue;
				known.set(track.id, prepared.song);
				return { ...prepared, trackId: track.id };
			}
			if (!matched) known.set(track.id, null);
		} catch {
			signal.throwIfAborted();
		}
	}
	if (!catalogFirst) return tryAlbum();
}

const ALBUM_PREVIEW_LIMIT = 3;

const comparable = (value: string) =>
	value
		.normalize("NFKD")
		.toLowerCase()
		.replace(/(\p{Script=Latin})\p{M}+/gu, "$1")
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, "");

function artistKey(value: string) {
	return comparable(formatArtistName(value.replace(/\s+-\s+Topic$/iu, "")));
}

function recordingTitle(
	title: string,
	artist: string,
	saved?: SongTitleMetadata,
	classification?: SongClassification,
) {
	const prefix = title.match(/^(.+?)\s+[-–—]\s+(.+)$/u);
	const name =
		prefix && artistKey(prefix[1]) === artistKey(artist) ? prefix[2] : title;
	const dual = splitDualTitle(name);
	const { main, feats, credits } = saved
		? {
				main: saved.titles.original,
				feats: saved.featuredArtists,
				credits: saved.credits,
			}
		: formatTitleParts(name, "original", true, artist);
	const translation =
		saved?.titles.translation ??
		(dual ? formatTitleParts(dual.translation, "both", true, artist).main : "");
	const variants = classification ?? saved ?? songVersions(title);
	return {
		keys: [title, main, translation].map(comparable).filter(Boolean),
		features: feats.map(artistKey).filter(Boolean).sort().join(","),
		edition: [
			...new Set([
				...variants.tags,
				...variants.versions.map(comparable),
				...variants.remixTypes,
				...(classification?.credits ?? credits).flatMap(({ tag, author }) =>
					author ? [`${tag}:${artistKey(author)}`] : [],
				),
			]),
		]
			.sort()
			.join(","),
	};
}

export function matchWrappedSongs(track: Track, songs: Song[]) {
	const titles = [...new Set([track.label, track.trackName ?? track.label])];
	const recordings = titles.map((title) => recordingTitle(title, track.credit));
	const expectedFeatures = new Set(
		recordings.map(({ features }) => features).filter(Boolean),
	);
	const credit = artistKey(track.credit);
	const credits = track.credit
		.split(/\s*[,，]\s*|\s+[&＆×]\s+|\s+feat\.?\s+/iu)
		.map(artistKey)
		.filter(Boolean);
	const exactTitles = new Set(titles.map(comparable).filter(Boolean));
	const exact = new Map<string, Song>();
	const aliases = new Map<string, Song>();
	for (const song of songs) {
		if (!isVideoId(song.id)) continue;
		const artistMatches = new Set(
			[
				song.artist,
				...(song.artists ?? []).map(({ name }) => name),
				// Search cards sometimes expose one unlinked, comma-separated credit.
				...(!song.artists?.some(({ id }) => id)
					? song.artist.split(/\s*[,，]\s*/)
					: []),
			].map(artistKey),
		);
		if (
			credit &&
			!artistMatches.has(credit) &&
			!credits.every((name) => artistMatches.has(name))
		)
			continue;
		const sourceTitle = song.catalogEditedAt
			? song.title
			: (song.titleMetadata?.sourceTitle ?? song.title);
		const candidate = recordingTitle(
			sourceTitle,
			song.artist || track.credit,
			song.catalogEditedAt ? undefined : song.titleMetadata,
			song.classificationOverride,
		);
		// An older scrobble may omit a feature, but an explicitly different
		// performer is evidence of a different recording.
		if (
			candidate.features &&
			expectedFeatures.size &&
			!expectedFeatures.has(candidate.features)
		)
			continue;
		if (exactTitles.has(comparable(sourceTitle))) {
			exact.set(song.id, song);
		} else if (
			credit &&
			recordings.some(
				({ edition, keys }) =>
					edition === candidate.edition &&
					keys.some((key) => candidate.keys.includes(key)),
			)
		) {
			aliases.set(song.id, song);
		}
	}
	// A title without any artist credit is only usable when unambiguous.
	if (!credit && exact.size !== 1) return [];
	return [
		...exact.values(),
		...[...aliases].filter(([id]) => !exact.has(id)).map(([, song]) => song),
	];
}

function searchSongs(result: YTMusic.Search): Song[] {
	return (result.contents ?? []).flatMap((shelf) => {
		if (shelf.is(YTNodes.MusicShelf))
			return shelf.contents.map((row) => songFromMusicRow(row));
		if (!shelf.is(YTNodes.MusicCardShelf)) return [];
		const card = songFromMusicCard(shelf);
		const rows =
			shelf.contents?.filterType(YTNodes.MusicResponsiveListItem) ?? [];
		return [
			...(card ? [card] : []),
			...rows.map((row) => songFromMusicRow(row)),
		];
	});
}

export async function* wrappedSongCandidates(
	track: Track,
	signal: AbortSignal,
	preferred?: Song,
): AsyncGenerator<Song> {
	const ids = new Set<string>();
	const linked = isVideoId(track.videoId)
		? {
				id: track.videoId,
				title: track.label,
				artist: track.credit,
				thumbnail: track.cover ?? "",
			}
		: undefined;
	for (const song of [preferred, linked]) {
		if (!song || ids.has(song.id)) continue;
		ids.add(song.id);
		yield song;
	}
	const youtube = await getYoutubeClient();
	signal.throwIfAborted();
	const query = `${track.trackName || track.label} ${track.credit}`.trim();
	let matched = 0;
	for (const type of [undefined, "song", "video"] as const) {
		const result = await youtube.music.search(
			query,
			type ? { type } : undefined,
		);
		signal.throwIfAborted();
		for (const song of matchWrappedSongs(track, searchSongs(result))) {
			if (ids.has(song.id)) continue;
			ids.add(song.id);
			yield song;
			if (++matched === 2) return;
		}
	}
}

function matchingReleases(
	result: YTMusic.Search,
	title: string,
	credit: string,
) {
	const releases = new Map<string, boolean>();
	for (const shelf of result.contents ?? []) {
		if (!shelf.is(YTNodes.MusicShelf)) continue;
		for (const row of shelf.contents) {
			const id = row.endpoint?.payload?.browseId ?? row.id;
			if (!isAlbumId(id) || comparable(row.title ?? "") !== title) continue;
			const artists = artistListOf(row).map(({ name }) => artistKey(name));
			const credited =
				!!credit && (artists.includes(credit) || artists.join("") === credit);
			releases.set(id, credited || releases.get(id) === true);
		}
	}
	return [...releases].sort((a, b) => Number(b[1]) - Number(a[1]));
}

export async function* wrappedAlbumCandidates(
	album: WrappedAlbum,
	tracks: Track[],
	signal: AbortSignal,
): AsyncGenerator<Song> {
	const title = comparable(album.label);
	if (!title) return;
	const artist = album.credit || tracks[0]?.credit || "";
	const credit = artistKey(artist);
	const youtube = await getYoutubeClient();
	signal.throwIfAborted();
	const queries = new Set([`${album.label} ${artist}`.trim(), album.label]);
	const seen = new Set<string>();
	const checked = new Set<string>();
	for (const query of queries) {
		const result = await youtube.music.search(query, { type: "album" });
		signal.throwIfAborted();
		const releases = matchingReleases(result, title, credit);
		for (const [id, credited] of releases.slice(0, ALBUM_PREVIEW_LIMIT)) {
			if (checked.has(id)) continue;
			checked.add(id);
			const release = await loadPlaylistView(id, { signal });
			if (!release || comparable(release.title) !== title) continue;
			const songs = release.songs.filter((song) => isVideoId(song.id));
			const favorites = tracks.flatMap((track) =>
				matchWrappedSongs(track, songs),
			);
			if (!tracks.length && album.favorite) {
				const name = comparable(album.favorite);
				const named = songs.filter(({ title }) => comparable(title) === name);
				if (named.length === 1) favorites.push(named[0]);
			}
			// A compilation can confirm its identity through the saved favorite.
			if (!credited && !favorites.length) continue;
			for (const song of [...favorites, ...songs]) {
				if (seen.has(song.id)) continue;
				seen.add(song.id);
				yield song;
				if (seen.size >= ALBUM_PREVIEW_LIMIT) return;
			}
		}
		if (seen.size) return;
	}
}
