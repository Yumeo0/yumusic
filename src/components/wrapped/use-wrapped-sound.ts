import {
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { usePlayerVolume } from "@/contexts/player-context";
import { NativeAudioElement } from "@/lib/player/native-audio";
import { IS_ANDROID } from "@/lib/utils/tauri";
import type { SavedWrappedCue } from "@/lib/wrapped/highlights";
import type { PreparedWrappedSoundtrack } from "@/lib/wrapped/prepare-soundtrack";
import {
	type WrappedAudioSelection,
	type WrappedAudioState,
	WrappedPreviewPlayer,
} from "@/lib/wrapped/preview-player";

export function useWrappedSound(
	{ cue, next, position, playing, background, seek }: WrappedAudioSelection,
	prepared: PreparedWrappedSoundtrack,
	muted: boolean,
	enabled = true,
	clips?: SavedWrappedCue[],
) {
	const { volume } = usePlayerVolume();
	const soundtrackVolume = muted ? 0 : volume;
	const first = useRef<HTMLVideoElement>(null);
	const second = useRef<HTMLVideoElement>(null);
	const player = useRef<WrappedPreviewPlayer | null>(null);
	const [audio, setAudio] = useState<WrappedAudioState>({ status: null });
	const initialize = useEffectEvent((preview: WrappedPreviewPlayer) => {
		preview.setVolume(soundtrackVolume);
		preview.select({ cue, next, position, playing, background, seek });
	});

	useEffect(() => {
		if (!enabled) return;
		const media = IS_ANDROID
			? [new NativeAudioElement(2), new NativeAudioElement(3)]
			: [first.current, second.current].filter((element) => element !== null);
		const preview = new WrappedPreviewPlayer(
			media,
			0,
			(state) => {
				setAudio((old) =>
					old.status === state.status &&
					old.song === state.song &&
					old.cueKey === state.cueKey &&
					old.trackId === state.trackId
						? old
						: state,
				);
			},
			prepared,
			clips,
		);
		player.current = preview;
		initialize(preview);
		return () => {
			player.current = null;
			preview.dispose();
		};
	}, [enabled, prepared, clips]);
	useEffect(() => {
		player.current?.setVolume(soundtrackVolume);
	}, [soundtrackVolume]);
	useLayoutEffect(() => {
		player.current?.select({
			cue,
			next,
			position,
			playing,
			background,
			seek,
		});
	}, [cue, next, position, playing, background, seek]);

	return { ...audio, first, second, play: () => player.current?.play() };
}
