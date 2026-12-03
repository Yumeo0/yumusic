const archiveThumbnail =
	/^(https:\/\/coverartarchive\.org\/release\/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\/(?:front|\d+))-(?:250|500|1200)\.jpg$/i;

export function wrappedCoverSources(
	cover: string,
	pixelRatio: number,
): string[] {
	const prefix = cover.match(archiveThumbnail)?.[1];
	if (!prefix) return [cover];
	const sizes = pixelRatio > 1 ? [1200, 500, 250] : [500, 250];
	return sizes.map((size) => `${prefix}-${size}.jpg`);
}
