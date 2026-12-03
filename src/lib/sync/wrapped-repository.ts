import {
	adoptDeviceWraps,
	cacheCloudWrapped,
	cacheWrappedSummaries,
	listSavedWraps,
	markWrappedUploaded,
	readSavedWrapped,
} from "../wrapped/library";
import {
	readWrappedSnapshot,
	type SavedWrapped,
	type WrappedSummary,
} from "../wrapped/saved";
import { accountDataClient } from "./client";
import type { Database, Json } from "./database.types";

const SUMMARY_COLUMNS = "id,created_at,username,start_day,end_day,listen_count";
const PAGE_SIZE = 200;
type Row = Database["public"]["Tables"]["wrapped_reports"]["Row"];

function summary(row: Omit<Row, "user_id" | "report">): WrappedSummary {
	return {
		id: row.id,
		createdAt: new Date(row.created_at).toISOString(),
		username: row.username,
		from: row.start_day,
		through: row.end_day,
		total: row.listen_count,
	};
}

export async function openSavedWrapped(
	owner: string | null,
	id: string,
	signal: AbortSignal,
) {
	const cached = await readSavedWrapped(owner, id);
	signal.throwIfAborted();
	if (cached || !owner) return cached;
	const { data, error } = await accountDataClient(owner)
		.from("wrapped_reports")
		.select(`${SUMMARY_COLUMNS},report`)
		.eq("user_id", owner)
		.eq("id", id)
		.abortSignal(signal)
		.maybeSingle();
	signal.throwIfAborted();
	if (error) throw new Error(error.message);
	if (!data) return null;
	const report: SavedWrapped = {
		summary: summary(data),
		snapshot: readWrappedSnapshot(data.report),
	};
	// An offline quota failure should not prevent opening a downloaded report.
	await cacheCloudWrapped(owner, report).catch(() => undefined);
	return report;
}

export async function syncWrappedLibrary(
	owner: string,
	signal: AbortSignal,
): Promise<number> {
	signal.throwIfAborted();
	await adoptDeviceWraps(owner, signal);
	const client = accountDataClient(owner);
	for (const entry of await listSavedWraps(owner)) {
		signal.throwIfAborted();
		if (!entry.pending) continue;
		const report = await readSavedWrapped(owner, entry.id);
		if (!report) throw new Error("Could not read a saved Wrapped to sync it.");
		signal.throwIfAborted();
		const { error } = await client
			.from("wrapped_reports")
			.upsert(
				{
					user_id: owner,
					id: entry.id,
					created_at: entry.createdAt,
					username: entry.username,
					start_day: entry.from,
					end_day: entry.through,
					listen_count: entry.total,
					report: JSON.parse(JSON.stringify(report.snapshot)) as Json,
				},
				{ onConflict: "user_id,id", ignoreDuplicates: true },
			)
			.abortSignal(signal);
		signal.throwIfAborted();
		if (error) throw new Error(error.message);
		await markWrappedUploaded(owner, entry.id);
	}
	const entries: WrappedSummary[] = [];
	for (let offset = 0; ; offset += PAGE_SIZE) {
		signal.throwIfAborted();
		const { data, error } = await client
			.from("wrapped_reports")
			.select(SUMMARY_COLUMNS)
			.eq("user_id", owner)
			.order("id")
			.range(offset, offset + PAGE_SIZE - 1)
			.abortSignal(signal);
		signal.throwIfAborted();
		if (error) throw new Error(error.message);
		entries.push(...data.map(summary));
		if (data.length < PAGE_SIZE) break;
	}
	await cacheWrappedSummaries(owner, entries);
	return (await listSavedWraps(owner)).filter(({ pending }) => pending).length;
}
