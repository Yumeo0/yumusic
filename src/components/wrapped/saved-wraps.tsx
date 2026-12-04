import { AlertDialog } from "@base-ui/react/alert-dialog";
import {
	ArrowUpRight,
	ChartNoAxesColumn,
	Disc3,
	LoaderCircle,
	Pencil,
	Trash2,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Button, buttonVariants } from "@/components/ui/button";
import {
	deleteCustomWrapped,
	openSavedWrapped,
} from "@/lib/sync/wrapped-repository";
import type { ArtworkColor } from "@/lib/utils/ambient-color";
import { wrappedSummaryCovers } from "@/lib/wrapped/artwork";
import {
	readWrappedCoverColors,
	wrappedArtworkTheme,
} from "@/lib/wrapped/colors";
import {
	listSavedWraps,
	readSavedWrapped,
	WRAPPED_LIBRARY_CHANGED,
} from "@/lib/wrapped/library";
import { type WrappedRarity, wrappedRarity } from "@/lib/wrapped/rarity";
import {
	isAutomaticWrapped,
	isCustomWrappedId,
	isWrappedId,
	type SavedWrapped,
	wrappedYear,
} from "@/lib/wrapped/saved";
import { useYearlyWrappedProgress } from "@/lib/wrapped/yearly-progress";
import { formatDay, whole } from "./wrapped-chart";
import { loadWrappedCover, WrappedCover } from "./wrapped-cover";
import { WrappedReport } from "./wrapped-report";
import { WrappedExperience } from "./wrapped-story";
import "./saved-wraps.css";

const RECENT_LIMIT = 5;
type SavedEntry = Awaited<ReturnType<typeof listSavedWraps>>[number] & {
	automatic: boolean;
};

function DeleteWrapButton({
	id,
	owner,
	dates,
}: {
	id: string;
	owner: string | null;
	dates: string;
}) {
	const [open, setOpen] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [failed, setFailed] = useState(false);

	async function remove() {
		setDeleting(true);
		setFailed(false);
		try {
			await deleteCustomWrapped(owner, id);
			setOpen(false);
		} catch {
			setFailed(true);
		} finally {
			setDeleting(false);
		}
	}

	return (
		<AlertDialog.Root
			onOpenChange={(next) => {
				if (deleting) return;
				setFailed(false);
				setOpen(next);
			}}
			open={open}
		>
			<AlertDialog.Trigger
				aria-label="Delete Wrapped"
				render={<Button size="icon-lg" variant="outline" />}
				title="Delete Wrapped"
			>
				<Trash2 aria-hidden="true" />
			</AlertDialog.Trigger>
			<AlertDialog.Portal>
				<AlertDialog.Backdrop className="ui-backdrop fixed inset-0 z-100 bg-black/50 backdrop-blur-xs" />
				<AlertDialog.Popup className="ui-popup fixed top-1/2 left-1/2 z-100 w-[min(24rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-foreground/10 bg-popover p-5 text-popover-foreground shadow-2xl outline-none">
					<AlertDialog.Title className="text-base font-semibold">
						Delete this Wrap?
					</AlertDialog.Title>
					<AlertDialog.Description className="mt-1.5 text-sm text-muted-foreground">
						{dates}. The report will be deleted
						{owner && " from your synced library"}.
					</AlertDialog.Description>
					{failed && (
						<p className="mt-3 text-sm text-destructive" role="alert">
							Could not delete this Wrap. Try again.
						</p>
					)}
					<div className="mt-5 flex justify-end gap-2">
						<AlertDialog.Close
							render={<Button disabled={deleting} variant="ghost" />}
						>
							Cancel
						</AlertDialog.Close>
						<Button
							disabled={deleting}
							onClick={() => void remove()}
							variant="destructive"
						>
							{deleting ? "Deleting…" : "Delete Wrap"}
						</Button>
					</div>
				</AlertDialog.Popup>
			</AlertDialog.Portal>
		</AlertDialog.Root>
	);
}

