import type { Song } from "../music/song";
import { NativeAudioElement } from "../player/native-audio";
import { PlaybackDeck, type PlaybackMedia } from "../player/playback-deck";
import { loadTrack } from "../player/track-source";
import { type SavedWrappedCue, wrappedPreviewStart } from "./highlights";
import type { PreparedWrappedSoundtrack } from "./prepare-soundtrack";
import { resolveWrappedCue } from "./soundtrack";
import { WRAPPED_FADE_SECONDS, type WrappedCue } from "./story";

const HANDOFF_WAIT_MS = 1_500;
const CROSSFADE_TIMEOUT_MS = 3_500;
const OPENING_LOAD_TIMEOUT_MS = 15_000;
const OPENING_FADE_MS = 650;

type Status =
	| "loading"
	| "ready"
	| "playing"
	| "blocked"
	| "ended"
	| "unavailable";
export type WrappedAudioState = {
	status: Status | null;
	song?: Song;
	cueKey?: string;
	trackId?: string;
};
type Job = {
	cue: WrappedCue;
	controller: AbortController;
	status: Status;
	song?: Song;
	trackId?: string;
	startAt?: number;
	starting?: object;
	rewinding?: Promise<void>;
};
type Slot = { media: PlaybackMedia; deck: PlaybackDeck; job?: Job };
export type WrappedAudioSelection = {
	cue?: WrappedCue;
	next?: WrappedCue;
	position: number;
	playing: boolean;
	background: boolean;
	crossfadeSeconds?: number;
	keepPrevious?: boolean;
	seek?: number;
};
type Fade = {
	from: Slot;
	to: Slot;
	fromGain: number;
	frame: number;
	progress: number;
	native: boolean;
	finish: (status: Status) => void;
	timeout?: ReturnType<typeof setTimeout>;
};
type OpeningFade = { slot: Slot; gain: number; frame?: number };

export class WrappedPreviewPlayer {
	private readonly slots: Slot[];
	private readonly known = new Map<string, Song | null>();
	private selection: WrappedAudioSelection = {
		position: 0,
		playing: false,
		background: false,
	};
	private active?: Slot;
	private fade?: Fade;
	private openingFade?: OpeningFade;
	private openingFadeComplete = false;
	private handoff?: { job: Job; timer: ReturnType<typeof setTimeout> };
	private foreground = true;
	private volume: number;

	constructor(
		media: PlaybackMedia[],
		volume: number,
		private readonly report: (state: WrappedAudioState) => void,
		private readonly prepared?: PreparedWrappedSoundtrack,
		private readonly clips: SavedWrappedCue[] = [],
		private readonly openingCueKey?: string,
	) {
		this.volume = volume;
		this.slots = media.map((element) => ({
			media: element,
			deck: new PlaybackDeck({ current: element }),
		}));
	}

	select(selection: WrappedAudioSelection) {
		const distance = selection.position - this.selection.position;
		const rewound = distance < 0;
		const seeking = selection.seek !== this.selection.seek;
		const selected = this.find(selection.cue);
		const job = selected?.job;
		if (
			selected &&
			job &&
			(distance || seeking) &&
			(job.status === "blocked" ||
				(job.status === "playing" && selected.media.paused && !this.fade))
		)
			job.status = "ready";
		this.selection = selection;
		this.sync(
			!rewound || !!(selection.cue && this.prepared?.get(selection.cue.key)),
		);
	}

	setVolume(volume: number) {
		this.volume = volume;
		if (this.fade && !this.fade.native) this.setFadeLevels(this.fade);
		else {
			for (const slot of this.slots) {
				const gain =
					slot === this.openingFade?.slot
						? this.openingFade.gain
						: slot === this.fade?.from
							? this.fade.fromGain
							: 1;
				slot.media.volume = volume * gain;
			}
		}
	}

	setForeground(foreground: boolean) {
		if (this.foreground === foreground) return;
		this.foreground = foreground;
		this.sync();
	}

	play() {
		this.selection.playing = true;
		const slot = this.find(this.selection.cue);
		if (slot?.job?.status === "blocked") slot.job.status = "ready";
		this.sync();
	}

	dispose() {
		this.selection = { position: 0, playing: false, background: false };
		this.clearHandoff();
		this.cancelFade();
		for (const slot of this.slots) {
			this.release(slot);
			if (slot.media instanceof NativeAudioElement) slot.media.dispose();
		}
	}

	private find(cue: WrappedCue | undefined) {
		return cue
			? this.slots.find(({ job }) => job?.cue.key === cue.key)
			: undefined;
	}

	private get shouldPlay() {
		return this.foreground && this.selection.playing;
	}

