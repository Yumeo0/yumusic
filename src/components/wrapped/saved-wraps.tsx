import { ChevronRight, Disc3 } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button, buttonVariants } from "@/components/ui/button";
import { openSavedWrapped } from "@/lib/sync/wrapped-repository";
import { listSavedWraps, WRAPPED_LIBRARY_CHANGED } from "@/lib/wrapped/library";
import {
	isWrappedId,
	type SavedWrapped,
	wrappedYear,
} from "@/lib/wrapped/saved";
import { formatDay, whole } from "./wrapped-chart";
import { WrappedReport } from "./wrapped-report";
import { WrappedExperience } from "./wrapped-story";

const RECENT_LIMIT = 5;

export function SavedWraps({ owner }: { owner: string | null }) {
	const [entries, setEntries] = useState<Awaited<
		ReturnType<typeof listSavedWraps>
	> | null>(null);
	const [failed, setFailed] = useState(false);
	const [expanded, setExpanded] = useState(false);
	useEffect(() => {
		let load = 0;
		const reload = async () => {
			const request = ++load;
			try {
				const result = await listSavedWraps(owner);
				if (request === load) {
					setEntries(result);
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
			className="rounded-2xl border border-border bg-card p-4 sm:p-5"
		>
			{failed && (
				<p className="text-sm text-muted-foreground" role="alert">
					Could not read saved Wraps on this device.
				</p>
			)}
			{!failed && !entries && (
				<p className="text-sm text-muted-foreground" role="status">
					Loading saved Wraps…
				</p>
			)}
			{!failed && entries?.length === 0 && (
				<div className="flex flex-col gap-1 py-3">
					<h2 className="font-semibold">No saved Wraps yet</h2>
					<p className="text-sm text-muted-foreground">
						Yearly Wraps appear here automatically from December 1 when your
						ListenBrainz account is linked.
					</p>
				</div>
			)}
			{!!visible?.length && (
				<ul className="divide-y divide-border">
					{visible.map((entry) => {
						const year = wrappedYear(entry);
						const dates = entry.from
							? `${formatDay(entry.from)} to ${formatDay(entry.through)}`
							: `All time through ${formatDay(entry.through)}`;
						return (
							<li
								className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2"
								key={entry.id}
							>
								<Link
									className="flex min-w-48 flex-1 items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
									to={{ search: `?report=${entry.id}` }}
								>
									<Disc3
										aria-hidden="true"
										className="size-5 shrink-0 text-primary"
									/>
									<span className="min-w-0 flex-1">
										<span className="block wrap-break-word text-sm font-medium">
											{year ? `${year} Wrapped` : dates}
										</span>
										<span className="block wrap-break-word text-xs text-muted-foreground">
											{year && `${dates} · `}
											{entry.username} · {whole.format(entry.total)}{" "}
											{entry.total === 1 ? "play" : "plays"} · Saved{" "}
											{new Date(entry.createdAt).toLocaleDateString(undefined, {
												dateStyle: "medium",
											})}
											{entry.pending && " · Waiting to sync"}
										</span>
									</span>
									<ChevronRight
										aria-hidden="true"
										className="size-4 shrink-0 text-muted-foreground"
									/>
								</Link>
								<div className="flex flex-wrap gap-2 pl-2 sm:pl-0">
									<Link
										className={buttonVariants({
											size: "sm",
											variant: "outline",
										})}
										to={{ search: `?report=${entry.id}&view=edit` }}
									>
										Edit Wrapped
									</Link>
									<Link
										className={buttonVariants({
											size: "sm",
											variant: "outline",
										})}
										to={{ search: `?report=${entry.id}&view=stats` }}
									>
										Full stats
									</Link>
								</div>
							</li>
						);
					})}
				</ul>
			)}
			{entries && entries.length > RECENT_LIMIT && (
				<Button
					aria-expanded={expanded}
					className="mt-2"
					onClick={() => setExpanded(!expanded)}
					size="sm"
					variant="outline"
				>
					{expanded ? "Show recent Wraps" : `Show all ${entries.length} Wraps`}
				</Button>
			)}
			{!owner && !!entries?.length && (
				<p className="mt-2 text-xs text-muted-foreground">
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
	const [result, setResult] = useState<SavedWrapped | null>();
	const [error, setError] = useState<string>();
	const [attempt, setAttempt] = useState(0);
	useEffect(() => {
		if (attempt > 0) setError(undefined);
		const controller = new AbortController();
		if (!isWrappedId(id)) {
			setResult(null);
			return;
		}
		void openSavedWrapped(owner, id, controller.signal)
			.then((report) => {
				if (controller.signal.aborted) return;
				if (mode === "edit" && report) edit(report);
				else setResult(report);
			})
			.catch(() => {
				if (!controller.signal.aborted)
					setError(
						"Could not load this Wrapped. Check your connection and try again.",
					);
			});
		return () => controller.abort();
	}, [owner, id, attempt, mode, edit]);
	const backButton = (
		<Button onClick={back} size="sm" variant="outline">
			Saved Wraps
		</Button>
	);
	if (result && mode === "stats")
		return (
			<>
				<div>{backButton}</div>
				<WrappedReport
					{...result.snapshot}
					username={result.summary.username}
				/>
			</>
		);
	if (result)
		return (
			<WrappedExperience
				onClose={back}
				snapshot={result.snapshot}
				username={result.summary.username}
			/>
		);
	return (
		<div className="flex flex-col items-start gap-3">
			<p
				className="text-sm text-muted-foreground"
				role={error ? "alert" : "status"}
			>
				{error ??
					(result === null
						? "This Wrapped isn’t available in your library."
						: "Loading saved Wrapped…")}
			</p>
			<div className="flex gap-2">
				{backButton}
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
