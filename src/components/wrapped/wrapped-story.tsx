import { Dialog } from "@base-ui/react/dialog";
import { LoaderCircle, Play, Volume2, VolumeX, X } from "lucide-react";
import {
	type PointerEvent,
	type ReactNode,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Titlebar } from "@/components/app/titlebar";
import { Toaster } from "@/components/app/toaster";
import { DeviceMenu } from "@/components/player/device-picker";
import { Button } from "@/components/ui/button";
import { usePlayerControls } from "@/contexts/player-context";
import { useRoomRole } from "@/lib/listen-together/room";
import { prefersReducedMotion } from "@/lib/motion/spring";
import { useSettings } from "@/lib/stores/settings";
import type { TitleMode } from "@/lib/utils/title";
import {
	wrappedChapterCovers,
	wrappedSummaryCovers,
} from "@/lib/wrapped/artwork";
import {
	readWrappedCoverColors,
	type WrappedArtworkColors,
	wrappedArtworkTheme,
} from "@/lib/wrapped/colors";
import {
	wrappedArtistCredit,
	wrappedRecapWithSoundtrackNames,
	wrappedTrackLabel,
	wrappedYouTubeTitle,
} from "@/lib/wrapped/display";
import {
	type PreparedWrappedSoundtrack,
	startWrappedSoundtrack,
} from "@/lib/wrapped/prepare-soundtrack";
import { withWrappedArtistProfile } from "@/lib/wrapped/ranking-artwork";
import type { WrappedSnapshot } from "@/lib/wrapped/saved";
import {
	nextGenreCue,
	type WrappedChapter,
	type WrappedCue,
	type WrappedGenreStop,
	wrappedChapters,
	wrappedSoundtrack,
} from "@/lib/wrapped/story";
import { useWrappedChapterScroll } from "./use-wrapped-chapter-scroll";
import { useWrappedSound } from "./use-wrapped-sound";
import { ChapterBackdrop, ChapterStage } from "./wrapped-chapter";
import {
	prepareWrappedArtwork,
	prepareWrappedRankingArtwork,
	WrappedArtwork,
} from "./wrapped-cover";
import { WrappedOpeningRecord } from "./wrapped-opening-record";
import { WrappedSummary } from "./wrapped-summary";
import "./wrapped-chapter-scroll.css";

const SCRUB_DRAG_THRESHOLD = 8;

type StoryPosition = { index: number; fraction: number };
type ScrubPointer = {
	id: number;
	startX: number;
	startIndex: number;
	previewIndex?: number;
};

