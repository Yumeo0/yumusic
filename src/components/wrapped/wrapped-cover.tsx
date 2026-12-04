import { createContext, type ReactNode, useContext, useState } from "react";
import { proxiedFetch } from "@/lib/utils/tauri";
import {
	showsRecord,
	wrappedCoverSources,
	wrappedTrackCover,
} from "@/lib/wrapped/artwork";
import { readWrappedCoverColors } from "@/lib/wrapped/colors";
import { mbid } from "@/lib/wrapped/history";
import {
	findWrappedSongCover,
	loadWrappedArtistChannels,
	type WrappedArtistProfile,
	wrappedRankedArtistProfiles,
} from "@/lib/wrapped/ranking-artwork";
import type { WrappedRecap } from "@/lib/wrapped/recap";
import type { WrappedSection } from "@/lib/wrapped/sections";
import type { WrappedChapter } from "@/lib/wrapped/story";

export const WrappedArtwork = createContext<ReadonlyMap<
	string,
	HTMLImageElement
> | null>(null);

export async function loadWrappedCover(
	source: string,
	signal: AbortSignal,
	thumbnailSignal?: AbortSignal,
) {
	const sources = wrappedCoverSources(source, globalThis.devicePixelRatio ?? 1);
	for (const url of thumbnailSignal ? sources.slice(-1) : sources) {
		const request = AbortSignal.any([
			thumbnailSignal ?? signal,
			AbortSignal.timeout(7_000),
		]);
		let release: (() => void) | undefined;
		try {
			const response = /^https?:/.test(url)
				? await proxiedFetch(url, {}, { signal: request })
				: await fetch(url, { signal: request });
			if (!response.ok) continue;
			const blob = await response.blob();
			request.throwIfAborted();
			const objectUrl = URL.createObjectURL(blob);
			release = () => URL.revokeObjectURL(objectUrl);
			signal.addEventListener("abort", release, { once: true });
			const image = new Image();
			image.src = objectUrl;
			await image.decode();
			signal.throwIfAborted();
			return image;
		} catch {
			if (release) {
				signal.removeEventListener("abort", release);
				release();
			}
			if (signal.aborted) return;
		}
	}
}

export async function prepareWrappedArtwork(
	chapters: WrappedChapter[],
	signal: AbortSignal,
	summaryCovers: string[],
	colorCovers: string[],
) {
	const sources = [
		...new Set(
			[
				...chapters.flatMap((chapter) => {
					if (chapter.id === "songs")
						return [
							chapter.art,
							...(chapter.ranking?.map(({ cover }) => cover) ?? []),
						];
					if (chapter.id === "albums")
						return [
							chapter.art,
							wrappedTrackCover(chapter.track),
							...(chapter.ranking?.slice(0, 2).map(({ cover }) => cover) ?? []),
						];
					return chapter.id === "opening" || showsRecord(chapter)
						? [chapter.art]
						: [];
				}),
				...summaryCovers,
			].filter((source) => source !== undefined),
		),
	];
	// Prioritize the artwork people will see. Give palette-only thumbnails one
	// shared deadline so they cannot make a slow connection hold up the story.
	const artistPortrait = chapters.find(({ id }) => id === "artists")?.art;
	const thumbnails = AbortSignal.any([signal, AbortSignal.timeout(3_500)]);
	const [artwork, extra] = await Promise.all([
		prepareWrappedCovers(sources, signal),
		prepareWrappedCovers(
			colorCovers.filter(
				(source) => source !== artistPortrait && !sources.includes(source),
			),
			signal,
			thumbnails,
		),
	]);
	signal.throwIfAborted();
	const colors = new Map(
		[...artwork, ...extra].map(([source, image]) => [
			source,
			readWrappedCoverColors(image),
		]),
	);
	return { artwork, colors };
}

