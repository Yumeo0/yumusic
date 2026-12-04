import type { Song } from "../music/song";
import { accountDataClient, supabase } from "../sync/client";
import { isVideoId } from "../youtube/youtube.utils";
import {
	isWrappedHighlight,
	WRAPPED_ANALYZER,
	type WrappedHighlight,
} from "./highlights";
import { mbid, type WrappedListen } from "./history";
import type { Track } from "./recap";

const catalogColumns =
	"youtube_id, recording_mbid, title, artist_credit, music_catalog_artists(youtube_id), music_catalog_highlights(analyzer, duration_ms, start_ms, end_ms, label)";

type CatalogMatch = {
	song: Song;
	recording?: string;
	highlight?: WrappedHighlight;
};

export async function lookupWrappedArtistChannels(
	ids: string[],
	signal: AbortSignal,
) {
	const budget = AbortSignal.any([signal, AbortSignal.timeout(2_000)]);
	const { data, error } = await supabase
		.from("music_catalog_artists")
		.select("musicbrainz_id, youtube_id")
		.in("musicbrainz_id", ids)
		.not("youtube_id", "is", null)
		.abortSignal(budget);
	signal.throwIfAborted();
	if (error || !data) return [];
	return data.flatMap(({ musicbrainz_id, youtube_id }) =>
		musicbrainz_id && youtube_id
			? [{ musicbrainzId: musicbrainz_id, youtubeId: youtube_id }]
			: [],
	);
}

export async function lookupWrappedCatalog(
	tracks: Pick<Track, "videoId" | "recording">[],
	signal: AbortSignal,
): Promise<CatalogMatch[]> {
	const ids = [
		...new Set(
			tracks.flatMap(({ videoId }) => (isVideoId(videoId) ? [videoId] : [])),
		),
	];
	const recordings = [
		...new Set(
			tracks.flatMap(({ videoId, recording }) =>
				!isVideoId(videoId) && mbid(recording) ? [recording as string] : [],
			),
		),
	];
	const budget = AbortSignal.any([signal, AbortSignal.timeout(6_000)]);
	const queries = [
		...(ids.length
			? [
					supabase
						.from("music_catalog_songs")
						.select(catalogColumns)
						.in("youtube_id", ids)
						.abortSignal(budget),
				]
			: []),
		...(recordings.length
			? [
					supabase
						.from("music_catalog_songs")
						.select(catalogColumns)
						.in("recording_mbid", recordings)
						.abortSignal(budget),
				]
			: []),
	];
	const results = await Promise.allSettled(queries);
	signal.throwIfAborted();
	const unique = new Map<string, CatalogMatch>();
	for (const result of results) {
		if (result.status !== "fulfilled" || result.value.error) continue;
		for (const row of result.value.data) {
			if (!isVideoId(row.youtube_id)) continue;
			const timing = row.music_catalog_highlights.find(
				({ analyzer }) => analyzer === WRAPPED_ANALYZER,
			);
			const highlight = timing && {
				startMs: timing.start_ms,
				endMs: timing.end_ms,
				durationMs: timing.duration_ms,
				label: timing.label,
			};
			unique.set(row.youtube_id, {
				song: {
					id: row.youtube_id,
					title: row.title,
					artist: row.artist_credit,
					artistId: row.music_catalog_artists?.youtube_id ?? undefined,
					thumbnail: "",
				},
				recording: row.recording_mbid ?? undefined,
				highlight: isWrappedHighlight(highlight) ? highlight : undefined,
			});
		}
	}
	return [...unique.values()];
}

type ArtistIdentity = {
	name: string;
	youtubeId?: string;
	musicbrainzId?: string;
};

function primaryArtist(
	song: Song,
	credits: WrappedListen["artists"] | undefined,
): ArtistIdentity | undefined {
	const name = song.artists?.[0]?.name || song.artist;
	if (!name.trim()) return;
	const youtubeId = [song.artistId, song.artists?.[0]?.id].find(
		(id) => id && /^UC[A-Za-z0-9_-]{22}$/.test(id),
	);
	const normalized = name.normalize("NFC").trim().toLowerCase();
	const matches = credits?.filter(
		({ name: artist }) =>
			artist.normalize("NFC").trim().toLowerCase() === normalized,
	);
	const musicbrainzId =
		matches?.length === 1 ? mbid(matches[0].mbid) : undefined;
	if (youtubeId || musicbrainzId) return { name, youtubeId, musicbrainzId };
}

async function cacheArtist(
	client: ReturnType<typeof accountDataClient>,
	{ name, youtubeId, musicbrainzId }: ArtistIdentity,
	signal: AbortSignal,
) {
	await client
		.from("music_catalog_artists")
		.upsert(
			{
				name: name.slice(0, 512),
				youtube_id: youtubeId,
				musicbrainz_id: musicbrainzId,
			},
			{ ignoreDuplicates: true },
		)
		.abortSignal(signal);
	const columns = "id, youtube_id, musicbrainz_id";
	const byYoutube =
		youtubeId &&
		(await client
			.from("music_catalog_artists")
			.select(columns)
			.eq("youtube_id", youtubeId)
			.abortSignal(signal)
			.maybeSingle());
	const row =
		(byYoutube ? byYoutube.data : null) ??
		(musicbrainzId
			? (
					await client
						.from("music_catalog_artists")
						.select(columns)
						.eq("musicbrainz_id", musicbrainzId)
						.abortSignal(signal)
						.maybeSingle()
				).data
			: null);
	if (!row) return;
	if ((youtubeId && !row.youtube_id) || (musicbrainzId && !row.musicbrainz_id))
		await client
			.from("music_catalog_artists")
			.update({ youtube_id: youtubeId, musicbrainz_id: musicbrainzId })
			.eq("id", row.id)
			.abortSignal(signal);
	return row.id;
}

export async function cacheWrappedCatalogSong(
	owner: string,
	song: Song,
	recording: string | undefined,
	credits: WrappedListen["artists"] | undefined,
	highlight: WrappedHighlight | undefined,
	signal: AbortSignal,
) {
	if (!isVideoId(song.id) || !song.title.trim()) return;
	const budget = AbortSignal.any([signal, AbortSignal.timeout(6_000)]);
	const client = accountDataClient(owner);
	const artist = primaryArtist(song, credits);
	const artistId = artist && (await cacheArtist(client, artist, budget));
	const recordingId = mbid(recording);
	const { error } = await client
		.from("music_catalog_songs")
		.upsert(
			{
				youtube_id: song.id,
				title: song.title.slice(0, 512),
				artist_credit: song.artist.slice(0, 512),
				recording_mbid: recordingId,
				artist_id: artistId,
			},
			{ ignoreDuplicates: true },
		)
		.abortSignal(budget);
	if (error) return;
	await Promise.allSettled([
		...(recordingId || artistId
			? [
					client
						.from("music_catalog_songs")
						.update({ recording_mbid: recordingId, artist_id: artistId })
						.eq("youtube_id", song.id)
						.or(
							[
								recordingId && "recording_mbid.is.null",
								artistId && "artist_id.is.null",
							]
								.filter(Boolean)
								.join(","),
						)
						.abortSignal(budget),
				]
			: []),
		...(highlight
			? [
					client
						.from("music_catalog_highlights")
						.upsert(
							{
								youtube_id: song.id,
								analyzer: WRAPPED_ANALYZER,
								start_ms: highlight.startMs,
								end_ms: highlight.endMs,
								duration_ms: highlight.durationMs,
								label: highlight.label,
							},
							{ ignoreDuplicates: true },
						)
						.abortSignal(budget),
				]
			: []),
	]);
}