function isScrubDrag(pointer: ScrubPointer, clientX: number) {
	return (
		pointer.previewIndex !== undefined ||
		Math.abs(clientX - pointer.startX) >= SCRUB_DRAG_THRESHOLD
	);
}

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
	snapshot,
	chapters,
	soundtrack,
	preparedSoundtrack,
	artworkColors,
	menuContainer,
	position,
	setPosition,
	story,
	notice,
	preview,
	previewControls,
	titleMode,
}: {
	username: string;
	snapshot: WrappedSnapshot;
	chapters: WrappedChapter[];
	soundtrack: (WrappedCue | undefined)[];
	preparedSoundtrack: PreparedWrappedSoundtrack;
	artworkColors: WrappedArtworkColors;
	menuContainer: HTMLDivElement | null;
	position: number;
	setPosition: (position: number) => void;
	story: RefObject<HTMLElement | null>;
	notice?: ReactNode;
	preview: boolean;
	previewControls?: ReactNode;
	titleMode: TitleMode;
}) {
	const { range } = snapshot;
	const [muted, setMuted] = useState(false);
	const [scrub, setScrub] = useState<StoryPosition | null>(null);
	const [audioSeek, setAudioSeek] = useState(0);
	const [genreSelection, setGenreSelection] = useState<{
		id: string;
		cue: WrappedCue;
	}>();
	const genreRequest = useRef(0);
	const { isPlaying: mainPlaying, pause: pauseMain } = usePlayerControls();
	const room = useRoomRole();
	const opened = useRef(false);
	const currentChapter = chapters[position];
	const chapterNav = useRef<HTMLElement>(null);
	const barFill = useRef(position + 1);
	const controls = useRef<HTMLElement>(null);
	const openingRecord = useRef<HTMLDivElement>(null);
	const scrubPointer = useRef<ScrubPointer | null>(null);
	const canPlay = chapters.length > 1;
	const hasAlbumStack = chapters.some(
		({ id, ranking }) => id === "albums" && ranking,
	);
	const hasMusic = !preview && (soundtrack.some(Boolean) || !!genreSelection);
	const enabled = canPlay && (!room || !mainPlaying);
	useEffect(() => {
		if (opened.current) return;
		opened.current = true;
		if (hasMusic && mainPlaying && !room) pauseMain();
	}, [hasMusic, mainPlaying, pauseMain, room]);

	const setChapterPosition = useCallback(
		(index: number) => {
			if (!chapters[index]) return;
			if (index !== position) {
				setGenreSelection(undefined);
			}
			setAudioSeek((value) => value + 1);
			setPosition(index);
		},
		[chapters, position, setPosition],
	);
	const writeBarFill = useCallback((value: number) => {
		barFill.current = value;
		chapterNav.current?.style.setProperty("--story-progress", String(value));
	}, []);
	const { scrollToChapter, controlsPosition, transitionIndex } =
		useWrappedChapterScroll({
			viewport: story,
			controls,
			openingRecord,
			position,
			count: chapters.length,
			scrubbing: scrub !== null,
			onChapterChange: setChapterPosition,
			// The bar fills through the current chapter at each scroll position.
			readProgress: () => barFill.current - 1,
			writeProgress: (chapter) => writeBarFill(chapter + 1),
		});
	const shownPosition = scrub?.index ?? transitionIndex ?? position;
	const progressFill = scrub
		? scrub.index + scrub.fraction
		: `var(--story-progress, ${position + 1})`;
	// Start the soundtrack when the scroll target is known.
	const soundtrackPosition = scrub ? position : (transitionIndex ?? position);
	const activeGenre =
		soundtrackPosition === position ? genreSelection : undefined;
	const cue = activeGenre?.cue ?? soundtrack[soundtrackPosition];
	const next = activeGenre
		? undefined
		: soundtrack
				.slice(soundtrackPosition + 1)
				.find((item) => item && item !== cue);
	const playingAudio = !mainPlaying;
	const audio = useWrappedSound(
		{
			cue: enabled ? cue : undefined,
			next: enabled ? next : undefined,
			position: soundtrackPosition,
			playing: playingAudio,
			background: mainPlaying,
			seek: audioSeek,
		},
		preparedSoundtrack,
		muted,
		!preview,
		snapshot.soundtrack,
	);
	const bufferingAudio =
		playingAudio && (audio.status === "loading" || audio.status === "ready");
	const waitingForSong =
		cue && (activeGenre || preparedSoundtrack.get(cue.key) instanceof Promise);
	const matchesGenreCue = activeGenre && audio.cueKey === activeGenre.cue.key;
	const seek = useCallback(
		(index: number) => {
			if (!chapters[index]) return;
			if (scrub) writeBarFill(scrub.index + scrub.fraction);
			scrollToChapter(index);
			setChapterPosition(index);
		},
		[chapters, scrub, scrollToChapter, setChapterPosition, writeBarFill],
	);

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
		if (!preview && mainPlaying && !room) pauseMain();
	}

	function startScrub(event: PointerEvent<HTMLElement>) {
		if (
			!canPlay ||
			scrubPointer.current ||
			!event.isPrimary ||
			event.button !== 0
		)
			return;
		event.currentTarget.setPointerCapture(event.pointerId);
		scrubPointer.current = {
			id: event.pointerId,
			startX: event.clientX,
			startIndex: scrubPosition(event, chapters.length).index,
		};
	}

	function moveScrub(event: PointerEvent<HTMLElement>) {
		const pointer = scrubPointer.current;
		if (pointer?.id !== event.pointerId || !isScrubDrag(pointer, event.clientX))
			return;
		const next = scrubPosition(event, chapters.length);
		if (next.index !== pointer.previewIndex) scrollToChapter(next.index, true);
		pointer.previewIndex = next.index;
		setScrub(next);
	}

	function endScrub(event: PointerEvent<HTMLElement>) {
		const pointer = scrubPointer.current;
		if (pointer?.id !== event.pointerId) return;
		scrubPointer.current = null;
		if (event.type === "pointerup") {
			if (isScrubDrag(pointer, event.clientX)) {
				seek(scrubPosition(event, chapters.length).index);
			} else {
				const nav = event.currentTarget;
				const target = nav.ownerDocument.elementFromPoint(
					event.clientX,
					event.clientY,
				);
				if (nav.contains(target)) seek(pointer.startIndex);
			}
		} else if (pointer.previewIndex !== undefined) {
			if (scrub) writeBarFill(scrub.index + scrub.fraction);
			scrollToChapter(position);
		}
		setScrub(null);
	}

	const SoundIcon = muted ? VolumeX : Volume2;
	const soundLabel = muted ? "Unmute story" : "Mute story";
	const controlsChapter = chapters[controlsPosition] ?? currentChapter;
	const topCoverColor = wrappedSummaryCovers(snapshot.recap)
		.map((source) => artworkColors.get(source)?.[0])
		.find(Boolean);
	const chapterThemes = chapters.map((chapter) => {
		if (chapter.rarity) return undefined;
		const coverColor = wrappedChapterCovers(chapter)
			.map((source) => artworkColors.get(source)?.[0])
			.find(Boolean);
		return wrappedArtworkTheme(coverColor ?? topCoverColor);
	});
	const audioTrack = audio.trackId
		? snapshot.recap.songs.find(({ id }) => id === audio.trackId)
		: undefined;
	const audioTitle = audio.song
		? audioTrack
			? wrappedTrackLabel(audioTrack, titleMode)
			: wrappedYouTubeTitle(
					audio.song.title,
					audio.song.artist,
					audio.song.upload,
					titleMode,
				)
		: undefined;
	const playingSong = audio.status === "playing" ? audio.song : undefined;
	const playingTitle = playingSong ? audioTitle : undefined;
	const songLabel = playingSong?.artist
		? `${playingTitle} · ${wrappedArtistCredit(playingSong.artist, titleMode)}`
		: playingTitle;
	const previewGenreTrack = genreSelection?.cue.tracks[0];
	const genreTitle = preview
		? previewGenreTrack && wrappedTrackLabel(previewGenreTrack, titleMode)
		: matchesGenreCue
			? audioTitle
			: undefined;

	return (
		<section
			{...chapterThemes[0]}
			aria-label={`${username}’s Wrapped story`}
			className="wrapped-story-shell relative isolate flex min-h-0 flex-1 flex-col overflow-hidden outline-none"
			data-palette={chapters[0].id}
			data-tone={chapters[0].tone}
			onKeyDown={(event) => {
				if (
					event.defaultPrevented ||
					event.target instanceof HTMLSelectElement ||
					(event.target instanceof HTMLInputElement &&
						event.target.type === "radio") ||
					!event.currentTarget.contains(event.target as Node)
				)
					return;
				if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
					event.preventDefault();
					seek(
						(transitionIndex ?? position) +
							(event.key === "ArrowLeft" ? -1 : 1),
					);
				}
			}}
			onPointerMoveCapture={hasAlbumStack ? followAlbumPointer : undefined}
		>
			<header
				{...chapterThemes[controlsPosition]}
				className="wrapped-story-header pointer-events-none absolute inset-x-0 top-0 z-10 mx-auto w-full max-w-[90rem]"
				data-palette={controlsChapter.id}
				data-rarity={controlsChapter.rarity?.scene}
				data-tone={controlsChapter.tone}
				ref={controls}
			>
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
							aria-current={
								index === (transitionIndex ?? position) ? "step" : undefined
							}
							aria-label={`${index + 1}. ${label}`}
							className="group/chapter flex h-9 min-w-0 flex-1 cursor-default items-center rounded-sm px-0.5 outline-ring focus-visible:outline-2 sm:h-8 sm:px-[3px]"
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
								className="block h-1 w-full overflow-hidden rounded-full bg-current/20 group-hover/chapter:scale-y-150 group-hover/chapter:bg-current/40 group-active/chapter:scale-y-150 data-[active=true]:bg-current/40 data-[scrubbing=true]:scale-y-150 motion-safe:transition-transform motion-safe:duration-200"
								data-active={index === shownPosition}
								data-scrubbing={index === scrub?.index}
							>
								<span
									className="block h-full origin-left rounded-full bg-current"
									style={{
										transform: `scaleX(clamp(0, calc(${progressFill} - ${index}), 1))`,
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
								{audio.status === "blocked" && (
									<Button
										aria-label="Play soundtrack"
										className="wrapped-story-playback"
										onClick={audio.play}
										size="icon-lg"
										title="Play soundtrack"
									>
										<Play aria-hidden="true" className="size-4.5" />
									</Button>
								)}
								{hasMusic && (
									<Button
										aria-label={soundLabel}
										className="wrapped-story-playback"
										onClick={() => setMuted((value) => !value)}
										size="icon-lg"
										title={soundLabel}
									>
										<SoundIcon
											aria-hidden="true"
											className="size-5"
											strokeWidth={1.65}
										/>
									</Button>
								)}
								{!preview && <DeviceMenu container={menuContainer} />}
							</div>
							<div className="order-last flex min-h-9 w-full flex-col items-center justify-center gap-0.5 text-center text-xs opacity-85 sm:order-none sm:w-auto sm:min-w-0 sm:flex-1">
								<span className="shrink-0 font-medium">
									{shownPosition + 1} of {chapters.length}
								</span>
								{!scrub && (
									<>
										{hasMusic && mainPlaying && (
											<span>
												{room
													? "Soundtrack paused during room playback"
													: "Soundtrack paused while YuMusic is playing"}
											</span>
										)}
										{bufferingAudio && waitingForSong && (
											<span role="status">
												{activeGenre
													? "Loading song…"
													: "Loading song preview…"}
											</span>
										)}
										{songLabel && (
											<span
												className="max-w-full truncate"
												role="status"
												title={songLabel}
											>
												{songLabel}
											</span>
										)}
										{audio.status === "unavailable" && (
											<span role="status">
												{activeGenre
													? "Song unavailable"
													: "Song preview unavailable"}
											</span>
										)}
									</>
								)}
							</div>
						</>
					)}
					{previewControls}
					<Dialog.Close
						aria-label="Close Wrapped"
						className="ml-auto inline-grid size-10 shrink-0 place-items-center rounded-full hover:bg-current/10 focus-visible:outline-2"
						title="Close Wrapped"
					>
						<X aria-hidden className="size-5" />
					</Dialog.Close>
				</div>
				{notice}
			</header>
			<p aria-live="polite" className="sr-only">
				{`Chapter ${position + 1} of ${chapters.length}. ${currentChapter.label}.`}
				{currentChapter.headline !== currentChapter.label &&
					` ${currentChapter.headline}.`}
			</p>
			<section
				aria-label="Story screens"
				className="wrapped-story-viewport relative min-h-0 flex-1 touch-pan-y overflow-x-hidden overflow-y-auto overscroll-contain outline-none"
				ref={story}
				tabIndex={-1}
			>
				{chapters.map((screen, index) => (
					<div
						{...chapterThemes[index]}
						className="wrapped-chapter-screen"
						data-chapter={screen.id}
						data-palette={screen.id}
						data-rarity={screen.rarity?.scene}
						data-tone={screen.tone}
						inert={index !== position}
						key={screen.id}
					>
						<ChapterBackdrop chapter={screen} />
						{screen.id === "finale" ? (
							<WrappedSummary
								artworkColors={artworkColors}
								preview={preview}
								snapshot={snapshot}
								titleMode={titleMode}
								username={username}
							/>
						) : (
							<ChapterStage
								active={index === shownPosition}
								activeGenre={genreSelection?.id}
								chapter={screen}
								genreAudioStatus={
									preview
										? undefined
										: matchesGenreCue
											? audio.status
											: genreSelection && "loading"
								}
								genreCueKey={genreSelection?.cue.key}
								genreSongTitle={genreTitle}
								key={screen.rarity?.scene}
								playGenre={playGenre}
								range={range}
								resetGenre={() => setGenreSelection(undefined)}
							/>
						)}
					</div>
				))}
				<WrappedOpeningRecord
					chapter={chapters[0]}
					range={range}
					ref={openingRecord}
				/>
			</section>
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

