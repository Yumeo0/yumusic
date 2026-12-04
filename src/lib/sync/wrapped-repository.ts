import type { WrappedProgress } from "../wrapped/history";
import {
	adoptDeviceWraps,
	cacheCloudWrapped,
	cacheWrappedSummaries,
	listSavedWraps,
	markWrappedUploaded,
	readSavedWrapped,
	removeSavedWrapped,
} from "../wrapped/library";
import {
	isCustomWrappedId,
	readWrappedSnapshot,
	type SavedWrapped,
	type WrappedSummary,
} from "../wrapped/saved";
import { accountDataClient } from "./client";
import type { Database, Json } from "./database.types";

const SUMMARY_COLUMNS =
	"id,created_at,username,start_day,end_day,listen_count,deleted";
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
	progress?: WrappedProgress,
) {
	progress?.("Reading the saved report…");
	const cached = await readSavedWrapped(owner, id);
	signal.throwIfAborted();
	if (cached || !owner) return cached;
	progress?.("Downloading the saved report from Supabase…");
	const report = await readCloudWrapped(owner, id, signal);
	if (report === "deleted") {
		await removeSavedWrapped(owner, id);
		return null;
	}
	// An offline quota failure should not prevent opening a downloaded report.
	if (
		report &&
		(await cacheCloudWrapped(owner, report).catch(() => undefined)) === false
	)
		return readSavedWrapped(owner, id);
	return report;
}

async function readCloudWrapped(
	owner: string,
	id: string,
	signal: AbortSignal,
) {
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
	if (data.deleted) return "deleted" as const;
	const snapshot = readWrappedSnapshot(data.report);
	return {
		summary: summary(data),
		snapshot,
	} satisfies SavedWrapped;
}

export async function findCloudYearlyWrapped(
	owner: string,
	id: string,
	signal: AbortSignal,
) {
	const { data, error } = await accountDataClient(owner)
		.from("wrapped_reports")
		.select(SUMMARY_COLUMNS)
		.eq("user_id", owner)
		.eq("id", id)
		.eq("deleted", false)
		.abortSignal(signal)
		.maybeSingle();
	signal.throwIfAborted();
	if (error) throw new Error(error.message);
	if (!data) return false;
	await cacheWrappedSummaries(owner, [summary(data)]);
	return true;
}

export async function deleteCustomWrapped(owner: string | null, id: string) {
	if (!isCustomWrappedId(id))
		throw new Error("Only custom Wraps can be deleted.");
	if (owner) {
		const { error } = await accountDataClient(owner).rpc(
			"delete_custom_wrapped",
			{
				wrapped_id: id,
			},
		);
		if (error) throw new Error(error.message);
	}
	await removeSavedWrapped(owner, id);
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
		if (!report) continue; // It may have been deleted after reading the library.
		signal.throwIfAborted();
		const { data, error } = await client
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
			.select("id")
			.abortSignal(signal);
		signal.throwIfAborted();
		if (error) throw new Error(error.message);
		if (data.length) {
			await markWrappedUploaded(owner, entry.id);
		} else {
			// An existing snapshot or deletion takes precedence over a delayed upload.
			const existing = await readCloudWrapped(owner, entry.id, signal);
			if (existing === "deleted") await removeSavedWrapped(owner, entry.id);
			else if (existing) await cacheCloudWrapped(owner, existing);
			else throw new Error("Could not read the synced Wrapped.");
		}
	}
	const entries: WrappedSummary[] = [];
	const deletedIds: string[] = [];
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
		for (const row of data) {
			if (row.deleted) deletedIds.push(row.id);
			else entries.push(summary(row));
		}
		if (data.length < PAGE_SIZE) break;
	}
	await cacheWrappedSummaries(owner, entries, deletedIds);
	return (await listSavedWraps(owner)).filter(({ pending }) => pending).length;
}
