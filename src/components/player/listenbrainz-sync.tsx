import { useEffect } from "react";
import { usePlayer } from "@/contexts/player-context";
import { lookupSongArtistMusicBrainzIds } from "@/lib/music/song-enrichment";
import { listeningSession } from "@/lib/player/listening";
import { findRecording, submitListen } from "@/lib/services/listenbrainz";
import { useSettings } from "@/lib/stores/settings";
import {
	creditedVideoArtist,
	formatArtistName,
	joinArtists,
	scrobbleTitle,
	soundtrackTrackTitle,
} from "@/lib/utils/title";

export function ListenBrainzSync() {
	const {
		currentSong,
		currentTrackMeta,
		activeMedia,
		duration,
		playingVideoId,
	} = usePlayer();
	const [settings] = useSettings();
	const token = settings.listenbrainzToken.trim();
	const enabled = settings.listenbrainz && token.length > 0;

	useEffect(() => {
		if (!enabled || !currentSong) return;
		const videoId = playingVideoId ?? currentSong.id;
		const originalTitle = currentTrackMeta?.originalTitle ?? currentSong.title;
		const saved = currentSong.titleMetadata;
		const title = currentSong.catalogEditedAt
			? { main: currentSong.title, feats: [], trackName: currentSong.title }
			: saved && currentSong.id === videoId
				? {
						main: saved.titles.original,
						feats: saved.featuredArtists,
						trackName:
							saved.titles.original +
							(saved.featuredArtists.length
								? ` (feat. ${joinArtists(saved.featuredArtists)})`
								: ""),
					}
				: scrobbleTitle(originalTitle, currentSong.artist);
		const artist = soundtrackTrackTitle(originalTitle)
			? currentSong.artist
			: (currentTrackMeta?.originalArtist ?? currentSong.artist);
		const artistName =
			currentSong.catalogEditedAt || (saved && currentSong.id === videoId)
				? formatArtistName(currentSong.artists?.[0]?.name ?? currentSong.artist)
				: (creditedVideoArtist({ ...currentSong, title: originalTitle })
						?.name ?? formatArtistName(artist));
		return listeningSession.subscribe((event, songId, startedAt) => {
			if (songId !== currentSong.id) return;
			const mediaDuration = activeMedia?.duration;
			const recordingDuration =
				mediaDuration && Number.isFinite(mediaDuration)
					? mediaDuration
					: duration;
			void findRecording(
				title.main,
				artistName,
				recordingDuration,
				title.feats,
				videoId,
			)
				// The MBID improves matching and cover art. A lookup failure still counts as a listen.
				.catch(() => null)
				.then(async (mbids) =>
					submitListen({
						token,
						trackName: title.trackName,
						artistName,
						album: currentTrackMeta?.album?.name,
						videoId,
						durationSeconds: recordingDuration,
						mbids,
						artistMbids: mbids?.artists?.length
							? undefined
							: await lookupSongArtistMusicBrainzIds(
									currentSong,
									videoId,
								).catch(() => []),
						listenedAt: event === "scrobbled" ? startedAt : undefined,
					}),
				)
				.catch((error) =>
					console.warn("[listenbrainz] Submission failed:", error),
				);
		});
	}, [
		enabled,
		currentSong,
		currentTrackMeta,
		activeMedia,
		duration,
		playingVideoId,
		token,
	]);

	return null;
}
