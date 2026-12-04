import type { CSSProperties } from "react";
import {
	HOURS_PER_DAYPART,
	listeningHour,
	type WrappedListeningDay,
} from "@/lib/wrapped/listening-day";
import type { WrappedChapter } from "@/lib/wrapped/story";
import { percent, whole } from "./wrapped-chart";
import "./wrapped-habits.css";

const dialLabels = ["00", "06", "12", "18"];

function ListeningClock({ day }: { day: WrappedListeningDay }) {
	const { counts, peak, peakHour, peakHours, periods } = day;
	return (
		<div className="wrapped-listening-clock">
			<div aria-hidden="true" className="wrapped-listening-orbit" />
			<div aria-hidden="true" className="wrapped-listening-clock-labels">
				{dialLabels.map((label) => (
					<span key={label}>{label}</span>
				))}
			</div>
			<ol
				aria-label="Plays by hour"
				className="wrapped-listening-hours"
				// biome-ignore lint/a11y/noRedundantRoles: Preserve numbering semantics with custom markers in Safari.
				role="list"
			>
				{counts.map((count, hour) => {
					const time = listeningHour(hour);
					const plays = `${whole.format(count)} ${count === 1 ? "play" : "plays"}`;
					return (
						<li
							data-daypart={periods[Math.floor(hour / HOURS_PER_DAYPART)].id}
							data-peak={count === peak || undefined}
							key={time}
							style={
								{
									"--hour-angle": `${(hour / counts.length) * 360}deg`,
									"--hour-level": count / peak,
									"--hour-delay": `${hour * 19}ms`,
								} as CSSProperties
							}
							title={`${time}, ${plays}`}
						>
							<span className="sr-only">
								{time}, {plays}
							</span>
							<span aria-hidden="true" className="wrapped-listening-tick" />
						</li>
					);
				})}
			</ol>
			<div className="wrapped-listening-clock-center">
				<strong>
					{peakHours > 1 ? whole.format(peakHours) : listeningHour(peakHour)}
				</strong>
				<span>{peakHours > 1 ? "Tied peak hours" : "Busiest hour"}</span>
			</div>
		</div>
	);
}

export function WrappedHabits({
	chapter,
	active,
}: {
	chapter: WrappedChapter;
	active: boolean;
}) {
	const day = chapter.listeningDay;
	return (
		<div
			className="wrapped-story-frame wrapped-listening-frame"
			data-active={active || undefined}
		>
			<div className="wrapped-listening-layout">
				<div className="wrapped-listening-heading">
					<p className="text-sm font-semibold opacity-80">{chapter.label}</p>
					<h1 className="wrapped-story-headline">{chapter.headline}</h1>
					{chapter.caption && (
						<p className="wrapped-story-caption">{chapter.caption}</p>
					)}
				</div>
				{day && (
					<>
						<ListeningClock day={day} />
						<div className="wrapped-listening-distribution">
							<div aria-hidden="true" className="wrapped-listening-mix">
								{day.periods
									.filter(({ count }) => count > 0)
									.map(({ id, share }) => (
										<span
											data-daypart={id}
											key={id}
											style={{ flexGrow: share }}
										/>
									))}
							</div>
							<dl
								aria-label="Share of plays by time of day"
								className="wrapped-listening-periods"
							>
								{day.periods.map(({ id, label, share, start }) => (
									<div
										data-daypart={id}
										data-dominant={day.dominant === id || undefined}
										key={id}
									>
										<dt>{label}</dt>
										<dd className="wrapped-listening-share">
											{percent(share, 1)}
										</dd>
										<dd className="wrapped-listening-window">
											{listeningHour(start)}–
											{listeningHour(start + HOURS_PER_DAYPART)}
										</dd>
									</div>
								))}
							</dl>
							{chapter.metrics && (
								<dl className="wrapped-listening-streak">
									{chapter.metrics.map(({ label, value }) => (
										<div key={label}>
											<dt>{label}</dt>
											<dd>{value}</dd>
										</div>
									))}
								</dl>
							)}
						</div>
					</>
				)}
			</div>
		</div>
	);
}
