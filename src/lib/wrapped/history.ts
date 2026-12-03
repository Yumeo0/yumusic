import { Unzip, type UnzipFile, UnzipInflate } from "fflate";
import {
	ListenBrainzError,
	listenBrainzRequest,
	waitForListenBrainz,
} from "../services/listenbrainz-api";
import { findYouTubeLink } from "../youtube/entity-links";
import type { WrappedRange } from "./range";

interface Credits {
	artist_mbids?: string[];
	artist_names?: string[];
	recording_mbid?: string;
	release_mbid?: string;
	release_group_mbid?: string;
	origin_url?: string;
}

interface Mapping extends Credits {
	recording_name?: string;
	artists?: { artist_mbid: string; artist_credit_name: string }[];
	caa_id?: number;
	caa_release_mbid?: string;
	url_rels?: { url?: string }[];
}

interface ListenRecord {
	listened_at: number;
	recording_msid?: string;
	track_metadata?: {
		artist_name?: string;
		track_name?: string;
		release_name?: string;
		additional_info?: Credits;
		mbid_mapping?: Mapping | null;
	};
}

export interface WrappedListen {
	at: number;
	title: string;
	trackName: string;
	credit: string;
	artists: { name: string; mbid?: string }[];
	recording?: string;
	videoId?: string;
	album?: string;
	release?: string;
	group?: string;
	cover?: string;
}

export type WrappedProgress = (message: string) => void;

const PAGE_SIZE = 1_000;
const MAX_PAGES = 10;

export function mbid(value: unknown): string | undefined {
	return typeof value === "string" &&
		/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)
		? value.toLowerCase()
		: undefined;
}

function name(value: unknown): string | undefined {
	return typeof value === "string" ? value.trim() || undefined : undefined;
}

export function coverUrl(release: unknown, image: unknown): string | undefined {
	const id = mbid(release);
	return id &&
		typeof image === "number" &&
		Number.isSafeInteger(image) &&
		image > 0
		? `https://coverartarchive.org/release/${id}/${image}-250.jpg`
		: undefined;
}

function normalize(row: ListenRecord): WrappedListen {
	const track = row.track_metadata;
	const mapped = track?.mbid_mapping;
	const submitted = track?.additional_info;
	const origin = name(submitted?.origin_url);
	const source = origin ? findYouTubeLink(origin) : undefined;
	const linkedVideo =
		source?.kind === "video"
			? source
			: (Array.isArray(mapped?.url_rels) ? mapped.url_rels : [])
					.map((link) => findYouTubeLink(name(link?.url) ?? ""))
					.find((link) => link?.kind === "video");
	const trackName = name(track?.track_name) ?? "";
	const credit = name(track?.artist_name) ?? "";
	const artists: WrappedListen["artists"] = [];
	if (Array.isArray(mapped?.artists)) {
		for (const artist of mapped.artists) {
			const label = name(artist?.artist_credit_name);
			if (label) artists.push({ name: label, mbid: mbid(artist.artist_mbid) });
		}
	}
	if (artists.length === 0) {
		const ids = mapped?.artist_mbids ?? submitted?.artist_mbids ?? [];
		const names = submitted?.artist_names;
		if (Array.isArray(names) && names.length === ids.length) {
			for (const [index, label] of names.entries()) {
				const cleaned = name(label);
				if (cleaned) artists.push({ name: cleaned, mbid: mbid(ids[index]) });
			}
		}
		if (artists.length === 0 && credit)
			artists.push({
				name: credit,
				mbid: ids.length === 1 ? mbid(ids[0]) : undefined,
			});
	}
	return {
		at: row.listened_at,
		title: name(mapped?.recording_name) ?? trackName,
		trackName,
		credit,
		artists,
		recording: mbid(mapped?.recording_mbid) ?? mbid(submitted?.recording_mbid),
		videoId: linkedVideo?.kind === "video" ? linkedVideo.id : undefined,
		album: name(track?.release_name),
		release: mbid(submitted?.release_mbid) ?? mbid(mapped?.release_mbid),
		group:
			mbid(submitted?.release_group_mbid) ?? mbid(mapped?.release_group_mbid),
		cover: coverUrl(mapped?.caa_release_mbid, mapped?.caa_id),
	};
}