function SavedWrapCard({
	entry: { id, from, through, username, total, createdAt, pending, automatic },
	owner,
}: {
	entry: SavedEntry;
	owner: string | null;
}) {
	const card = useRef<HTMLLIElement>(null);
	const titleId = useId();
	const detailId = `${titleId}-detail`;
	const [preview, setPreview] = useState<{
		cover?: string;
		color?: ArtworkColor;
		scene?: WrappedRarity["scene"];
		minutes?: number;
	}>();
	useEffect(() => {
		const element = card.current;
		if (!element || !isWrappedId(id)) return;
		const controller = new AbortController();
		const { signal } = controller;
		const load = async () => {
			try {
				const report = pending
					? await readSavedWrapped(owner, id)
					: await openSavedWrapped(owner, id, signal);
				if (signal.aborted) return;
				if (!report) {
					setPreview({});
					return;
				}
				const { recap, insights, sections } = report.snapshot;
				const seconds = recap.listeningSeconds;
				const cover = wrappedSummaryCovers(recap)[0];
				const scene = sections.includes("rarity")
					? wrappedRarity(insights.rarity?.share)?.scene
					: undefined;
				const details = {
					cover,
					scene,
					minutes: recap.timedListens ? Math.round(seconds / 60) : undefined,
				};
				if (scene || !cover) {
					setPreview(details);
					return;
				}
				setPreview({ ...details, cover: undefined });
				const image = await loadWrappedCover(
					cover,
					signal,
					AbortSignal.any([signal, AbortSignal.timeout(3_500)]),
				);
				if (signal.aborted) return;
				setPreview(
					image
						? {
								...details,
								cover: image.src,
								color: readWrappedCoverColors(image)[0],
							}
						: details,
				);
			} catch {
				// The illustrated sleeve is available while an uncached report is offline.
				if (!signal.aborted) setPreview({});
			}
		};
		const observer = new IntersectionObserver((entries) => {
			if (
				signal.aborted ||
				!entries.some(({ isIntersecting }) => isIntersecting)
			)
				return;
			observer.disconnect();
			void load();
		});
		observer.observe(element);
		return () => {
			observer.disconnect();
			controller.abort();
		};
	}, [id, owner, pending]);

	const year = wrappedYear({ from, through });
	const title = year
		? `${year} Wrapped`
		: from
			? "Custom Wrapped"
			: "All-time Wrapped";
	const dates = from
		? `${formatDay(from)} to ${formatDay(through)}`
		: `Through ${formatDay(through)}`;
	const minutes = preview?.minutes;
	const listeningTime =
		minutes !== undefined
			? `${whole.format(minutes)} ${minutes === 1 ? "minute" : "minutes"} listened`
			: preview && "Listening time unavailable";
	return (
		<li
			{...wrappedArtworkTheme(preview?.color)}
			className="wrapped-story-shell wrapped-saved-card"
			data-palette={preview?.scene ? "rarity" : "opening"}
			data-rarity={preview?.scene}
			data-tone="night"
			ref={card}
		>
			<Link
				aria-describedby={automatic && listeningTime ? detailId : undefined}
				aria-labelledby={automatic ? titleId : `${titleId} ${detailId}`}
				className="wrapped-saved-link"
				to={{ search: `?report=${id}` }}
			>
				<div className="wrapped-saved-copy">
					<h2 className="wrapped-saved-title" id={titleId}>
						{title}
					</h2>
					{automatic ? (
						listeningTime && (
							<p className="wrapped-saved-range" id={detailId}>
								{listeningTime}
							</p>
						)
					) : (
						<>
							<p className="wrapped-saved-range" id={detailId}>
								{dates}
							</p>
							<p className="wrapped-saved-meta">
								{username} · {whole.format(total)}{" "}
								{total === 1 ? "play" : "plays"}
							</p>
							<p className="wrapped-saved-meta">
								Saved{" "}
								{new Date(createdAt).toLocaleDateString(undefined, {
									dateStyle: "medium",
								})}
								{pending && " · Waiting to sync"}
							</p>
						</>
					)}
				</div>
				<div aria-hidden="true" className="wrapped-saved-art">
					<div className="wrapped-saved-sleeve">
						<Disc3 className="size-[44%]" strokeWidth={0.9} />
						{preview?.cover && (
							<WrappedCover
								className="wrapped-saved-cover"
								key={preview.cover}
								loading="lazy"
								selected
								src={preview.cover}
							/>
						)}
					</div>
				</div>
				<ArrowUpRight aria-hidden="true" className="wrapped-saved-arrow" />
			</Link>
			<div className="wrapped-saved-actions">
				{!automatic && (
					<Link
						aria-label="Edit Wrapped"
						className={buttonVariants({ size: "icon-lg", variant: "outline" })}
						title="Edit Wrapped"
						to={{ search: `?report=${id}&view=edit` }}
					>
						<Pencil aria-hidden="true" />
					</Link>
				)}
				<Link
					aria-label="Full stats"
					className={buttonVariants({ size: "icon-lg", variant: "outline" })}
					title="Full stats"
					to={{ search: `?report=${id}&view=stats` }}
				>
					<ChartNoAxesColumn aria-hidden="true" />
				</Link>
				{isCustomWrappedId(id) && (
					<DeleteWrapButton dates={dates} id={id} owner={owner} />
				)}
			</div>
		</li>
	);
}

