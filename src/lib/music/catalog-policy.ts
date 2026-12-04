export const CATALOG_METADATA_VERSION = 3;
export const WRAPPED_ANALYZER = "harmonix-fold0-v1";
const CATALOG_RECORDING_RETRY_MS = 7 * 24 * 60 * 60_000;

export function shouldCheckCatalogMatch(checkedAt?: string | null): boolean {
	const checkedTime = checkedAt ? Date.parse(checkedAt) : Number.NaN;
	return (
		!Number.isFinite(checkedTime) ||
		Date.now() - checkedTime >= CATALOG_RECORDING_RETRY_MS
	);
}
