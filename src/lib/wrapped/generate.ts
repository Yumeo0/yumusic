import type { WrappedListen, WrappedProgress } from "./history";
import {
	fillAlbumTitles,
	makeInsights,
	type WrappedMetadata,
} from "./insights";
import type { WrappedRange } from "./range";
import { makeRecap } from "./recap";
import { newSavedWrapped } from "./saved";
import type { WrappedSection } from "./sections";

export async function generateWrapped({
	username,
	token,
	range,
	sections,
	listens,
	metadata,
	progress,
	signal,
}: {
	username: string;
	token: string;
	range: WrappedRange;
	sections: WrappedSection[];
	listens: WrappedListen[];
	metadata: WrappedMetadata;
	progress: WrappedProgress;
	signal: AbortSignal;
}) {
	const reportListens = sections.includes("albums")
		? await fillAlbumTitles(listens, token, metadata, progress, signal)
		: listens;
	signal.throwIfAborted();
	progress("Calculating your listening recap…");
	const recap = makeRecap(reportListens, range, sections);
	const insights = await makeInsights(
		reportListens,
		recap,
		sections,
		token,
		metadata,
		progress,
		signal,
	);
	signal.throwIfAborted();
	return newSavedWrapped(username, range, sections, recap, insights);
}
