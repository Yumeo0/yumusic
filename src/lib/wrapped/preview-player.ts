import type { Song } from "../music/song";
import { NativeAudioElement } from "../player/native-audio";
import { PlaybackDeck, type PlaybackMedia } from "../player/playback-deck";
import { loadTrack } from "../player/track-source";
import { wrappedAlbumCandidates, wrappedSongCandidates } from "./soundtrack";
import { WRAPPED_FADE_SECONDS, type WrappedCue } from "./story";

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
	fullTrack?: boolean;
	controller: AbortController;
	status: Status;
	song?: Song;
	trackId?: string;
	starting?: boolean;
};
type Slot = { media: PlaybackMedia; deck: PlaybackDeck; job?: Job };
export type WrappedAudioSelection = {
	cue?: WrappedCue;
	next?: WrappedCue;
	position: number;
	playing: boolean;
	background: boolean;
	replay?: number;
};
type Fade = {
	from: Slot;
	to: Slot;
	frame: number;
	progress: number;
	native: boolean;
	timeout?: ReturnType<typeof setTimeout>;
};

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
	private volume: number;

	constructor(
		media: PlaybackMedia[],
		volume: number,
		private readonly report: (state: WrappedAudioState) => void,
	) {
		this.volume = volume;
		this.slots = media.map((element) => ({
			media: element,
			deck: new PlaybackDeck({ current: element }),
		}));
	}

	select(selection: WrappedAudioSelection) {
		const rewound = selection.position < this.selection.position;
		if (selection.replay !== this.selection.replay) {
			this.cancelFade();
			for (const slot of this.slots) this.release(slot);
		}
		this.selection = selection;
		this.sync(!rewound);
	}

	setVolume(volume: number) {
		this.volume = volume;
		if (this.fade && !this.fade.native) this.setFadeLevels(this.fade);
		else for (const { media } of this.slots) media.volume = volume;
	}

	play() {
		this.selection.playing = true;
		const slot = this.find(this.selection.cue);
		if (slot?.job?.status === "blocked") slot.job.status = "ready";
		this.sync();
	}

	dispose() {
		this.selection = { position: 0, playing: false, background: false };
		this.cancelFade();
		for (const slot of this.slots) {
			this.release(slot);
			if (slot.media instanceof NativeAudioElement) slot.media.dispose();
		}
	}

	private find(cue: WrappedCue | undefined) {
		return cue
			? this.slots.find(
					({ job }) =>
						job?.cue.key === cue.key && (!cue.fullTrack || job.fullTrack),
				)
			: undefined;
	}

	private emit() {
		const cue = this.selection.cue;
		const job = this.find(cue)?.job;
		this.report({
			status: job?.status ?? (cue ? "loading" : null),
			song: job?.song,
			cueKey: cue?.key,
			trackId: job?.trackId,
		});
	}

	private pause(slot: Slot) {
		const { job } = slot;
		if (!job || (job.status !== "playing" && !job.starting)) return;
		slot.media.pause();
		if (job.status === "playing") job.status = "ready";
	}

	private release(slot: Slot) {
		const job = slot.job;
		slot.job = undefined;
		job?.controller.abort();
		if (job) slot.deck.reset();
		if (this.active === slot) this.active = undefined;
	}

	private sync(keepOutgoingWhileLoading = true) {
		const { cue, next, playing } = this.selection;
		let wanted = this.find(cue);
		if (this.fade && (this.fade.to !== wanted || !playing))
			this.cancelFade(wanted);
		if (this.fade) return this.emit();

		const outgoing = this.active;
		if (outgoing && outgoing !== wanted) {
			const track = cue?.tracks[0];
			const cachedSong = track && this.known.get(track.id);
			const matchingSong =
				wanted?.job?.song?.id ?? cachedSong?.id ?? track?.videoId;
			if (
				cue &&
				outgoing.job?.song &&
				outgoing.job.song.id !== cue.avoidSongId &&
				outgoing.job.song.id === matchingSong &&
				(!cue.fullTrack || outgoing.job.fullTrack) &&
				outgoing.job.status !== "ended" &&
				outgoing.job.status !== "unavailable"
			) {
				if (wanted) this.release(wanted);
				outgoing.job.cue = cue;
				wanted = outgoing;
			} else {
				if (cue && playing && outgoing.job?.status === "playing") {
					if (!wanted) {
						const other = this.slots.find((slot) => slot !== outgoing);
						if (other) this.release(other);
						wanted = this.prepare(cue);
					}
					if (wanted?.job?.status === "ready") {
						this.crossfade(outgoing, wanted);
						return this.emit();
					}
					// A rewind should stop the outgoing preview while the earlier cue loads.
					if (keepOutgoingWhileLoading && wanted?.job?.status === "loading")
						return this.emit();
				}
				this.release(outgoing);
			}
		}

		const future = this.find(next);
		for (const slot of this.slots) {
			if (slot !== wanted && slot !== future && slot.job) this.release(slot);
		}
		if (cue && !wanted) wanted = this.prepare(cue);
		this.active = wanted;
		if (wanted) {
			if (playing && wanted.job?.status === "ready") this.start(wanted);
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
			fullTrack: cue.fullTrack,
			controller: new AbortController(),
			status: "loading",
		};
		slot.job = job;
		const { signal } = job.controller;
		slot.media.addEventListener(
			"ended",
			() => {
				job.status = "ended";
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
			});
		return slot;
	}

	private async load(slot: Slot, job: Job) {
		const { signal } = job.controller;
		const { album, tracks } = job.cue;
		const tried = new Set<string>();
		const trySong = async (song: Song) => {
			signal.throwIfAborted();
			if (song.id === job.cue.avoidSongId || tried.has(song.id)) return false;
			tried.add(song.id);
			const attempt = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
			const reset = () => slot.deck.reset();
			attempt.addEventListener("abort", reset, { once: true });
			try {
				await loadTrack(slot.deck, song, {
					intent: "prepare",
					preview: {
						seconds: job.fullTrack ? undefined : job.cue.seconds,
						background:
							this.selection.background ||
							this.selection.cue?.key !== job.cue.key,
					},
					signal: attempt,
					volume: () => this.volume,
					onPlaybackError: () => {
						if (signal.aborted) return;
						job.status = "unavailable";
						this.sync();
					},
				});
				attempt.throwIfAborted();
				return true;
			} catch {
				signal.throwIfAborted();
				slot.deck.reset();
				return false;
			} finally {
				attempt.removeEventListener("abort", reset);
			}
		};
		const tryAlbum = async () => {
			if (!album) return;
			try {
				for await (const song of wrappedAlbumCandidates(
					album,
					tracks,
					signal,
				)) {
					if (await trySong(song)) return song;
				}
			} catch {
				signal.throwIfAborted();
			}
		};

		const favorite = tracks[0];
		const catalogFirst =
			album &&
			(!favorite || (!favorite.videoId && !this.known.get(favorite.id)));
		if (catalogFirst) {
			const song = await tryAlbum();
			if (song) return song;
		}
		for (const track of tracks) {
			const preferred = this.known.get(track.id);
			if (preferred === null) continue;
			try {
				let matched = false;
				for await (const song of wrappedSongCandidates(
					track,
					signal,
					preferred,
				)) {
					matched = true;
					if (!(await trySong(song))) continue;
					this.known.set(track.id, song);
					job.trackId = track.id;
					return song;
				}
				if (!matched) this.known.set(track.id, null);
			} catch {
				signal.throwIfAborted();
			}
		}
		if (!catalogFirst) return tryAlbum();
	}

	private start(slot: Slot) {
		const { job } = slot;
		if (!job || job.starting) return;
		job.starting = true;
		slot.media.volume = this.volume;
		void slot.deck
			.play()
			.then((started) => {
				if (slot.job !== job || !this.selection.playing || this.active !== slot)
					return;
				job.status = started ? "playing" : "blocked";
				this.emit();
			})
			.catch(() => {
				if (slot.job !== job) return;
				job.status = "unavailable";
				this.emit();
			})
			.finally(() => {
				job.starting = false;
				if (
					slot.job === job &&
					this.active === slot &&
					this.selection.playing &&
					job.status === "ready"
				)
					this.start(slot);
			});
	}

	private crossfade(from: Slot, to: Slot) {
		const incoming = to.job;
		if (!incoming) return;
		const media = from.media;
		const next = to.media;
		const fade: Fade = {
			from,
			to,
			frame: 0,
			progress: 0,
			native:
				media instanceof NativeAudioElement &&
				next instanceof NativeAudioElement,
		};
		this.fade = fade;
		const finish = (status: Status) => {
			if (this.fade !== fade || to.job !== incoming) return;
			clearTimeout(fade.timeout);
			this.fade = undefined;
			this.release(from);
			this.active = to;
			next.volume = this.volume;
			if (incoming.status !== "ended" && incoming.status !== "unavailable")
				incoming.status = status;
			this.sync();
		};
		if (
			media instanceof NativeAudioElement &&
			next instanceof NativeAudioElement
		) {
			incoming.status = "playing";
			fade.timeout = setTimeout(() => finish("ready"), 3_500);
			media.crossfadeTo(next, WRAPPED_FADE_SECONDS, (completed) =>
				finish(completed ? "playing" : "ready"),
			);
			return;
		}
		next.volume = 0;
		void to.deck
			.play()
			.then((started) => {
				if (this.fade !== fade) return;
				if (!started) return finish("blocked");
				incoming.status = "playing";
				this.emit();
				const begin = performance.now();
				const animate = (now: number) => {
					fade.progress = Math.min(
						1,
						(now - begin) / (WRAPPED_FADE_SECONDS * 1000),
					);
					this.setFadeLevels(fade);
					if (fade.progress === 1) finish("playing");
					else fade.frame = requestAnimationFrame(animate);
				};
				fade.frame = requestAnimationFrame(animate);
			})
			.catch(() => finish("unavailable"));
	}

	private setFadeLevels({ from, to, progress }: Fade) {
		const angle = (progress * Math.PI) / 2;
		from.media.volume = this.volume * Math.cos(angle);
		to.media.volume = this.volume * Math.sin(angle);
	}

	private cancelFade(keep?: Slot) {
		const fade = this.fade;
		if (!fade) return;
		this.fade = undefined;
		cancelAnimationFrame(fade.frame);
		clearTimeout(fade.timeout);
		for (const slot of [fade.from, fade.to]) {
			slot.media.pause();
			slot.media.volume = this.volume;
			if (slot !== keep) this.release(slot);
			else if (slot.job && slot.job.status !== "ended")
				slot.job.status = "ready";
		}
		this.active = keep;
	}
}