	private emit() {
		const cue = this.selection.cue;
		const audible = this.active?.job;
		const job =
			this.selection.keepPrevious &&
			this.shouldPlay &&
			!this.fade &&
			audible?.status === "playing"
				? audible
				: this.find(cue)?.job;
		this.report({
			status: job?.status ?? (cue ? "loading" : null),
			song: job?.song,
			cueKey: job?.cue.key ?? cue?.key,
			trackId: job?.trackId,
		});
	}

	private pause(slot: Slot) {
		const { job } = slot;
		if (!job || (job.status !== "playing" && !job.starting)) return;
		job.starting = undefined;
		slot.media.pause();
		this.cancelOpeningFade(slot);
		if (job.status === "playing") job.status = "ready";
	}

	private release(slot: Slot) {
		this.cancelOpeningFade(slot);
		const job = slot.job;
		slot.job = undefined;
		job?.controller.abort();
		if (job) slot.deck.reset();
		if (this.active === slot) this.active = undefined;
	}

	private clearHandoff() {
		clearTimeout(this.handoff?.timer);
		this.handoff = undefined;
	}

	private waitForHandoff(job: Job) {
		if (this.handoff?.job === job) return;
		this.clearHandoff();
		this.handoff = {
			job,
			timer: setTimeout(() => this.sync(false), HANDOFF_WAIT_MS),
		};
	}

	private sync(keepOutgoingWhileLoading = true) {
		const { cue, next } = this.selection;
		const playing = this.shouldPlay;
		const keepPrevious = playing && this.selection.keepPrevious;
		let wanted = this.find(cue);
		if (this.fade && (this.fade.to !== wanted || !playing)) {
			const keepPlaying =
				playing &&
				(keepPrevious || (cue && this.prepared?.get(cue.key))) &&
				this.fade.from.job?.status === "playing";
			this.cancelFade(keepPlaying ? this.fade.from : wanted, !!keepPlaying);
		}
		if (this.fade) return this.emit();

		const outgoing = this.active;
		if (outgoing && outgoing !== wanted) {
			const outgoingStatus = outgoing.job?.status;
			const keepOutgoing =
				keepPrevious &&
				(outgoingStatus === "playing" || outgoingStatus === "ended");
			if (!cue && keepOutgoing) {
				if (outgoingStatus === "ended") this.start(outgoing);
				return this.emit();
			}
			const prepared = cue && this.prepared?.get(cue.key);
			// A queued cue's preferred ID can differ from the recording that actually loads.
			const track =
				cue && !this.prepared?.has(cue.key) ? cue.tracks[0] : undefined;
			const cachedSong = track && this.known.get(track.id);
			const matchingSong =
				wanted?.job?.song?.id ??
				(prepared && !(prepared instanceof Promise)
					? prepared.song.id
					: undefined) ??
				cachedSong?.id ??
				track?.videoId;
			if (
				cue &&
				outgoing.job?.song &&
				outgoing.job.song.id !== cue.avoidSongId &&
				outgoing.job.song.id === matchingSong &&
				outgoing.job.status !== "ended" &&
				outgoing.job.status !== "unavailable"
			) {
				if (wanted) this.release(wanted);
				outgoing.job.cue = cue;
				wanted = outgoing;
			} else {
				if (cue && playing && (outgoingStatus === "playing" || keepOutgoing)) {
					if (!wanted) {
						const other = this.slots.find((slot) => slot !== outgoing);
						if (other) this.release(other);
						wanted = this.prepare(cue);
					}
					if (wanted?.job?.status === "ready" && outgoingStatus === "playing") {
						this.clearHandoff();
						this.crossfade(outgoing, wanted);
						return this.emit();
					}
					if (keepOutgoing && wanted?.job?.status !== "ready") {
						this.clearHandoff();
						if (outgoingStatus === "ended") this.start(outgoing);
						return this.emit();
					}
					if (keepOutgoingWhileLoading && wanted?.job?.status === "loading") {
						this.waitForHandoff(wanted.job);
						return this.emit();
					}
				}
				this.release(outgoing);
			}
		}

		this.clearHandoff();
		const future = this.find(next);
		for (const slot of this.slots) {
			if (slot !== wanted && slot !== future && slot.job) this.release(slot);
		}
		if (cue && !wanted) wanted = this.prepare(cue);
		this.active = wanted;
		if (wanted) {
			const status = wanted.job?.status;
			if (playing && (status === "ready" || status === "ended"))
				this.start(wanted);
			if (!playing) this.pause(wanted);
		}
		if (next && next.key !== cue?.key && !future) this.prepare(next);
		this.emit();
	}