function collector(range: WrappedRange) {
	const listens: WrappedListen[] = [];
	const seen = new Set<string>();
	return {
		listens,
		add(row: ListenRecord) {
			const at = row?.listened_at;
			if (!Number.isFinite(at))
				throw new Error(
					"ListenBrainz returned an unreadable listen. Try generating the report again.",
				);
			if (at >= range.end || (range.start !== null && at < range.start)) return;
			const track = row.track_metadata;
			const identity =
				row.recording_msid ||
				JSON.stringify([
					track?.artist_name,
					track?.track_name,
					track?.release_name,
					track?.additional_info?.recording_mbid,
				]);
			const key = `${at}:${identity}`;
			if (seen.has(key)) return;
			seen.add(key);
			listens.push(normalize(row));
		},
	};
}

async function loadPages(
	user: string,
	token: string,
	range: WrappedRange,
	progress: WrappedProgress,
	signal: AbortSignal,
	history = collector(range),
): Promise<WrappedListen[] | null> {
	let cursor = range.end;
	for (let page = 0; page < MAX_PAGES; page++) {
		const response = await listenBrainzRequest(
			`/user/${encodeURIComponent(user)}/listens?count=${PAGE_SIZE}&max_ts=${cursor}`,
			token,
			signal,
		);
		const data = (await response.json()) as {
			payload?: { listens?: ListenRecord[] };
		};
		const rows = data.payload?.listens;
		if (!Array.isArray(rows))
			throw new Error(
				"ListenBrainz returned unreadable history. Try generating the report again.",
			);
		const boundary = rows.at(-1)?.listened_at;
		if (!rows.length) return history.listens;
		if (typeof boundary !== "number" || !Number.isFinite(boundary))
			throw new Error(
				"ListenBrainz returned unreadable history. Try generating the report again.",
			);
		if (
			rows.length < PAGE_SIZE ||
			(range.start !== null && boundary < range.start)
		) {
			for (const row of rows) {
				if (range.start === null || row.listened_at >= range.start)
					history.add(row);
			}
			return history.listens;
		}
		// The cursor is exclusive. Read the oldest second again so a full page
		// never cuts a group of distinct listens at that same timestamp in half.
		const next = Math.floor(boundary) + 1;
		if (!Number.isFinite(next) || next >= cursor) return null;
		for (const row of rows) if (row.listened_at >= next) history.add(row);
		cursor = next;
		progress(`Loaded ${history.listens.length.toLocaleString()} listens…`);
	}
	return null;
}

interface ExportJob {
	export_id: number;
	status: "waiting" | "in_progress" | "completed" | "failed";
	created: string;
	available_until: string | null;
	start_time: number | null;
	end_time: number | null;
}

const isPending = ({ status }: ExportJob) =>
	status === "waiting" || status === "in_progress";

function usableExport(job: ExportJob, range: WrappedRange): boolean {
	if (
		job.start_time != null &&
		(range.start === null || job.start_time > range.start)
	)
		return false;
	if (job.end_time != null && job.end_time < range.end - 1) {
		// A recent in-progress report may have been started before leaving the
		// page. Only reuse it if its snapshot is still fresh enough to display.
		if (range.end - 1 - job.end_time > 900) return false;
	}
	const created = Date.parse(job.created);
	if (job.end_time == null && Date.now() - created > 900_000) return false;
	return (
		isPending(job) ||
		(job.status === "completed" &&
			Date.parse(job.available_until ?? "") > Date.now())
	);
}

async function loadExport(
	user: string,
	token: string,
	range: WrappedRange,
	progress: WrappedProgress,
	signal: AbortSignal,
): Promise<WrappedListen[]> {
	const list = async () =>
		(await (
			await listenBrainzRequest("/export/list", token, signal)
		).json()) as ExportJob[];
	const existing = await list();
	let job = existing.find((item) => usableExport(item, range));
	if (!job) {
		try {
			const response = await listenBrainzRequest(
				"/export/",
				token,
				signal,
				{
					...(range.start === null ? {} : { start_time: range.start }),
					end_time: range.end - 1,
				},
				false,
			);
			job = (await response.json()) as ExportJob;
		} catch (error) {
			signal.throwIfAborted();
			// The server may have queued the job even if the request was interrupted.
			const updated = await list();
			job = updated.find((item) => usableExport(item, range));
			if (!job && updated.some(isPending)) {
				throw new Error(
					"ListenBrainz is preparing another export. Try this range again after that export finishes.",
				);
			}
			if (!job) throw error;
		}
	}
	const exportId = job.export_id;
	if (!Number.isSafeInteger(exportId) || exportId <= 0)
		throw new Error("ListenBrainz did not return a valid export ID.");
	while (isPending(job)) {
		progress(
			job.status === "waiting"
				? "Waiting for ListenBrainz to start your export…"
				: "ListenBrainz is preparing your export…",
		);
		await waitForListenBrainz(5_000, signal);
		job = (await (
			await listenBrainzRequest(`/export/${exportId}`, token, signal)
		).json()) as ExportJob;
	}
	if (job.status !== "completed")
		throw new Error(
			"ListenBrainz could not prepare the export. Try generating the report again.",
		);
	progress("Downloading and reading your listening history…");
	const response = await listenBrainzRequest(
		`/export/${exportId}/download`,
		token,
		signal,
	);
	// An export may be reused after a reload. Fill the intervening minutes
	// using recent listens, and deduplicate any overlap with the archive.
	const history = collector(range);
	await readArchive(response, user, history.add, signal);
	const archiveEnd = job.end_time ?? Math.floor(Date.parse(job.created) / 1000);
	if (archiveEnd < range.end - 1) {
		const tail = await loadPages(
			user,
			token,
			{ ...range, start: Math.max(range.start ?? 0, archiveEnd + 1) },
			progress,
			signal,
			history,
		);
		if (!tail)
			throw new Error(
				"Too many listens arrived after the export. Try generating the report again.",
			);
	}
	return history.listens;
}