export function SavedWraps({ owner }: { owner: string | null }) {
	const generation = useYearlyWrappedProgress(owner);
	const [entries, setEntries] = useState<SavedEntry[] | null>(null);
	const [failed, setFailed] = useState(false);
	const [expanded, setExpanded] = useState(false);
	useEffect(() => {
		let load = 0;
		const reload = async () => {
			const request = ++load;
			try {
				const entries = await listSavedWraps(owner);
				const annotated = await Promise.all(
					entries.map(async (entry) => ({
						...entry,
						automatic: await isAutomaticWrapped(entry),
					})),
				);
				if (request === load) {
					setEntries(annotated);
					setFailed(false);
				}
			} catch {
				if (request === load) setFailed(true);
			}
		};
		void reload();
		window.addEventListener(WRAPPED_LIBRARY_CHANGED, reload);
		return () => {
			load++;
			window.removeEventListener(WRAPPED_LIBRARY_CHANGED, reload);
		};
	}, [owner]);
	const visible = expanded ? entries : entries?.slice(0, RECENT_LIMIT);
	return (
		<section
			aria-label="Saved Wraps"
			className={
				visible?.length || generation
					? "space-y-3"
					: "rounded-2xl border border-border bg-card p-4 sm:p-5"
			}
		>
			{failed && (
				<p className="text-sm text-muted-foreground" role="alert">
					Could not read saved Wraps on this device.
				</p>
			)}
			{generation && (
				<div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4">
					<div role={generation.retry ? "alert" : "status"}>
						<p className="font-semibold">
							{generation.retry
								? `Could not generate your ${generation.year} Wrapped`
								: `Generating your ${generation.year} Wrapped…`}
						</p>
						<p className="text-sm text-muted-foreground">{generation.detail}</p>
					</div>
					{generation.retry ? (
						<Button onClick={generation.retry} size="sm" variant="outline">
							Retry
						</Button>
					) : (
						<LoaderCircle
							aria-hidden="true"
							className="size-5 shrink-0 motion-safe:animate-spin"
						/>
					)}
				</div>
			)}
			{!generation && !failed && !entries && (
				<p className="text-sm text-muted-foreground" role="status">
					Loading saved Wraps…
				</p>
			)}
			{!generation && !failed && entries?.length === 0 && (
				<div className="flex flex-col gap-1 py-3">
					<h2 className="font-semibold">No saved Wraps yet</h2>
					<p className="text-sm text-muted-foreground">
						Yearly Wraps appear here automatically from December 1 when your
						ListenBrainz account is linked.
					</p>
				</div>
			)}
			{!!visible?.length && (
				<ul className="wrapped-saved-grid">
					{visible.map((entry) => (
						<SavedWrapCard
							entry={entry}
							key={`${entry.id}:${entry.createdAt}`}
							owner={owner}
						/>
					))}
				</ul>
			)}
			{entries && entries.length > RECENT_LIMIT && (
				<Button
					aria-expanded={expanded}
					onClick={() => setExpanded(!expanded)}
					size="sm"
					variant="outline"
				>
					{expanded ? "Show recent Wraps" : `Show all ${entries.length} Wraps`}
				</Button>
			)}
			{!owner && !!entries?.length && (
				<p className="text-xs text-muted-foreground">
					Enable account sync in Settings to see these Wraps on your other
					devices.
				</p>
			)}
		</section>
	);
}

