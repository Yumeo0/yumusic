import type { CSSProperties } from "react";
import {
	type ArtworkColor,
	artworkAccentColors,
	distinctArtworkColors,
} from "../utils/ambient-color";

export type WrappedArtworkColors = ReadonlyMap<string, readonly ArtworkColor[]>;

export function wrappedCoverColor(
	colors: WrappedArtworkColors,
	...sources: (string | undefined)[]
) {
	for (const source of sources) {
		const color = source && colors.get(source)?.[0];
		if (color) return color;
	}
}

export function readWrappedCoverColors(image: HTMLImageElement) {
	const size = 40;
	const canvas = document.createElement("canvas");
	canvas.width = size;
	canvas.height = size;
	const context = canvas.getContext("2d");
	const { naturalWidth: width, naturalHeight: height } = image;
	const crop = Math.min(width, height);
	if (!context || !crop) return [];
	try {
		context.drawImage(
			image,
			(width - crop) / 2,
			(height - crop) / 2,
			crop,
			crop,
			0,
			0,
			size,
			size,
		);
		return artworkAccentColors(context.getImageData(0, 0, size, size).data);
	} catch {
		return [];
	}
}

const rgb = (color: ArtworkColor) => `rgb(${color.map(Math.round).join(", ")})`;

export function wrappedArtworkTheme(color: ArtworkColor | undefined) {
	return (
		color && {
			"data-artwork-theme": true,
			style: { "--story-cover-color": rgb(color) } as CSSProperties,
		}
	);
}

interface RecapColorway {
	label: string;
	ink: string;
	paper: string;
	soft: string;
	muted: string;
	rule: string;
	hero: string;
	heroText: string;
	heroDetail: string;
	highlight: string;
}

function mix(base: ArtworkColor, color: ArtworkColor, amount: number) {
	return rgb([
		base[0] + (color[0] - base[0]) * amount,
		base[1] + (color[1] - base[1]) * amount,
		base[2] + (color[2] - base[2]) * amount,
	]);
}

const fallbackRecapColorway: RecapColorway = {
	label: "Default colorway",
	ink: "#342046",
	paper: "#fff1dc",
	soft: "#e0c3f6",
	muted: "#6e4a77",
	rule: "#dbbfd4",
	hero: "#342046",
	heroText: "#fff1dc",
	heroDetail: "#e0c3f6",
	highlight: "#ffb39e",
};

function recapColorway(
	color: ArtworkColor,
	label: string,
	light = false,
): RecapColorway {
	const ink = mix([20, 19, 28], color, 0.26);
	const paper = mix([255, 249, 242], color, 0.08);
	const soft = mix([243, 241, 238], color, 0.27);
	const muted = mix([50, 49, 56], color, 0.24);
	return {
		label,
		ink,
		paper,
		soft,
		muted,
		rule: mix([237, 232, 229], color, 0.24),
		hero: light ? soft : ink,
		heroText: light ? ink : paper,
		heroDetail: light ? muted : soft,
		highlight: light
			? mix([25, 23, 31], color, 0.33)
			: mix([255, 250, 235], color, 0.39),
	};
}

export function wrappedRecapColorways(
	covers: readonly (readonly ArtworkColor[])[],
) {
	const primary = covers.flatMap((colors) => colors.slice(0, 1));
	const accents = covers.flatMap((colors) => colors.slice(1));
	const colors = distinctArtworkColors([...primary, ...accents]).slice(0, 3);
	if (!colors.length) return [fallbackRecapColorway];
	const colorways = colors.map((color, index) =>
		recapColorway(color, `Artwork colorway ${index + 1}`, index === 1),
	);
	if (colors.length === 1)
		colorways.push(recapColorway(colors[0], "Light artwork colorway", true));
	return colorways;
}
