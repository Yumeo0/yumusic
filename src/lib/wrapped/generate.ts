import { analyzeWrappedSoundtrack } from "./analyze-soundtrack";
import type { WrappedListen, WrappedProgress } from "./history";
import {
	fillAlbumTitles,
	fillListeningTime,
	makeInsights,
	type WrappedMetadata,
} from "./insights";
import type { WrappedRange } from "./range";
import { fillWrappedArtistProfiles } from "./ranking-artwork";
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
	owner = null,
}: {
	username: string;
	token: string;
	range: WrappedRange;
	sections: WrappedSection[];
	listens: WrappedListen[];
	metadata: WrappedMetadata;
	progress: WrappedProgress;
	signal: AbortSignal;
	owner?: string | null;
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
	const timedRecap = await fillListeningTime(
		recap,
		token,
		metadata,
		progress,
		signal,
		{ listens: reportListens, range, sections },
	);
	signal.throwIfAborted();
	const profiles =
		sections.includes("artists") && timedRecap.artists.length
			? fillWrappedArtistProfiles(timedRecap, signal)
			: undefined;
	// Audio analysis may finish after a cancellation reaches the portrait lookup.
	void profiles?.catch(() => undefined);
	const soundtrack = await analyzeWrappedSoundtrack(
		{ range, sections, recap: timedRecap, insights },
		username,
		reportListens,
		owner,
		progress,
		signal,
	);
	if (profiles) progress("Preparing artist names and profile images…");
	const readyRecap = profiles ? await profiles : timedRecap;
	signal.throwIfAborted();
	return newSavedWrapped(
		username,
		range,
		sections,
		readyRecap,
		insights,
		soundtrack,
	);
}
