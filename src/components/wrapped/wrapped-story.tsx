import { Dialog } from "@base-ui/react/dialog";
import { Pause, Play, RotateCcw, X } from "lucide-react";
import {
	type PointerEvent,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Titlebar } from "@/components/app/titlebar";
import { DeviceMenu } from "@/components/player/device-picker";
import { Button } from "@/components/ui/button";
import { usePlayerControls } from "@/contexts/player-context";
import { useRoomRole } from "@/lib/listen-together/room";
import {
	createSpring,
	GestureVelocity,
	prefersReducedMotion,
	projectMomentum,
	rubberband,
} from "@/lib/motion/spring";
import { useSettings } from "@/lib/stores/settings";
import { legacyWrappedCues } from "@/lib/wrapped/insights";
import type { WrappedSnapshot } from "@/lib/wrapped/saved";
import {
	nextGenreCue,
	type WrappedChapter,
	type WrappedCue,
	type WrappedGenreStop,
	wrappedChapterDuration,
	wrappedChapters,
	wrappedSoundtrack,
} from "@/lib/wrapped/story";
import { useWrappedSound } from "./use-wrapped-sound";
import { ChapterBackdrop, ChapterStage } from "./wrapped-chapter";

const PREVIEW_WAIT_MS = 5_000;

type StoryPosition = { index: number; fraction: number };

function scrubPosition(
	event: PointerEvent<HTMLElement>,
	count: number,
): StoryPosition {
	const { left, width } = event.currentTarget.getBoundingClientRect();
	const offset =
		Math.max(0, Math.min(1, (event.clientX - left) / Math.max(1, width))) *
		count;
	const index = Math.min(count - 1, Math.floor(offset));
	return { index, fraction: offset - index };
}

function followAlbumPointer(event: PointerEvent<HTMLElement>) {
	if (event.pointerType !== "mouse" || prefersReducedMotion()) return;
	const story = event.currentTarget;
	const { left, top, width, height } = story.getBoundingClientRect();
	const relativePosition = (offset: number, size: number) =>
		Math.max(-0.5, Math.min(0.5, offset / size - 0.5));
	story.style.setProperty(
		"--album-pointer-x",
		String(relativePosition(event.clientX - left, width)),
	);
	story.style.setProperty(
		"--album-pointer-y",
		String(relativePosition(event.clientY - top, height)),
	);
}