const preparationSteps = {
	artwork: "Loading cover art and artist images…",
	audio: "Buffering the soundtrack…",
};
type PreparationStep = keyof typeof preparationSteps;

function WrappedLoading({
	loading,
	loadingTitle,
	detail,
	issue,
	steps,
	completed,
	retry,
	close,
}: {
	loading: boolean;
	loadingTitle?: string;
	detail?: string;
	issue?: string;
	steps: PreparationStep[];
	completed: PreparationStep[];
	retry?: () => void;
	close: RefObject<HTMLButtonElement | null>;
}) {
	const active = steps.filter((step) => !completed.includes(step));
	return (
		<div className="relative grid flex-1 place-items-center bg-wrapped-ink px-6 text-white">
			<div className="w-full max-w-sm space-y-4">
				{issue ? (
					<>
						<p role="alert">{issue}</p>
						{retry && (
							<Button onClick={retry} variant="outline">
								Retry
							</Button>
						)}
					</>
				) : (
					<>
						<div className="flex items-center gap-3">
							<LoaderCircle
								aria-hidden
								className="size-5 shrink-0 motion-safe:animate-spin"
							/>
							<h2 className="text-lg font-semibold">
								{loading
									? (loadingTitle ?? "Loading saved Wrapped…")
									: "Preparing your Wrapped…"}
							</h2>
						</div>
						{!loading && (
							<progress
								aria-label="Wrapped preparation progress"
								className="h-1.5 w-full accent-white"
								max={steps.length}
								value={completed.length}
							/>
						)}
						<div aria-live="polite" className="space-y-1 text-sm text-white/75">
							{loading ? (
								<p>{detail}</p>
							) : (
								active.map((step) => <p key={step}>{preparationSteps[step]}</p>)
							)}
						</div>
					</>
				)}
			</div>
			<Dialog.Close
				aria-label="Close Wrapped"
				className="absolute top-[max(1rem,var(--safe-area-top))] right-[max(1.25rem,var(--safe-area-right))] grid size-10 place-items-center rounded-full hover:bg-current/10 focus-visible:outline-2"
				ref={close}
			>
				<X aria-hidden className="size-5" />
			</Dialog.Close>
		</div>
	);
}

