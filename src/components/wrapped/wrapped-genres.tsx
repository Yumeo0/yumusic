import { Play, Radio, SkipForward } from "lucide-react";
import type { CSSProperties } from "react";
import type { WrappedAudioState } from "@/lib/wrapped/preview-player";
import type { WrappedChapter, WrappedGenreStop } from "@/lib/wrapped/story";
import { percent } from "./wrapped-chart";
import "./wrapped-genres.css";

export type WrappedGenrePlayback = {
	activeGenre?: string;
	genreAudioStatus?: WrappedAudioState["status"];
	genreCueKey?: string;
	genreSong?: { title: string; artist?: string };
	playGenre: (stop: WrappedGenreStop) => void;
};

const ticks = [0, 25, 50, 75, 100];

export function WrappedGenres({
	chapter,
	active,
	activeGenre,
	genreAudioStatus,
	genreCueKey,
	genreSong,
	playGenre,
}: { chapter: WrappedChapter; active: boolean } & WrappedGenrePlayback) {
	const route = chapter.genreRoute;
	const selection = route?.stops.find(({ id }) => id === activeGenre);
	const tuned = selection ?? route?.stops[0];
	const playable = route?.stops.some(({ tracks }) => tracks.length > 0);
	const usable =
		route && tuned && Number.isFinite(route.classified) && route.classified > 0;
	const song =
		selection &&
		genreAudioStatus !== "loading" &&
		genreAudioStatus !== "unavailable"
			? genreSong
			: undefined;
	const trackStatus = selection
		? genreAudioStatus === "unavailable"
			? "No preview available"
			: genreAudioStatus === "loading"
				? "Tuning in…"
				: "Preview ready"
		: playable
			? "Choose a station to preview a song."
			: "No songs could be matched to these genres.";
	const stationShare = usable
		? percent(tuned.count, route.classified)
		: undefined;
	return (
		<div className="wrapped-story-frame wrapped-genre-frame">
			<h1 className="wrapped-story-headline wrapped-genre-title">
				{chapter.headline}
			</h1>
			<div className="wrapped-genre-content">
				{usable && (
					<div
						className="wrapped-genre-tuner"
						data-active={active || undefined}
					>
						<div className="wrapped-genre-faceplate">
							<span>Tune in</span>
							<Radio aria-hidden="true" size={18} strokeWidth={1.6} />
						</div>
						<div className="wrapped-genre-display">
							<div className="wrapped-genre-readout" key={tuned.id}>
								<strong title={tuned.label}>{tuned.label}</strong>
								<span>{stationShare}</span>
							</div>
							<div aria-hidden="true" className="wrapped-genre-meter">
								<div
									className="wrapped-genre-meter-track"
									style={
										{
											"--station-share": `${Math.min(1, Math.max(0, tuned.count / route.classified)) * 100}%`,
										} as CSSProperties
									}
								>
									<i />
								</div>
								<div className="wrapped-genre-ticks">
									{ticks.map((tick) => (
										<span key={tick}>{tick}%</span>
									))}
								</div>
							</div>
							<div className="wrapped-genre-track">
								<p aria-atomic="true" aria-live="polite">
									<span key={genreCueKey} title={song?.title}>
										{song?.title ?? trackStatus}
									</span>
									{song?.artist && (
										<>
											<span aria-hidden="true" className="shrink-0">
												·
											</span>
											<span title={song.artist}>{song.artist}</span>
										</>
									)}
								</p>
								{selection && (
									<span
										aria-hidden="true"
										className="wrapped-genre-reception"
									/>
								)}
							</div>
						</div>
						<ol
							aria-label="Top genres by share of genre-tagged listening"
							className="wrapped-genre-presets"
							// biome-ignore lint/a11y/noRedundantRoles: Preserve numbering semantics with custom markers in Safari.
							role="list"
						>
							{route.stops.map((stop, index) => {
								const selected = selection?.id === stop.id;
								const share = percent(stop.count, route.classified);
								const another = selected && stop.tracks.length > 1;
								const action = !stop.tracks.length
									? "No matched songs"
									: another
										? "Play another song"
										: "Play a song";
								const ActionIcon = another ? SkipForward : Play;
								return (
									<li key={stop.id}>
										<button
											aria-current={selected || undefined}
											aria-label={`${stop.label}, ${share} of genre-tagged listening. ${action}`}
											className="wrapped-genre-preset"
											data-tuned={tuned.id === stop.id || undefined}
											disabled={!stop.tracks.length}
											onClick={() => playGenre(stop)}
											title={`${stop.label} · ${action}`}
											type="button"
										>
											<span
												aria-hidden="true"
												className="wrapped-genre-preset-number"
											>
												{index + 1}
											</span>
											<span className="wrapped-genre-preset-name">
												{stop.label}
											</span>
											<span className="wrapped-genre-preset-share">
												{share}
											</span>
											{stop.tracks.length > 0 && (
												<ActionIcon
													aria-hidden="true"
													size={14}
													strokeWidth={1.6}
												/>
											)}
										</button>
									</li>
								);
							})}
						</ol>
					</div>
				)}
				{!usable && chapter.caption && (
					<p className="wrapped-story-caption">{chapter.caption}</p>
				)}
			</div>
		</div>
	);
}