export async function prepareWrappedRankingArtwork(
	recap: WrappedRecap,
	sections: WrappedSection[],
	signal: AbortSignal,
) {
	const artwork = new Map<string, HTMLImageElement>();
	const portraits = new Map<string, WrappedArtistProfile>();
	const covers = new Map<string, string>();
	const budget = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
	const artists = sections.includes("artists") ? recap.artists.slice(0, 5) : [];
	let linkedChannels: ReturnType<typeof loadWrappedArtistChannels> | undefined;
	const jobs = [
		...artists.map((artist) => ({
			id: artist.id,
			portrait: true,
			async *lookup() {
				if (artist.cover)
					yield { cover: artist.cover, name: artist.alternateName };
				const id = mbid(artist.id);
				if (id && !budget.aborted) {
					linkedChannels ??= loadWrappedArtistChannels(
						artists.map(({ id }) => id),
						AbortSignal.any([budget, AbortSignal.timeout(3_000)]),
					).catch(() => new Map());
				}
				yield* wrappedRankedArtistProfiles(artist, budget, linkedChannels);
			},
		})),
		...(sections.includes("songs")
			? recap.songs
					.slice(0, 5)
					.filter((song) => !wrappedTrackCover(song))
					.map((song) => ({
						id: song.id,
						portrait: false,
						async *lookup() {
							const cover = await findWrappedSongCover(song, budget);
							if (cover) yield { cover, name: undefined };
						},
					}))
			: []),
	];
	if (jobs.length && !budget.aborted) {
		const deadline = Promise.withResolvers<void>();
		const stop = () => deadline.resolve();
		budget.addEventListener("abort", stop, { once: true });
		try {
			await Promise.race([
				Promise.all(
					Array.from({ length: Math.min(jobs.length, 5) }, async () => {
						while (!budget.aborted) {
							const job = jobs.shift();
							if (!job) return;
							try {
								for await (const profile of job.lookup()) {
									const { cover } = profile;
									if (budget.aborted) break;
									const name = portraits.get(job.id)?.name ?? profile.name;
									if (job.portrait && name) portraits.set(job.id, { name });
									if (!cover) continue;
									const request = job.portrait
										? AbortSignal.any([budget, AbortSignal.timeout(2_500)])
										: budget;
									const image =
										artwork.get(cover) ??
										(await (job.portrait
											? loadWrappedPortrait(cover, request)
											: loadWrappedCover(cover, signal, request)));
									if (!image || budget.aborted) continue;
									artwork.set(cover, image);
									if (job.portrait) portraits.set(job.id, { cover, name });
									else covers.set(job.id, cover);
									break;
								}
							} catch {
								// An unavailable lookup leaves the band's or song's artwork placeholder.
							}
						}
					}),
				),
				deadline.promise,
			]);
		} finally {
			budget.removeEventListener("abort", stop);
		}
	}
	return { artwork, portraits, covers };
}

async function loadWrappedPortrait(source: string, signal: AbortSignal) {
	if (signal.aborted) return;
	// Artist portraits use the same direct image path as the artist profile page.
	const image = new Image();
	image.referrerPolicy = "no-referrer";
	const stopped = Promise.withResolvers<undefined>();
	const stop = () => {
		image.removeAttribute("src");
		stopped.resolve(undefined);
	};
	signal.addEventListener("abort", stop, { once: true });
	try {
		image.src = source;
		return await Promise.race([
			image.decode().then(
				() => image,
				() => undefined,
			),
			stopped.promise,
		]);
	} finally {
		signal.removeEventListener("abort", stop);
	}
}

async function prepareWrappedCovers(
	sources: string[],
	signal: AbortSignal,
	thumbnailSignal?: AbortSignal,
) {
	const pending = [...new Set(sources)];
	const artwork = new Map<string, HTMLImageElement>();
	const request = thumbnailSignal ?? signal;
	await Promise.all(
		Array.from(
			{ length: Math.min(pending.length, thumbnailSignal ? 2 : 4) },
			async () => {
				for (
					let source = pending.shift();
					source && !request.aborted;
					source = pending.shift()
				) {
					const image = await loadWrappedCover(source, signal, thumbnailSignal);
					if (image) artwork.set(source, image);
				}
			},
		),
	);
	return artwork;
}

export function WrappedCover({
	src,
	className,
	selected,
	highResolution = true,
	loading = "eager",
	fallback,
}: {
	src: string;
	className?: string;
	selected?: boolean;
	highResolution?: boolean;
	loading?: "eager" | "lazy";
	fallback?: ReactNode;
}) {
	const artwork = useContext(WrappedArtwork);
	const [pixelRatio] = useState(() => globalThis.devicePixelRatio ?? 1);
	const [attempt, setAttempt] = useState(0);
	const [decoded, setDecoded] = useState<string>();
	if (artwork) {
		const image = artwork.get(src);
		if (!image) return fallback ?? null;
		return (
			<img
				alt=""
				className={className}
				data-visible={selected}
				src={image.src}
			/>
		);
	}
	const url = (highResolution ? wrappedCoverSources(src, pixelRatio) : [src])[
		attempt
	];
	if (!url) return fallback ?? null;

	function tryNextSize() {
		setAttempt((current) => (current === attempt ? current + 1 : current));
	}

	return (
		<img
			alt=""
			className={className}
			data-visible={
				selected === undefined ? undefined : selected && decoded === url
			}
			key={url}
			loading={loading}
			onError={tryNextSize}
			onLoad={({ currentTarget: img }) => {
				if (selected === undefined) return;
				void img.decode().then(
					() => {
						if (img.isConnected) setDecoded(url);
					},
					() => {
						if (img.isConnected) tryNextSize();
					},
				);
			}}
			referrerPolicy="no-referrer"
			src={url}
		/>
	);
}