export function WrappedExperience({
	username = "",
	snapshot,
	notice,
	onClose,
	loadingDetail,
	loadingTitle,
	loadIssue,
	onRetry,
	preview,
}: {
	username?: string;
	snapshot?: WrappedSnapshot;
	notice?: ReactNode;
	onClose: () => void;
	loadingDetail?: string;
	loadingTitle?: string;
	loadIssue?: string;
	onRetry?: () => void;
	preview?: {
		chapter: WrappedChapter["id"];
		rarity: WrappedSnapshot["insights"]["rarity"];
		controls: ReactNode;
	};
}) {
	const previewChapter = preview?.chapter;
	const previewRarity = preview?.rarity;
	const [{ titleMode }] = useSettings();
	const story = useRef<HTMLElement>(null);
	const preparingClose = useRef<HTMLButtonElement>(null);
	const [content, setContent] = useState<HTMLDivElement | null>(null);
	const [position, setPosition] = useState(0);
	const [completed, setCompleted] = useState<PreparationStep[]>([]);
	const [prepareError, setPrepareError] = useState(false);
	const [attempt, setAttempt] = useState(0);
	const [prepared, setPrepared] = useState<{
		snapshot: WrappedSnapshot;
		soundtrack: (WrappedCue | undefined)[];
		audio: PreparedWrappedSoundtrack;
		artwork: ReadonlyMap<string, HTMLImageElement>;
		artworkColors: WrappedArtworkColors;
	}>();
	const storyReady = !!prepared;
	const steps: PreparationStep[] = previewChapter
		? ["artwork"]
		: ["artwork", "audio"];
	// biome-ignore lint/correctness/useExhaustiveDependencies: A retry starts a new preparation of the same snapshot.
	useEffect(() => {
		if (!snapshot) return;
		const controller = new AbortController();
		const { signal } = controller;
		setPrepared(undefined);
		setPosition(0);
		setCompleted([]);
		setPrepareError(false);
		const track = <T,>(step: PreparationStep, work: Promise<T>) =>
			work.finally(() => {
				if (!signal.aborted) setCompleted((done) => [...done, step]);
			});
		const prepare = async () => {
			const recap = wrappedRecapWithSoundtrackNames(
				snapshot.recap,
				snapshot.soundtrack,
			);
			const rankingArtwork = prepareWrappedRankingArtwork(
				recap,
				snapshot.sections,
				signal,
			);
			const chapters = wrappedChapters(
				username,
				recap,
				snapshot.insights,
				snapshot.sections,
				snapshot.range,
			);
			const soundtrack = previewChapter ? [] : wrappedSoundtrack(chapters);
			const audio = previewChapter
				? undefined
				: startWrappedSoundtrack(soundtrack, signal, snapshot.soundtrack);
			const covers = wrappedSummaryCovers(recap);
			const summaryCovers = chapters.some(({ id }) => id === "finale")
				? covers
				: [];
			const [[{ artwork, colors }, rankedArt]] = await Promise.all([
				track(
					"artwork",
					Promise.all([
						prepareWrappedArtwork(chapters, signal, summaryCovers, [
							...chapters.flatMap(wrappedChapterCovers),
							...covers.slice(0, 1),
						]).catch(() => ({ artwork: new Map(), colors: new Map() })),
						rankingArtwork,
					]),
				),
				audio && track("audio", audio.ready),
			]);
			if (signal.aborted) return;
			for (const [source, image] of rankedArt.artwork) {
				artwork.set(source, image);
				colors.set(source, readWrappedCoverColors(image));
			}
			const readySnapshot: WrappedSnapshot = {
				...snapshot,
				recap: {
					...recap,
					artists: recap.artists.map((artist) => {
						const profile = rankedArt.portraits.get(artist.id);
						return profile ? withWrappedArtistProfile(artist, profile) : artist;
					}),
					songs: recap.songs.map((song) => {
						const cover = rankedArt.covers.get(song.id);
						return cover ? { ...song, cover } : song;
					}),
				},
			};
			setPosition(
				Math.max(
					0,
					chapters.findIndex(({ id }) => id === previewChapter),
				),
			);
			setPrepared({
				snapshot: readySnapshot,
				soundtrack,
				audio: audio?.prepared ?? new Map(),
				artwork,
				artworkColors: colors,
			});
		};
		void prepare().catch(() => {
			if (!signal.aborted) setPrepareError(true);
		});
		return () => controller.abort();
	}, [previewChapter, snapshot, username, attempt]);
	const presentation = useMemo(() => {
		if (!snapshot || !prepared) return;
		const { recap, insights, sections, range } = prepared.snapshot;
		const shownInsights = previewRarity
			? { ...insights, rarity: previewRarity }
			: insights;
		return {
			...prepared,
			snapshot: previewRarity
				? { ...prepared.snapshot, insights: shownInsights }
				: prepared.snapshot,
			chapters: wrappedChapters(
				username,
				recap,
				shownInsights,
				sections,
				range,
				titleMode,
			),
		};
	}, [snapshot, prepared, previewRarity, username, titleMode]);
	useLayoutEffect(() => {
		if (storyReady) story.current?.focus({ preventScroll: true });
	}, [storyReady]);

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
					initialFocus={() => story.current ?? preparingClose.current}
				>
					<Titlebar />
					<Dialog.Title className="sr-only">
						{username ? `${username}’s Wrapped` : "Your Wrapped"}
					</Dialog.Title>
					<div
						className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
						ref={setContent}
					>
						{presentation ? (
							<WrappedArtwork value={presentation.artwork}>
								<WrappedStory
									artworkColors={presentation.artworkColors}
									chapters={presentation.chapters}
									menuContainer={content}
									notice={notice}
									position={position}
									preparedSoundtrack={presentation.audio}
									preview={preview !== undefined}
									previewControls={preview?.controls}
									setPosition={setPosition}
									snapshot={presentation.snapshot}
									soundtrack={presentation.soundtrack}
									story={story}
									titleMode={titleMode}
									username={username}
								/>
							</WrappedArtwork>
						) : (
							<WrappedLoading
								close={preparingClose}
								completed={completed}
								detail={loadingDetail}
								issue={
									loadIssue ??
									(prepareError
										? "Could not prepare your Wrapped. Try again."
										: undefined)
								}
								loading={!snapshot}
								loadingTitle={loadingTitle}
								retry={
									prepareError
										? () => setAttempt((value) => value + 1)
										: onRetry
								}
								steps={steps}
							/>
						)}
					</div>
					<Toaster />
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