function WrappedStory({
	username,
	range,
	chapters,
	soundtrack,
	menuContainer,
	close,
	position,
	setPosition,
	notice,
}: {
	username: string;
	range: WrappedSnapshot["range"];
	chapters: WrappedChapter[];
	soundtrack: (WrappedCue | undefined)[];
	menuContainer: HTMLDivElement | null;
	close: RefObject<HTMLButtonElement | null>;
	position: number;
	setPosition: (position: number) => void;
	notice?: ReactNode;
}) {
	const [running, setRunning] = useState(true);
	const [finished, setFinished] = useState(false);
	const [dragging, setDragging] = useState(false);
	const [scrub, setScrub] = useState<StoryPosition | null>(null);
	const [skippedPreview, setSkippedPreview] = useState(false);
	const [rewound, setRewound] = useState(false);
	const [replay, setReplay] = useState(0);
	const [genreSelection, setGenreSelection] = useState<{
		id: string;
		cue: WrappedCue;
	}>();
	const genreRequest = useRef(0);
	const { isPlaying: mainPlaying, pause: pauseMain } = usePlayerControls();
	const room = useRoomRole();
	const opened = useRef(false);
	const shownPosition = scrub?.index ?? position;
	const chapter = chapters[shownPosition];
	const currentChapter = chapters[position];
	const finale = currentChapter.id === "finale";
	const duration = wrappedChapterDuration(currentChapter);
	const chapterNav = useRef<HTMLElement>(null);
	const elapsed = useRef(0);
	const previewWait = useRef(0);
	const chapterViewport = useRef<HTMLDivElement>(null);
	const stage = useRef<HTMLDivElement>(null);
	const scrubPointer = useRef<number | null>(null);
	const swipe = useRef<{
		id: number;
		x: number;
		y: number;
		horizontal: boolean;
		velocity: GestureVelocity;
	} | null>(null);
	const spring = useRef<ReturnType<typeof createSpring> | null>(null);
	const canPlay = chapters.length > 1;
	const hasAlbumStack = chapters.some(
		({ id, ranking }) => id === "albums" && ranking,
	);
	const hasMusic = soundtrack.some(Boolean) || !!genreSelection;
	const enabled = canPlay && (!room || !mainPlaying);
	const cue = genreSelection?.cue ?? soundtrack[position];
	const next = genreSelection
		? undefined
		: soundtrack.slice(position + 1).find((item) => item && item !== cue);
	const playingAudio =
		running &&
		(genreSelection || !skippedPreview || finale || rewound) &&
		!mainPlaying;
	const audio = useWrappedSound({
		cue: enabled ? cue : undefined,
		next: enabled ? next : undefined,
		position,
		playing: playingAudio,
		background: mainPlaying,
		replay,
	});
	const bufferingAudio =
		playingAudio && (audio.status === "loading" || audio.status === "ready");
	const isPreparingPreview =
		!genreSelection && !skippedPreview && bufferingAudio;
	const genreSongFinished =
		genreSelection &&
		audio.cueKey === cue?.key &&
		(audio.status === "ended" || audio.status === "unavailable");
	const playing =
		canPlay &&
		running &&
		!genreSongFinished &&
		(!finished ||
			audio.status === "loading" ||
			audio.status === "ready" ||
			audio.status === "playing" ||
			audio.status === "blocked");
	const storyPlaying = playing && !genreSelection && !dragging && !scrub;

	useEffect(() => {
		if (opened.current) return;
		opened.current = true;
		if (hasMusic && mainPlaying && !room) pauseMain();
	}, [hasMusic, mainPlaying, pauseMain, room]);

	const seek = useCallback(
		(index: number, fraction = 0) => {
			const target = chapters[index];
			if (!target) return;
			elapsed.current = wrappedChapterDuration(target) * fraction;
			previewWait.current = 0;
			chapterNav.current?.style.setProperty(
				"--chapter-progress",
				String(fraction),
			);
			if (index !== position) {
				setGenreSelection(undefined);
				setRewound(index < position);
				if (chapterViewport.current) chapterViewport.current.scrollTop = 0;
			}
			setFinished(false);
			setSkippedPreview(false);
			setPosition(index);
		},
		[chapters, position, setPosition],
	);

	useEffect(() => {
		if (!storyPlaying || finished || !canPlay) return;
		let frame = 0;
		let lastFrame = performance.now();
		const tick = (now: number) => {
			const delta = Math.max(0, now - lastFrame);
			lastFrame = now;
			const waiting = isPreparingPreview
				? Math.min(delta, PREVIEW_WAIT_MS - previewWait.current)
				: 0;
			previewWait.current += waiting;
			if (isPreparingPreview && previewWait.current >= PREVIEW_WAIT_MS)
				setSkippedPreview(true);
			elapsed.current = Math.min(duration, elapsed.current + delta - waiting);
			chapterNav.current?.style.setProperty(
				"--chapter-progress",
				String(elapsed.current / duration),
			);
			if (elapsed.current < duration) frame = requestAnimationFrame(tick);
			else if (position < chapters.length - 1) seek(position + 1);
			else setFinished(true);
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [
		canPlay,
		chapters.length,
		duration,
		finished,
		isPreparingPreview,
		position,
		seek,
		storyPlaying,
	]);

	useEffect(() => {
		const whenHidden = () => {
			if (document.visibilityState === "hidden") setRunning(false);
		};
		document.addEventListener("visibilitychange", whenHidden);
		return () => {
			document.removeEventListener("visibilitychange", whenHidden);
			spring.current?.stop();
		};
	}, []);

	function toggleStory() {
		if (playing) {
			setRunning(false);
			return;
		}
		if (genreSongFinished) {
			setReplay((value) => value + 1);
		} else if (finished) {
			setReplay((value) => value + 1);
			seek(0);
		} else if (
			!mainPlaying &&
			(genreSelection || !skippedPreview) &&
			audio.status === "ready"
		)
			audio.play();
		if (hasMusic && mainPlaying && !room) pauseMain();
		setRunning(true);
	}

	function playGenre(stop: WrappedGenreStop) {
		const request = ++genreRequest.current;
		setGenreSelection((previous) => {
			const previousTrackId =
				(audio.cueKey === cue?.key ? audio.trackId : undefined) ??
				(previous?.id === stop.id ? previous.cue.tracks[0]?.id : undefined);
			return {
				id: stop.id,
				cue: nextGenreCue(stop, request, previousTrackId, audio.song?.id),
			};
		});
		if (mainPlaying && !room) pauseMain();
		setRunning(true);
	}

	function resumeStory() {
		setGenreSelection(undefined);
		previewWait.current = 0;
		setSkippedPreview(false);
		setRunning(true);
	}

	function startScrub(event: PointerEvent<HTMLElement>) {
		if (!canPlay || !event.isPrimary || event.button !== 0) return;
		event.currentTarget.setPointerCapture(event.pointerId);
		scrubPointer.current = event.pointerId;
		setScrub(scrubPosition(event, chapters.length));
	}

	function moveScrub(event: PointerEvent<HTMLElement>) {
		if (scrubPointer.current === event.pointerId)
			setScrub(scrubPosition(event, chapters.length));
	}

	function endScrub(event: PointerEvent<HTMLElement>) {
		if (scrubPointer.current !== event.pointerId) return;
		scrubPointer.current = null;
		if (event.type === "pointerup") {
			const { index, fraction } = scrubPosition(event, chapters.length);
			seek(index, fraction);
		}
		setScrub(null);
	}

	function pointerDown(event: PointerEvent<HTMLDivElement>) {
		if (!canPlay || event.pointerType === "mouse" || !event.isPrimary) return;
		if (
			event.target instanceof Element &&
			event.target.closest(".wrapped-genre-map")
		)
			return;
		const velocity = new GestureVelocity();
		velocity.add(event.clientX);
		swipe.current = {
			id: event.pointerId,
			x: event.clientX,
			y: event.clientY,
			horizontal: false,
			velocity,
		};
	}

	function pointerMove(event: PointerEvent<HTMLDivElement>) {
		const gesture = swipe.current;
		if (!gesture || gesture.id !== event.pointerId) return;
		const x = event.clientX - gesture.x;
		const y = event.clientY - gesture.y;
		gesture.velocity.add(event.clientX);
		if (!gesture.horizontal) {
			if (Math.abs(y) > 12 && Math.abs(y) > Math.abs(x)) swipe.current = null;
			if (Math.abs(x) < 12 || Math.abs(x) <= Math.abs(y)) return;
			gesture.horizontal = true;
			event.currentTarget.setPointerCapture(event.pointerId);
			setDragging(true);
		}
		if (prefersReducedMotion()) return;
		spring.current ??= createSpring(0, (offset) =>
			stage.current?.style.setProperty("--story-drag", `${offset}px`),
		);
		const edge = x > 0 ? position === 0 : position === chapters.length - 1;
		spring.current.jump(
			edge ? rubberband(x, event.currentTarget.clientWidth) : x,
		);
	}

	function finishSwipe(event: PointerEvent<HTMLDivElement>) {
		const gesture = swipe.current;
		if (!gesture || gesture.id !== event.pointerId) return;
		swipe.current = null;
		if (!gesture.horizontal) return;
		const speed = gesture.velocity.read();
		const delta = event.clientX - gesture.x;
		const projected =
			delta + Math.max(-100, Math.min(100, projectMomentum(speed)));
		if (
			event.type === "pointerup" &&
			Math.abs(delta) >= 30 &&
			Math.abs(projected) >= 70
		)
			seek(position + (projected < 0 ? 1 : -1));
		spring.current?.animate(0, { velocity: speed, momentum: true });
		setDragging(false);
	}

	const PlaybackIcon = playing
		? Pause
		: finished && !genreSelection
			? RotateCcw
			: Play;
	const playbackLabel = genreSelection
		? playing
			? "Pause song"
			: "Play song"
		: playing
			? "Pause story"
			: finished
				? "Replay story"
				: "Play story";

	return (
		<section
			aria-label={`${username}’s Wrapped story`}
			className="wrapped-story-shell relative isolate flex min-h-0 flex-1 flex-col overflow-hidden"
			data-chapter={chapter.id}
			data-playing={storyPlaying}
			data-scrubbing={scrub !== null || undefined}
			data-tone={chapter.tone}
			onKeyDown={(event) => {
				if (
					event.defaultPrevented ||
					!event.currentTarget.contains(event.target as Node)
				)
					return;
				if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
					event.preventDefault();
					seek(position + (event.key === "ArrowLeft" ? -1 : 1));
				}
			}}
			onPointerMoveCapture={hasAlbumStack ? followAlbumPointer : undefined}
		>
			<ChapterBackdrop chapter={chapter} />
			<header className="wrapped-story-header relative z-10 mx-auto w-full max-w-[90rem] shrink-0">
				<nav
					aria-label="Story chapters"
					className="-mx-0.5 flex touch-none select-none sm:-mx-[3px]"
					onLostPointerCapture={endScrub}
					onPointerCancel={endScrub}
					onPointerDown={startScrub}
					onPointerMove={moveScrub}
					onPointerUp={endScrub}
					ref={chapterNav}
				>
					{chapters.map(({ id, label }, index) => (
						<button
							aria-current={index === position ? "step" : undefined}
							aria-label={`${index + 1}. ${label}`}
							className="group/chapter flex h-9 min-w-0 flex-1 cursor-ew-resize items-center rounded-sm px-0.5 outline-ring focus-visible:outline-2 disabled:cursor-default sm:h-8 sm:px-[3px]"
							disabled={!canPlay}
							key={id}
							onClick={(event) => {
								if (event.detail === 0) seek(index);
							}}
							title={label}
							type="button"
						>
							<span
								aria-hidden="true"
								className="block h-1 w-full overflow-hidden rounded-full bg-current/20 group-hover/chapter:bg-current/40 data-[active=true]:bg-current/40"
								data-active={index === shownPosition}
							>
								<span
									className="block h-full origin-left rounded-full bg-current"
									style={{
										transform: `scaleX(${
											index === shownPosition
												? (scrub?.fraction ?? "var(--chapter-progress, 0)")
												: Number(index < shownPosition)
										})`,
									}}
								/>
							</span>
						</button>
					))}
				</nav>
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
					{canPlay && (
						<>
							<div className="flex min-w-0 items-center gap-1 sm:gap-2">
								<Button
									aria-label={playbackLabel}
									className="wrapped-story-playback"
									onClick={toggleStory}
									size="icon-lg"
									title={playbackLabel}
								>
									<PlaybackIcon aria-hidden="true" className="size-5" />
								</Button>
								<DeviceMenu container={menuContainer} />
							</div>
							<div className="order-last flex min-h-5 w-full items-center gap-2 text-xs opacity-85 sm:order-none sm:w-auto sm:min-w-0 sm:flex-1 sm:justify-center">
								<span className="shrink-0 font-medium">
									{shownPosition + 1} of {chapters.length}
								</span>
								{!scrub && (
									<>
										{running && hasMusic && mainPlaying && (
											<span>
												{room
													? "Soundtrack paused during room playback"
													: "Soundtrack paused while YuMusic is playing"}
											</span>
										)}
										{bufferingAudio && (
											<span role="status">
												{genreSelection
													? "Loading song…"
													: "Loading song preview…"}
											</span>
										)}
										{audio.status === "playing" && audio.song && (
											<span
												className="truncate"
												role="status"
												title={audio.song.title}
											>
												{audio.song.title}
												{!genreSelection && " · Song preview"}
											</span>
										)}
										{audio.status === "unavailable" && running && (
											<span role="status">
												{genreSelection
													? "Song unavailable"
													: "Song preview unavailable"}
											</span>
										)}
										{audio.status === "blocked" && running && (
											<Button onClick={audio.play} size="xs" variant="outline">
												{genreSelection ? "Play song" : "Play preview"}
											</Button>
										)}
									</>
								)}
							</div>
						</>
					)}
					<Dialog.Close
						aria-label="Close Wrapped"
						className="ml-auto inline-grid size-10 shrink-0 place-items-center rounded-full hover:bg-current/10 focus-visible:outline-2"
						ref={close}
						title="Close Wrapped"
					>
						<X aria-hidden className="size-5" />
					</Dialog.Close>
				</div>
				{notice}
			</header>
			<p
				aria-live="polite"
				className="sr-only"
			>{`Chapter ${position + 1} of ${chapters.length}. ${chapters[position].label}. ${chapters[position].headline}.`}</p>
			<div
				className="wrapped-story-viewport relative min-h-0 flex-1 touch-pan-y overflow-y-auto overscroll-contain pb-[var(--safe-area-bottom)]"
				onLostPointerCapture={(event) => {
					if (event.target === event.currentTarget) finishSwipe(event);
				}}
				onPointerCancel={finishSwipe}
				onPointerDown={pointerDown}
				onPointerMove={pointerMove}
				onPointerUp={finishSwipe}
				ref={chapterViewport}
			>
				<div
					className="wrapped-story-drag flex min-h-full flex-col"
					ref={stage}
				>
					<ChapterStage
						activeGenre={genreSelection?.id}
						chapter={chapter}
						chapters={chapters}
						pauseStory={() => {
							if (!genreSelection) setRunning(false);
						}}
						playGenre={playGenre}
						range={range}
						resumeStory={resumeStory}
					/>
				</div>
			</div>
			{/* Desktop media alternates between the active and preloaded preview. */}
			<video className="hidden" playsInline preload="none" ref={audio.first}>
				<track kind="captions" />
			</video>
			<video className="hidden" playsInline preload="none" ref={audio.second}>
				<track kind="captions" />
			</video>
		</section>
	);
}

export function WrappedExperience({
	username,
	snapshot,
	notice,
	onClose,
}: {
	username: string;
	snapshot: WrappedSnapshot;
	notice?: ReactNode;
	onClose: () => void;
}) {
	const [settings] = useSettings();
	const token = settings.listenbrainzToken.trim();
	const popup = useRef<HTMLDivElement>(null);
	const close = useRef<HTMLButtonElement>(null);
	const [content, setContent] = useState<HTMLDivElement | null>(null);
	const [position, setPosition] = useState(0);
	const [legacy, setLegacy] =
		useState<Awaited<ReturnType<typeof legacyWrappedCues>>>();
	useEffect(() => {
		const controller = new AbortController();
		const signal = AbortSignal.any([
			controller.signal,
			AbortSignal.timeout(8_000),
		]);
		void legacyWrappedCues(
			snapshot.recap.songs,
			snapshot.insights,
			token,
			signal,
		)
			.then((cues) => {
				if (!signal.aborted && (cues.genreTracks?.size || cues.eras?.length))
					setLegacy(cues);
			})
			.catch(() => undefined);
		return () => controller.abort();
	}, [snapshot, token]);
	const chapters = useMemo(
		() =>
			wrappedChapters(
				username,
				snapshot.recap,
				snapshot.insights,
				snapshot.sections,
				legacy,
				snapshot.range.timezone,
			),
		[username, snapshot, legacy],
	);
	const soundtrack = useMemo(() => wrappedSoundtrack(chapters), [chapters]);

	return (
		<Dialog.Root
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
			open
		>
			<Dialog.Portal>
				<Dialog.Popup
					className="ui-popup ui-fullscreen fixed inset-0 z-[120] flex h-dvh w-full flex-col overflow-hidden bg-background text-foreground outline-none"
					initialFocus={() => close.current ?? popup.current}
					ref={popup}
				>
					<Titlebar />
					<Dialog.Title className="sr-only">{username}’s Wrapped</Dialog.Title>
					<div
						className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
						ref={setContent}
					>
						<WrappedStory
							chapters={chapters}
							close={close}
							menuContainer={content}
							notice={notice}
							position={position}
							range={snapshot.range}
							setPosition={setPosition}
							soundtrack={soundtrack}
							username={username}
						/>
					</div>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
