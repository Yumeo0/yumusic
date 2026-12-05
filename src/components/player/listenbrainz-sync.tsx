import { useEffect } from "react";
import { usePlayer } from "@/contexts/player-context";
import { listeningSession } from "@/lib/player/listening";
import {
	resolveListenMetadata,
	submitListen,
} from "@/lib/services/listenbrainz";
import { useSettings } from "@/lib/stores/settings";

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
		return listeningSession.subscribe((event, songId, startedAt) => {
			if (songId !== currentSong.id) return;
			const mediaDuration = activeMedia?.duration;
			const recordingDuration =
				mediaDuration && Number.isFinite(mediaDuration)
					? mediaDuration
					: duration;
			void resolveListenMetadata(currentSong, videoId)
				.then((metadata) =>
					submitListen({
						...metadata,
						token,
						album: currentTrackMeta?.album?.name,
						videoId,
						durationSeconds: recordingDuration,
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