async function readArchive(
	response: Response,
	user: string,
	add: (record: ListenRecord) => void,
	signal: AbortSignal,
) {
	const reader = response.body?.getReader();
	if (!reader) throw new Error("ListenBrainz returned an empty export.");
	let verified = false;
	let openFiles = 0;
	const unzip = new Unzip((file: UnzipFile) => {
		const identity = file.name === "user.json";
		if (!identity && !/^listens\/\d{4}\/\d{1,2}\.jsonl$/.test(file.name))
			return;
		openFiles++;
		const decoder = new TextDecoder("utf-8", { fatal: true });
		let pending = "";
		file.ondata = (error, data, final) => {
			if (error) throw error;
			pending += decoder.decode(data, { stream: !final });
			if (identity) {
				if (final) {
					const account = JSON.parse(pending) as {
						user_name?: string;
						username?: string;
						musicbrainz_id?: string;
					};
					verified =
						(account.user_name ??
							account.username ??
							account.musicbrainz_id) === user;
				}
			} else {
				const lines = pending.split("\n");
				pending = final ? "" : (lines.pop() ?? "");
				for (const line of lines)
					if (line.trim()) add(JSON.parse(line) as ListenRecord);
			}
			if (final) openFiles--;
		};
		file.start();
	});
	unzip.register(UnzipInflate);
	try {
		for (;;) {
			signal.throwIfAborted();
			const { done, value } = await reader.read();
			if (done) break;
			// Bound synchronous decoding work even if the native transport hands
			// the entire compressed archive to the WebView in one chunk.
			for (let offset = 0; offset < value.length; offset += 256 * 1024) {
				unzip.push(value.subarray(offset, offset + 256 * 1024));
				await waitForListenBrainz(0, signal);
			}
		}
		unzip.push(new Uint8Array(), true);
		if (!verified || openFiles !== 0) throw new Error("Incomplete archive");
	} catch {
		signal.throwIfAborted();
		throw new Error(
			"The listening history export was incomplete or unreadable. Try generating the report again.",
		);
	} finally {
		await reader.cancel().catch(() => undefined);
	}
}

export async function loadWrappedHistory(
	user: string,
	token: string,
	range: WrappedRange,
	progress: WrappedProgress,
	signal: AbortSignal,
): Promise<WrappedListen[]> {
	progress("Loading your ListenBrainz history…");
	// The lifetime count only estimates the size of an all-time report. For
	// bounded ranges, try the actual date window before queuing an export.
	let accountCount = 0;
	if (range.start === null) {
		const response = await listenBrainzRequest(
			`/user/${encodeURIComponent(user)}/listen-count`,
			token,
			signal,
		);
		const { payload } = (await response.json()) as {
			payload?: { count?: number };
		};
		accountCount = payload?.count ?? 0;
	}
	if (accountCount < PAGE_SIZE * MAX_PAGES) {
		const history = await loadPages(user, token, range, progress, signal);
		if (history) return history;
	}
	try {
		return await loadExport(user, token, range, progress, signal);
	} catch (error) {
		if (error instanceof ListenBrainzError && error.status === 404) {
			throw new Error(
				"The ListenBrainz export is unavailable. Try again to reload the export status.",
			);
		}
		throw error;
	}
}
