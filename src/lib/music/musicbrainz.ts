export function mbid(value: unknown): string | undefined {
	return typeof value === "string" &&
		/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)
		? value.toLowerCase()
		: undefined;
}
