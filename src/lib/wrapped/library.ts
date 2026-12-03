import { notifySyncChange } from "../sync/events";
import {
	hasYearlyWrapped,
	type SavedWrapped,
	type WrappedSnapshot,
	type WrappedSummary,
} from "./saved";

const GUEST = "device";
const SUMMARIES = "summaries";
const REPORTS = "reports";
export const WRAPPED_LIBRARY_CHANGED = "yumusic:wrapped-library-changed";

type Entry = WrappedSummary & { scope: string; pending: boolean };

function changed() {
	window.dispatchEvent(new Event(WRAPPED_LIBRARY_CHANGED));
}

function request<T>(operation: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		operation.onsuccess = () => resolve(operation.result);
		operation.onerror = () => reject(operation.error);
	});
}

async function library<T>(
	mode: IDBTransactionMode,
	work: (summaries: IDBObjectStore, reports: IDBObjectStore) => Promise<T>,
) {
	const open = indexedDB.open("yumusic:wrapped", 1);
	open.onupgradeneeded = () => {
		open.result
			.createObjectStore(SUMMARIES, { keyPath: ["scope", "id"] })
			.createIndex("scope", "scope");
		open.result.createObjectStore(REPORTS);
	};
	const db = await request(open);
	try {
		const tx = db.transaction([SUMMARIES, REPORTS], mode);
		const done = new Promise<void>((resolve, reject) => {
			tx.oncomplete = () => resolve();
			tx.onabort = () =>
				reject(tx.error ?? new Error("Could not update saved Wraps."));
		});
		try {
			const [value] = await Promise.all([
				work(tx.objectStore(SUMMARIES), tx.objectStore(REPORTS)),
				done,
			]);
			return value;
		} catch (error) {
			try {
				tx.abort();
			} catch {
				/* The transaction may have already ended. */
			}
			throw error;
		}
	} finally {
		db.close();
	}
}

export function listSavedWraps(owner: string | null): Promise<Entry[]> {
	return library("readonly", async (summaries) => {
		const entries: Entry[] = await request(
			summaries.index("scope").getAll(owner ?? GUEST),
		);
		return entries.sort(
			(a, b) =>
				b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
		);
	});
}

export function readSavedWrapped(
	owner: string | null,
	id: string,
): Promise<SavedWrapped | null> {
	return library("readonly", async (summaries, reports) => {
		const key = [owner ?? GUEST, id];
		const [summary, snapshot]: [
			Entry | undefined,
			WrappedSnapshot | undefined,
		] = await Promise.all([
			request(summaries.get(key)),
			request(reports.get(key)),
		]);
		return summary && snapshot ? { summary, snapshot } : null;
	});
}

async function writeReport(
	owner: string | null,
	report: SavedWrapped,
	pending: boolean,
	yearly?: { year: number; signal: AbortSignal },
) {
	const scope = owner ?? GUEST;
	const saved = await library("readwrite", async (summaries, reports) => {
		if (yearly) {
			const entries: Entry[] = await request(
				summaries.index("scope").getAll(scope),
			);
			yearly.signal.throwIfAborted();
			if (hasYearlyWrapped(entries, report.summary.username, yearly.year))
				return false;
		}
		await Promise.all([
			request(
				summaries.put({ ...report.summary, scope, pending } satisfies Entry),
			),
			request(reports.put(report.snapshot, [scope, report.summary.id])),
		]);
		return true;
	});
	if (saved) changed();
	return saved;
}

export async function saveWrapped(
	owner: string | null,
	report: SavedWrapped,
	yearly?: { year: number; signal: AbortSignal },
) {
	if (await writeReport(owner, report, owner !== null, yearly))
		notifySyncChange();
}

export function cacheCloudWrapped(owner: string, report: SavedWrapped) {
	return writeReport(owner, report, false);
}

/** Move device-only reports once, so subsequent accounts never inherit them. */
export async function adoptDeviceWraps(owner: string, signal: AbortSignal) {
	const added = await library("readwrite", async (summaries, reports) => {
		const entries: Entry[] = await request(
			summaries.index("scope").getAll(GUEST),
		);
		signal.throwIfAborted();
		for (const entry of entries) {
			const source = [GUEST, entry.id];
			const target = [owner, entry.id];
			const existing = await request(summaries.getKey(target));
			signal.throwIfAborted();
			if (!existing) {
				const snapshot = await request(reports.get(source));
				signal.throwIfAborted();
				await Promise.all([
					request(
						summaries.put({
							...entry,
							scope: owner,
							pending: true,
						} satisfies Entry),
					),
					request(reports.put(snapshot, target)),
				]);
			}
			await Promise.all([
				request(summaries.delete(source)),
				request(reports.delete(source)),
			]);
		}
		return entries.length;
	});
	if (added) changed();
}

export async function markWrappedUploaded(owner: string, id: string) {
	await library("readwrite", async (summaries) => {
		const entry: Entry | undefined = await request(summaries.get([owner, id]));
		if (entry?.pending)
			await request(summaries.put({ ...entry, pending: false }));
	});
	changed();
}

export async function cacheWrappedSummaries(
	owner: string,
	remote: WrappedSummary[],
) {
	const added = await library("readwrite", async (summaries) => {
		const entries: Entry[] = await request(
			summaries.index("scope").getAll(owner),
		);
		const existing = new Set(entries.map(({ id }) => id));
		const missing = remote.filter(({ id }) => !existing.has(id));
		await Promise.all(
			missing.map((entry) =>
				request(
					summaries.put({
						...entry,
						scope: owner,
						pending: false,
					} satisfies Entry),
				),
			),
		);
		return missing.length;
	});
	if (added) changed();
}
