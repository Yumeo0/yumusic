import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { usePlayerVolume } from "@/contexts/player-context";
import { NativeAudioElement } from "@/lib/player/native-audio";
import { IS_ANDROID, IS_MOBILE } from "@/lib/utils/tauri";
import type { SavedWrappedCue } from "@/lib/wrapped/highlights";
import type { PreparedWrappedSoundtrack } from "@/lib/wrapped/prepare-soundtrack";
import {
	type WrappedAudioSelection,
	type WrappedAudioState,
	WrappedPreviewPlayer,
} from "@/lib/wrapped/preview-player";

function watchForeground(player: WrappedPreviewPlayer) {
	const host = window as Window & {
		__yumusicWrappedForeground?: boolean;
		__yumusicWrappedShareVisible?: boolean;
	};
	const appWindow = isTauri() && !IS_MOBILE ? getCurrentWindow() : null;
	let pageActive = true;
	let windowVisible = !appWindow;
	let disposed = false;
	let request = 0;
	const listeners: (() => void)[] = [];

	function update() {
		player.setForeground(
			pageActive &&
				(document.visibilityState === "visible" ||
					(IS_ANDROID && host.__yumusicWrappedShareVisible === true)) &&
				host.__yumusicWrappedForeground !== false &&
				windowVisible,
		);
	}

	async function checkWindow() {
		if (!appWindow) return;
		const id = ++request;
		const minimized = await appWindow.isMinimized().catch(() => false);
		if (disposed || id !== request) return;
		windowVisible = !minimized;
		update();
	}

	function visibilityChanged() {
		update();
		void checkWindow();
	}

	function hidePage() {
		pageActive = false;
		update();
	}

	function showPage() {
		pageActive = true;
		visibilityChanged();
	}

	document.addEventListener("visibilitychange", visibilityChanged);
	host.addEventListener("pagehide", hidePage);
	host.addEventListener("pageshow", showPage);
	host.addEventListener("yumusic-wrapped-foreground", update);
	if (appWindow) {
		for (const subscription of [
			appWindow.onFocusChanged(checkWindow),
			appWindow.onResized(checkWindow),
		]) {
			void subscription
				.then((unlisten) => {
					if (disposed) unlisten();
					else listeners.push(unlisten);
				})
				.catch(() => undefined);
		}
	}
	visibilityChanged();
	return () => {
		disposed = true;
		document.removeEventListener("visibilitychange", visibilityChanged);
		host.removeEventListener("pagehide", hidePage);
		host.removeEventListener("pageshow", showPage);
		host.removeEventListener("yumusic-wrapped-foreground", update);
		for (const unlisten of listeners) unlisten();
	};
}

export function useWrappedSound(
	{
		cue,
		next,
		position,
		playing,
		background,
		crossfadeSeconds,
		keepPrevious,
		seek,
	}: WrappedAudioSelection,
	prepared: PreparedWrappedSoundtrack,
	muted: boolean,
	enabled = true,
	clips?: SavedWrappedCue[],
	openingCueKey?: string,
) {
	const { volume } = usePlayerVolume();
	const soundtrackVolume = muted ? 0 : volume;
	const first = useRef<HTMLVideoElement>(null);
	const second = useRef<HTMLVideoElement>(null);
	const player = useRef<WrappedPreviewPlayer | null>(null);
	const [audio, setAudio] = useState<WrappedAudioState>({ status: null });
	const initialize = useEffectEvent((preview: WrappedPreviewPlayer) => {
		preview.setVolume(soundtrackVolume);
		preview.select({
			cue,
			next,
			position,
			playing,
			background,
			crossfadeSeconds,
			keepPrevious,
			seek,
		});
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
			openingCueKey,
		);
		player.current = preview;
		const stopWatching = watchForeground(preview);
		initialize(preview);
		return () => {
			stopWatching();
			player.current = null;
			preview.dispose();
		};
	}, [enabled, prepared, clips, openingCueKey]);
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
			crossfadeSeconds,
			keepPrevious,
			seek,
		});
	}, [
		cue,
		next,
		position,
		playing,
		background,
		crossfadeSeconds,
		keepPrevious,
		seek,
	]);

	return { ...audio, first, second, play: () => player.current?.play() };
}