export function SavedWrappedView({
	owner,
	id,
	mode,
	back,
	edit,
}: {
	owner: string | null;
	id: string;
	mode: "story" | "edit" | "stats";
	back: () => void;
	edit: (report: SavedWrapped) => void;
}) {
	const yearly = useYearlyWrappedProgress(owner);
	const generation = yearly?.id === id ? yearly : undefined;
	const generating = !!generation;
	const [result, setResult] = useState<SavedWrapped | null>();
	const [error, setError] = useState<string>();
	const [attempt, setAttempt] = useState(0);
	const [loadingDetail, setLoadingDetail] = useState(
		"Reading the saved report…",
	);
	const navigate = useNavigate();
	useEffect(() => {
		if (generating) {
			setResult(undefined);
			setError(undefined);
			return;
		}
		if (attempt > 0) setError(undefined);
		const controller = new AbortController();
		if (!isWrappedId(id)) {
			setResult(null);
			return;
		}
		const open = async () => {
			const report = await openSavedWrapped(
				owner,
				id,
				controller.signal,
				(detail) => {
					if (!controller.signal.aborted) setLoadingDetail(detail);
				},
			);
			if (controller.signal.aborted) return;
			if (mode === "edit" && report) {
				const automatic = await isAutomaticWrapped(report.summary);
				if (controller.signal.aborted) return;
				if (automatic)
					navigate({ search: `?report=${id}&view=stats` }, { replace: true });
				else edit(report);
			} else {
				setResult(report);
			}
		};
		void open().catch(() => {
			if (!controller.signal.aborted)
				setError(
					"Could not load this Wrapped. Check your connection and try again.",
				);
		});
		return () => controller.abort();
	}, [owner, id, attempt, mode, edit, navigate, generating]);
	const backButton = (
		<Button onClick={back} size="sm" variant="outline">
			Saved Wraps
		</Button>
	);
	const loadIssue = generation
		? generation.retry && generation.detail
		: (error ??
			(result === null
				? "This Wrapped isn’t available in your library."
				: undefined));
	if (mode === "story")
		return (
			<WrappedExperience
				loadIssue={loadIssue}
				loadingDetail={generation?.detail ?? loadingDetail}
				loadingTitle={generation ? "Generating your Wrapped…" : undefined}
				onClose={back}
				onRetry={
					generation?.retry ??
					(error ? () => setAttempt((value) => value + 1) : undefined)
				}
				snapshot={generating ? undefined : result?.snapshot}
				username={result?.summary.username}
			/>
		);
	if (!generating && result && mode === "stats")
		return (
			<>
				<div>{backButton}</div>
				<WrappedReport
					{...result.snapshot}
					username={result.summary.username}
				/>
			</>
		);
	return (
		<div className="flex flex-col items-start gap-3">
			<p
				className="text-sm text-muted-foreground"
				role={loadIssue ? "alert" : "status"}
			>
				{loadIssue ?? generation?.detail ?? "Loading saved Wrapped…"}
			</p>
			<div className="flex gap-2">
				{backButton}
				{generation?.retry && (
					<Button onClick={generation.retry} size="sm" variant="outline">
						Retry
					</Button>
				)}
				{error && (
					<Button
						onClick={() => setAttempt((value) => value + 1)}
						size="sm"
						variant="outline"
					>
						Retry
					</Button>
				)}
			</div>
		</div>
	);
}
