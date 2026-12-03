import { useEffect, useRef, useState } from "react";
import { usePlayerVolume } from "@/contexts/player-context";
import { NativeAudioElement } from "@/lib/player/native-audio";
import { IS_ANDROID } from "@/lib/utils/tauri";
import {
	type WrappedAudioSelection,
	type WrappedAudioState,
	WrappedPreviewPlayer,
} from "@/lib/wrapped/preview-player";

export function useWrappedSound({
	cue,
	next,
	position,
	playing,
	background,
	replay,
}: WrappedAudioSelection) {
	const { volume } = usePlayerVolume();
	const first = useRef<HTMLVideoElement>(null);
	const second = useRef<HTMLVideoElement>(null);
	const player = useRef<WrappedPreviewPlayer | null>(null);
	const [audio, setAudio] = useState<WrappedAudioState>({ status: null });

	useEffect(() => {
		const media = IS_ANDROID
			? [new NativeAudioElement(2), new NativeAudioElement(3)]
			: [first.current, second.current].filter((element) => element !== null);
		const preview = new WrappedPreviewPlayer(media, 0, (state) => {
			setAudio((old) =>
				old.status === state.status &&
				old.song === state.song &&
				old.cueKey === state.cueKey &&
				old.trackId === state.trackId
					? old
					: state,
			);
		});
		player.current = preview;
		return () => {
			player.current = null;
			preview.dispose();
		};
	}, []);
	useEffect(() => {
		player.current?.setVolume(volume);
	}, [volume]);
	useEffect(() => {
		player.current?.select({
			cue,
			next,
			position,
			playing,
			background,
			replay,
		});
	}, [cue, next, position, playing, background, replay]);

	return { ...audio, first, second, play: () => player.current?.play() };
}
