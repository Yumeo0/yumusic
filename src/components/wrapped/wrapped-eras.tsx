import type { CSSProperties } from "react";
import type { WrappedChapter } from "@/lib/wrapped/story";
import { percent, whole } from "./wrapped-chart";
import "./wrapped-eras.css";

export function WrappedEras({
	chapter,
	active,
}: {
	chapter: WrappedChapter;
	active: boolean;
}) {
	const eras = chapter.releaseEras;
	const first = eras?.oldest;
	const last = eras?.newest;
	const endpoints = [
		first && { label: "Earliest release", ...first },
		last && first?.year !== last.year && { label: "Latest release", ...last },
	];
	return (
		<div
			className="wrapped-story-frame wrapped-eras-frame"
			data-active={active || undefined}
		>
			<div className="wrapped-eras-layout" data-has-shelf={!!eras || undefined}>
				<div className="wrapped-eras-copy wrapped-story-copy">
					{eras?.age === undefined ? (
						<h1 className="wrapped-story-headline">{chapter.headline}</h1>
					) : (
						<>
							<p aria-hidden="true" className="wrapped-era-age-label">
								Listening Age
							</p>
							<h1
								aria-label={chapter.headline}
								className="wrapped-story-headline wrapped-era-age"
							>
								{whole.format(eras.age)}
							</h1>
						</>
					)}
					{chapter.caption && (
						<p className="wrapped-story-caption">{chapter.caption}</p>
					)}
				</div>
				{eras && (
					<figure className="wrapped-era-shelf">
						<figcaption className="wrapped-era-shelf-heading">
							<strong>
								{eras.otherDecades
									? "Your most-played decades"
									: "Your record shelf"}
							</strong>
							<span>Share of plays with release dates</span>
						</figcaption>
						<ol
							aria-label="Listening by release decade, oldest first"
							className="wrapped-era-sleeves"
							// biome-ignore lint/a11y/noRedundantRoles: Preserve numbering semantics with custom styles in Safari.
							role="list"
						>
							{eras.sleeves.map(({ label, count }, index) => {
								const share = percent(count, eras.classified);
								return (
									<li
										className="wrapped-era-sleeve"
										data-favorite={label === eras.favorite || undefined}
										key={label}
										style={
											{
												"--era-share": `${(count / eras.classified) * 100}%`,
												"--era-index": index,
											} as CSSProperties
										}
									>
										<div aria-hidden="true" className="wrapped-era-record" />
										<div className="wrapped-era-jacket">
											<div
												aria-hidden="true"
												className="wrapped-era-jacket-fill"
											/>
											<div className="wrapped-era-jacket-copy">
												<strong>{label}</strong>
												<span>
													{share}
													<span className="sr-only">
														, {whole.format(count)}{" "}
														{count === 1 ? "play" : "plays"}
													</span>
												</span>
											</div>
										</div>
									</li>
								);
							})}
						</ol>
						{eras.otherPlays > 0 && (
							<p className="wrapped-era-remainder">
								{percent(eras.otherPlays, eras.classified)} from other decades
							</p>
						)}
					</figure>
				)}
				{(first || last) && (
					<dl className="wrapped-era-endpoints">
						{endpoints.map(
							(track) =>
								track && (
									<div key={track.label}>
										<dt>{track.label}</dt>
										<dd>
											<strong>{track.year}</strong>
											<span>{track.title}</span>
										</dd>
									</div>
								),
						)}
					</dl>
				)}
			</div>
		</div>
	);
}