	private prepare(cue: WrappedCue) {
		const slot = this.slots.find(({ job }) => !job);
		if (!slot) return undefined;
		const job: Job = {
			cue,
			controller: new AbortController(),
			status: "loading",
		};
		slot.job = job;
		const { signal } = job.controller;
		const opening =
			this.selection.position === 0 && cue.key === this.openingCueKey;
		// If startup fails, let the story open even if the source or decoder hangs.
		const timeout = opening
			? setTimeout(() => {
					job.status = "unavailable";
					job.controller.abort();
					slot.deck.reset();
					this.sync();
				}, OPENING_LOAD_TIMEOUT_MS)
			: undefined;
		signal.addEventListener("abort", () => clearTimeout(timeout), {
			once: true,
		});
		slot.media.addEventListener(
			"ended",
			() => {
				if (!slot.media.ended) return;
				this.cancelOpeningFade(slot);
				job.starting = undefined;
				job.status = "ended";
				if (this.fade?.to === slot && !this.fade.native) {
					this.fade.finish("ended");
					return;
				}
				this.sync();
			},
			{ signal },
		);
		void this.load(slot, job)
			.then((song) => {
				if (signal.aborted) return;
				job.song = song;
				job.status = song ? "ready" : "unavailable";
				this.sync();
			})
			.catch(() => {
				if (signal.aborted) return;
				job.status = "unavailable";
				this.sync();
			})
			.finally(() => clearTimeout(timeout));
		return slot;
	}

	private async load(slot: Slot, job: Job) {
		const { signal } = job.controller;
		const onPlaybackError = () => {
			if (signal.aborted) return;
			this.cancelOpeningFade(slot);
			job.status = "unavailable";
			this.sync();
		};
		if (this.prepared?.has(job.cue.key)) {
			const prepared = await this.prepared.get(job.cue.key);
			signal.throwIfAborted();
			if (!prepared) return;
			job.trackId = prepared.trackId;
			job.startAt = prepared.startAt;
			await slot.deck.mount(prepared.source, {
				autoPlay: false,
				preview: true,
				previewStart: job.startAt,
				volume: () => this.volume,
				onPlaybackError,
			});
			return prepared.song;
		}
		for (const clip of this.clips)
			if (clip.trackId && !this.known.has(clip.trackId))
				this.known.set(clip.trackId, clip.song);
		const resolved = await resolveWrappedCue(
			job.cue,
			this.known,
			signal,
			async (song) => {
				const attempt = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
				const reset = () => slot.deck.reset();
				attempt.addEventListener("abort", reset, { once: true });
				try {
					const track = await loadTrack(slot.deck, song, {
						intent: "prepare",
						preferKnownVideo: this.clips.some(
							({ song: saved, highlight }) =>
								saved.id === song.id && !!highlight,
						),
						preview: {
							background:
								this.selection.background ||
								this.selection.cue?.key !== job.cue.key,
							startAt: (videoId, duration) => {
								const clip = this.clips.find(
									({ song, highlight }) => song.id === videoId && !!highlight,
								);
								job.startAt = wrappedPreviewStart(clip?.highlight, duration);
								return job.startAt;
							},
						},
						signal: attempt,
						volume: () => this.volume,
						onPlaybackError,
					});
					attempt.throwIfAborted();
					return track;
				} catch {
					signal.throwIfAborted();
					slot.deck.reset();
				} finally {
					attempt.removeEventListener("abort", reset);
				}
			},
		);
		job.trackId = resolved?.trackId;
		return resolved?.song;
	}

	private start(slot: Slot) {
		const { job } = slot;
		if (!job || job.starting) return;
		const rewind = job.status === "ended";
		if (rewind) job.status = "ready";
		const attempt = {};
		job.starting = attempt;
		const current = () => slot.job === job && job.starting === attempt;
		const fade =
			!this.openingFadeComplete &&
			this.selection.position === 0 &&
			job.cue.key === this.openingCueKey
				? { slot, gain: 0 }
				: undefined;
		this.openingFade = fade;
		slot.media.volume = fade ? 0 : this.volume;
		const start = async () => {
			if (rewind) {
				const startAt = job.startAt ?? 0;
				if (slot.media instanceof NativeAudioElement)
					job.rewinding = slot.media.seek(startAt);
				else slot.media.currentTime = startAt;
			}
			if (job.rewinding) {
				await job.rewinding;
				if (!current() || !this.shouldPlay || this.active !== slot)
					return false;
				job.rewinding = undefined;
			}
			return slot.deck.play();
		};
		void start()
			.then((started) => {
				if (!current() || !this.shouldPlay || this.active !== slot) return;
				job.status = started ? "playing" : "blocked";
				if (fade) {
					if (started) this.fadeInOpening(fade);
					else this.cancelOpeningFade(slot);
				}
				this.emit();
			})
			.catch(() => {
				if (!current()) return;
				this.cancelOpeningFade(slot);
				job.status = "unavailable";
				this.emit();
			})
			.finally(() => {
				if (!current()) return;
				job.starting = undefined;
				if (
					slot.job === job &&
					this.active === slot &&
					this.shouldPlay &&
					job.status === "ready"
				)
					this.start(slot);
			});
	}

