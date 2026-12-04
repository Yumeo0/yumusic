import { findCloudYearlyWrapped } from "../sync/wrapped-repository";
import { generateWrapped } from "./generate";
import { loadWrappedHistory, type WrappedProgress } from "./history";
import { WrappedMetadata } from "./insights";
import { listSavedWraps, saveWrapped } from "./library";
import { eligibleWrappedYear, wrappedRange } from "./range";
import { yearlyWrappedId } from "./saved";
import { WRAPPED_SECTIONS } from "./sections";

export async function ensureYearlyWrapped(
	owner: string | null,
	username: string,
	token: string,
	now: Date,
	signal: AbortSignal,
	onProgress?: (id: string, detail: string) => void,
) {
	const year = eligibleWrappedYear(now);
	const id = await yearlyWrappedId(username, year);
	const entries = await listSavedWraps(owner);
	signal.throwIfAborted();
	if (entries.some((entry) => entry.id === id)) return true;
	if (owner && (await findCloudYearlyWrapped(owner, id, signal))) return true;
	const preset = year === now.getFullYear() ? "year" : String(year);
	const range = wrappedRange(preset, "", "", now);
	if (!range) return false;
	const progress: WrappedProgress = (detail) => onProgress?.(id, detail);
	progress("Loading your listening history…");
	const listens = await loadWrappedHistory(
		username,
		token,
		range,
		progress,
		signal,
	);
	signal.throwIfAborted();
	if (!listens.length) return false;
	const report = await generateWrapped({
		owner,
		username,
		token,
		range,
		sections: WRAPPED_SECTIONS.map(({ id }) => id),
		listens,
		metadata: new WrappedMetadata(),
		progress,
		signal,
	});
	report.summary.id = id;
	progress("Saving your Wrapped…");
	await saveWrapped(owner, report, signal);
	return true;
}
