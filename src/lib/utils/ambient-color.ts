export const DEFAULT_AMBIENT_COLOR = "rgb(255, 19, 74)";
export type ArtworkColor = readonly [number, number, number];

interface ColorGroup {
	weight: number;
	r: number;
	g: number;
	b: number;
}

/** Keep the selected hue readable against the app's dark background. */
function boostColor(r: number, g: number, b: number): string {
	const max = Math.max(r, g, b) || 1;
	const min = Math.min(r, g, b);
	const sat = (max - min) / max;
	const scale = Math.min(205 / max, 2.6);
	let nr = Math.round(Math.min(255, r * scale));
	let ng = Math.round(Math.min(255, g * scale));
	let nb = Math.round(Math.min(255, b * scale));
	const lum = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
	if (lum < 80) {
		const lift = Math.min(80 / Math.max(lum, 1), 1.8);
		nr = Math.round(Math.min(255, nr * lift + 12));
		ng = Math.round(Math.min(255, ng * lift + 12));
		nb = Math.round(Math.min(255, nb * lift + 12));
	}
	// Preserve the existing warm treatment for neutral artwork.
	if (sat < 0.18) {
		nr = Math.round(nr * 0.92 + 24);
		ng = Math.round(ng * 0.8 + 18);
		nb = Math.round(nb * 0.45 + 8);
	}
	return `rgb(${nr}, ${ng}, ${nb})`;
}

function colorHue(r: number, g: number, b: number, max: number, delta: number) {
	const hue =
		max === r
			? (g - b) / delta
			: max === g
				? (b - r) / delta + 2
				: (r - g) / delta + 4;
	return ((hue + 6) % 6) * 60;
}

/** Group nearby hues, weighted by coverage, saturation and opacity. */
function sampleArtwork(pixels: ArrayLike<number>) {
	const groups: ColorGroup[] = Array.from({ length: 24 }, () => ({
		weight: 0,
		r: 0,
		g: 0,
		b: 0,
	}));
	const neutral: ColorGroup = { weight: 0, r: 0, g: 0, b: 0 };
	let visible = false;
	for (let i = 0; i + 3 < pixels.length; i += 4) {
		const r = pixels[i];
		const g = pixels[i + 1];
		const b = pixels[i + 2];
		const alpha = pixels[i + 3] / 255;
		const max = Math.max(r, g, b);
		const delta = max - Math.min(r, g, b);
		// Ignore transparent pixels and near-black backgrounds/baked-in bars.
		if (alpha === 0) continue;
		visible = true;
		if (max < 32) continue;
		const brightness = max / 255;
		const neutralWeight = alpha * brightness;
		neutral.weight += neutralWeight;
		neutral.r += r * neutralWeight;
		neutral.g += g * neutralWeight;
		neutral.b += b * neutralWeight;
		const saturation = delta / max;
		if (saturation < 0.18) continue;
		const hue = colorHue(r, g, b, max, delta);
		const index = Math.round(hue / 15) % groups.length;
		const weight = alpha * saturation * (0.5 + brightness * 0.5);
		const group = groups[index];
		group.weight += weight;
		group.r += r * weight;
		group.g += g * weight;
		group.b += b * weight;
	}

	// Smooth neighboring families around the hue wheel, including the red seam.
	const ranked = groups.map((_, i) => {
		const combined: ColorGroup = { weight: 0, r: 0, g: 0, b: 0 };
		for (const offset of [-1, 0, 1]) {
			const group = groups[(i + offset + groups.length) % groups.length];
			const factor = offset === 0 ? 1 : 0.5;
			combined.weight += group.weight * factor;
			combined.r += group.r * factor;
			combined.g += group.g * factor;
			combined.b += group.b * factor;
		}
		return combined;
	});
	return { ranked, neutral, visible };
}

function averageColor({ r, g, b, weight }: ColorGroup): ArtworkColor {
	return [r / weight, g / weight, b / weight];
}

export function dominantAccentColor(pixels: ArrayLike<number>): string {
	const { ranked, neutral } = sampleArtwork(pixels);
	const best = ranked.reduce((a, b) => (b.weight > a.weight ? b : a));
	const selected = best.weight ? best : neutral;
	return selected.weight
		? boostColor(...averageColor(selected))
		: DEFAULT_AMBIENT_COLOR;
}

export function distinctArtworkColors(colors: readonly ArtworkColor[]) {
	const distinct: ArtworkColor[] = [];
	const hues: (number | null)[] = [];
	for (const color of colors) {
		const max = Math.max(...color);
		const delta = max - Math.min(...color);
		const hue =
			delta < max * 0.18 || !delta ? null : colorHue(...color, max, delta);
		if (
			hues.some((other) => {
				if (other === null || hue === null) return other === hue;
				const distance = Math.abs(other - hue);
				return Math.min(distance, 360 - distance) < 45;
			})
		)
			continue;
		distinct.push(color);
		hues.push(hue);
	}
	return distinct;
}

export function artworkAccentColors(pixels: ArrayLike<number>): ArtworkColor[] {
	const { ranked, neutral, visible } = sampleArtwork(pixels);
	ranked.sort((a, b) => b.weight - a.weight);
	const score = ranked[0].weight;
	if (score) {
		return distinctArtworkColors(
			ranked.filter(({ weight }) => weight >= score * 0.14).map(averageColor),
		);
	}
	if (neutral.weight) return [averageColor(neutral)];
	return visible ? [[0, 0, 0]] : [];
}
