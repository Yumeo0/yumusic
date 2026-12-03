import { findCloudYearlyWrapped } from "../sync/wrapped-repository";
import { generateWrapped } from "./generate";
import { loadWrappedHistory } from "./history";
import { WrappedMetadata } from "./insights";
import { listSavedWraps, saveWrapped } from "./library";
import { eligibleWrappedYear, wrappedRange } from "./range";
import { hasYearlyWrapped, yearlyWrappedId } from "./saved";
import { DEFAULT_WRAPPED_SECTIONS } from "./sections";

export async function ensureYearlyWrapped(
	owner: string | null,
	username: string,
	token: string,
	now: Date,
	signal: AbortSignal,
) {
	const year = eligibleWrappedYear(now);
	const entries = await listSavedWraps(owner);
	signal.throwIfAborted();
	if (hasYearlyWrapped(entries, username, year)) return true;
	if (owner && (await findCloudYearlyWrapped(owner, username, year, signal)))
		return true;
	const preset = year === now.getFullYear() ? "year" : String(year);
	const range = wrappedRange(preset, "", "", now);
	if (!range) return false;
	const progress = () => undefined;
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
		username,
		token,
		range,
		sections: DEFAULT_WRAPPED_SECTIONS,
		listens,
		metadata: new WrappedMetadata(),
		progress,
		signal,
	});
	report.summary.id = await yearlyWrappedId(username, year);
	signal.throwIfAborted();
	await saveWrapped(owner, report, { year, signal });
	return true;
}
