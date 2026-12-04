import { isTauri } from "@tauri-apps/api/core";
import {
	type CSSProperties,
	createContext,
	type ReactNode,
	useContext,
	useState,
} from "react";
import { proxiedImageUrl } from "@/lib/utils/tauri";
import {
	showsRecord,
	wrappedCoverSources,
	wrappedTrackCover,
} from "@/lib/wrapped/artwork";
import { mbid } from "@/lib/wrapped/history";
import {
	findWrappedSongCover,
	loadWrappedArtistChannels,
	type WrappedArtistProfile,
	wrappedRankedArtistProfiles,
} from "@/lib/wrapped/ranking-artwork";
import type { WrappedRecap } from "@/lib/wrapped/recap";
import type { WrappedChapter } from "@/lib/wrapped/story";

export const WrappedArtwork = createContext<ReadonlyMap<
	string,
	HTMLImageElement
> | null>(null);

function artworkRequestUrl(url: string, size = 512) {
	return isTauri() ? proxiedImageUrl(url, size) : url;
}

type ArtworkImage = (source: string, image: HTMLImageElement) => void;
type RankingArtwork =
	| { artistId: string; profile: WrappedArtistProfile }
	| { songId: string; cover: string };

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
			const response = await fetch(artworkRequestUrl(url), { signal: request });
			if (!response.ok) continue;
			const blob = await response.blob();
			request.throwIfAborted();
			const objectUrl = URL.createObjectURL(blob);
			release = () => URL.revokeObjectURL(objectUrl);
			signal.addEventListener("abort", release, { once: true });
			const image = new Image();
			image.src = objectUrl;
			await image.decode();
			request.throwIfAborted();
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
	onImage: ArtworkImage,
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
							...(chapter.ranking?.map(({ cover }) => cover) ?? []),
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
	await Promise.all([
		prepareWrappedCovers(sources, signal, onImage),
		prepareWrappedCovers(
			colorCovers.filter(
				(source) => source !== artistPortrait && !sources.includes(source),
			),
			signal,
			onImage,
			thumbnails,
		),
	]);
}

export async function prepareWrappedRankingArtwork(
	recap: WrappedRecap,
	signal: AbortSignal,
	onImage: ArtworkImage,
	onRanking: (artwork: RankingArtwork) => void,
) {
	const budget = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
	// The recap includes these rankings even when their chapters are hidden.
	const artists = recap.artists.slice(0, 5);
	let linkedChannels: ReturnType<typeof loadWrappedArtistChannels> | undefined;
	const jobs = [
		...artists.map((artist) => ({
			id: artist.id,
			portrait: true,
			async *lookup() {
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
		...recap.songs
			.slice(0, 5)
			.filter((song) => !wrappedTrackCover(song))
			.map((song) => ({
				id: song.id,
				portrait: false,
				async *lookup() {
					const cover = await findWrappedSongCover(song, budget);
					if (cover) yield { cover, name: undefined };
				},
			})),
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
							let name: string | undefined;
							try {
								for await (const profile of job.lookup()) {
									const { cover } = profile;
									if (budget.aborted) break;
									if (job.portrait && !name && profile.name) {
										name = profile.name;
										onRanking({ artistId: job.id, profile: { name } });
									}
									if (!cover) continue;
									const request = job.portrait
										? AbortSignal.any([budget, AbortSignal.timeout(2_500)])
										: budget;
									const image = await loadWrappedCover(cover, signal, request);
									if (budget.aborted) break;
									// Use a direct image if the source cannot be read as a canvas asset.
									if (!image && !(await canDisplayImage(cover, budget)))
										continue;
									if (budget.aborted) break;
									if (job.portrait)
										onRanking({ artistId: job.id, profile: { cover, name } });
									else onRanking({ songId: job.id, cover });
									if (image) onImage(cover, image);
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
}

async function canDisplayImage(source: string, budget: AbortSignal) {
	const signal = AbortSignal.any([budget, AbortSignal.timeout(2_000)]);
	if (signal.aborted) return;
	const image = new Image();
	image.referrerPolicy = "no-referrer";
	const stopped = Promise.withResolvers<boolean>();
	const stop = () => {
		image.removeAttribute("src");
		stopped.resolve(false);
	};
	signal.addEventListener("abort", stop, { once: true });
	try {
		image.src = source;
		return await Promise.race([
			image.decode().then(
				() => true,
				() => false,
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
	onImage: ArtworkImage,
	thumbnailSignal?: AbortSignal,
) {
	const pending = [...new Set(sources)];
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
					if (image && !request.aborted) onImage(source, image);
				}
			},
		),
	);
}

type WrappedCoverProps = {
	src: string;
	className?: string;
	selected?: boolean;
	highResolution?: boolean;
	loading?: "eager" | "lazy";
	fallback?: ReactNode;
	style?: CSSProperties;
};

export function WrappedCover(props: WrappedCoverProps) {
	const artwork = useContext(WrappedArtwork);
	const image = artwork?.get(props.src);
	if (image) {
		return (
			<img
				alt=""
				className={props.className}
				data-visible={props.selected}
				src={image.src}
				style={props.style}
			/>
		);
	}
	return (
		<WrappedCoverFallback
			{...props}
			key={`${props.src}:${props.highResolution}`}
		/>
	);
}

function WrappedCoverFallback({
	src,
	className,
	selected,
	highResolution = true,
	loading = "lazy",
	fallback,
	style,
}: WrappedCoverProps) {
	const [pixelRatio] = useState(() => globalThis.devicePixelRatio ?? 1);
	const [attempt, setAttempt] = useState(0);
	const [decoded, setDecoded] = useState<string>();
	const sizes = wrappedCoverSources(src, pixelRatio);
	const candidates = highResolution ? sizes : [...sizes.slice(-1), src];
	const urls = [
		...new Set(
			candidates.flatMap((source) => [
				artworkRequestUrl(source, highResolution ? 512 : 192),
				source,
			]),
		),
	];
	const url = urls[attempt];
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
			style={style}
		/>
	);
}