	private fadeInOpening(fade: OpeningFade) {
		let begin: number | undefined;
		const animate = (now: number) => {
			if (this.openingFade !== fade) return;
			begin ??= now;
			const progress = Math.min(1, (now - begin) / OPENING_FADE_MS);
			fade.gain = progress * progress * (3 - 2 * progress);
			fade.slot.media.volume = this.volume * fade.gain;
			if (progress < 1) fade.frame = requestAnimationFrame(animate);
			else {
				this.openingFade = undefined;
				this.openingFadeComplete = true;
			}
		};
		fade.frame = requestAnimationFrame(animate);
	}

	private cancelOpeningFade(slot: Slot) {
		const fade = this.openingFade;
		if (!fade || fade.slot !== slot) return 1;
		if (fade.frame !== undefined) cancelAnimationFrame(fade.frame);
		this.openingFade = undefined;
		return fade.gain;
	}

	private crossfade(from: Slot, to: Slot) {
		const incoming = to.job;
		if (!incoming) return;
		const seconds = this.selection.crossfadeSeconds ?? WRAPPED_FADE_SECONDS;
		const media = from.media;
		const next = to.media;
		const finish = (status: Status) => {
			if (this.fade !== fade || to.job !== incoming) return;
			if (fade.frame) cancelAnimationFrame(fade.frame);
			clearTimeout(fade.timeout);
			this.fade = undefined;
			this.release(from);
			this.active = to;
			next.volume = this.volume;
			if (incoming.status !== "ended" && incoming.status !== "unavailable")
				incoming.status = status;
			this.sync();
		};
		const fade: Fade = {
			from,
			to,
			fromGain: this.cancelOpeningFade(from),
			frame: 0,
			progress: 0,
			native:
				media instanceof NativeAudioElement &&
				next instanceof NativeAudioElement,
			finish,
		};
		this.fade = fade;
		if (
			media instanceof NativeAudioElement &&
			next instanceof NativeAudioElement
		) {
			incoming.status = "playing";
			fade.timeout = setTimeout(() => finish("ready"), CROSSFADE_TIMEOUT_MS);
			media.crossfadeTo(next, seconds, (completed) =>
				finish(completed ? "playing" : "ready"),
			);
			return;
		}
		fade.timeout = setTimeout(
			() => finish(incoming.status === "playing" ? "playing" : "ready"),
			CROSSFADE_TIMEOUT_MS,
		);
		next.volume = 0;
		void to.deck
			.play()
			.then((started) => {
				if (this.fade !== fade) return;
				if (!started) return finish("ready");
				incoming.status = "playing";
				this.emit();
				let begin: number | undefined;
				const animate = (now: number) => {
					begin ??= now;
					fade.progress = Math.min(
						1,
						Math.max(fade.progress, (now - begin) / (seconds * 1000)),
					);
					this.setFadeLevels(fade);
					if (fade.progress === 1) finish("playing");
					else fade.frame = requestAnimationFrame(animate);
				};
				fade.frame = requestAnimationFrame(animate);
			})
			.catch(() => finish("unavailable"));
	}

	private setFadeLevels({ from, to, fromGain, progress }: Fade) {
		const angle = (progress * Math.PI) / 2;
		from.media.volume = this.volume * fromGain * Math.cos(angle);
		to.media.volume = this.volume * Math.sin(angle);
	}

	private cancelFade(keep?: Slot, keepPlaying = false) {
		const fade = this.fade;
		if (!fade) return;
		this.fade = undefined;
		if (fade.frame) cancelAnimationFrame(fade.frame);
		clearTimeout(fade.timeout);
		for (const slot of [fade.from, fade.to]) {
			if (slot === keep && keepPlaying) {
				slot.media.volume = this.volume;
				continue;
			}
			slot.media.pause();
			slot.media.volume = this.volume;
			if (slot !== keep) this.release(slot);
			else if (slot.job && slot.job.status !== "ended")
				slot.job.status = "ready";
		}
		this.active = keep;
	}
}
