import { Field } from "@base-ui/react/field";
import { Fieldset } from "@base-ui/react/fieldset";
import { ChevronDown, Disc3, LoaderCircle } from "lucide-react";
import {
	type FormEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SavedWrappedView, SavedWraps } from "@/components/wrapped/saved-wraps";
import { RangeLabel, WrappedReport } from "@/components/wrapped/wrapped-report";
import { WrappedExperience } from "@/components/wrapped/wrapped-story";
import { ListenBrainzError } from "@/lib/services/listenbrainz-api";
import { useListenBrainzAccount } from "@/lib/services/use-listenbrainz-account";
import { useSettings } from "@/lib/stores/settings";
import { useCloudSync } from "@/lib/sync/sync";
import { cn } from "@/lib/utils/utils";
import { loadWrappedHistory, type WrappedListen } from "@/lib/wrapped/history";
import {
	fillAlbumTitles,
	makeInsights,
	WrappedMetadata,
} from "@/lib/wrapped/insights";
import { saveWrapped } from "@/lib/wrapped/library";
import {
	FIRST_LISTEN_YEAR,
	localDay,
	type WrappedRange,
	wrappedRange,
} from "@/lib/wrapped/range";
import { makeRecap } from "@/lib/wrapped/recap";
import { newSavedWrapped, type SavedWrapped } from "@/lib/wrapped/saved";
import {
	DEFAULT_WRAPPED_SECTIONS,
	WRAPPED_SECTIONS,
	type WrappedSection,
} from "@/lib/wrapped/sections";

const SETTINGS_LINK = "/settings?section=listenbrainz";

type View =
	| { status: "builder"; error?: string; relink?: boolean }
	| { status: "loading"; message: string }
	| {
			status: "unsaved";
			report: SavedWrapped;
			storyOpen: boolean;
			statsOpen?: boolean;
			saving?: boolean;
	  };

function BuilderHeader() {
	return (
		<header className="relative isolate flex min-h-44 flex-col justify-end overflow-hidden rounded-3xl bg-wrapped-sleeve p-5 text-wrapped-ink sm:p-8">
			<div
				aria-hidden="true"
				className="wrapped-vinyl absolute -right-13 -bottom-28 -z-10 hidden size-72 items-center justify-center rounded-full sm:flex"
			>
				<div className="grid size-24 place-items-center rounded-full bg-wrapped-label">
					<div className="size-2.5 rounded-full bg-wrapped-ink" />
				</div>
			</div>
			<h1 className="text-4xl font-bold tracking-tight sm:text-5xl">Wrapped</h1>
			<p className="mt-2 max-w-64 text-sm sm:max-w-80">
				Choose a period and build a recap from your ListenBrainz history.
			</p>
		</header>
	);
}

function WrappedBuilder({
	token,
	owner,
}: {
	token: string;
	owner: string | null;
}) {
	const [params, setParams] = useSearchParams();
	const reportId = params.get("report");
	const requestedView = params.get("view");
	const reportMode =
		requestedView === "edit" || requestedView === "stats"
			? requestedView
			: "story";
	const { account, retry } = useListenBrainzAccount(reportId ? "" : token);
	const now = new Date();
	const today = localDay(now);
	const year = now.getFullYear();
	const [preset, setPreset] = useState("year");
	const [from, setFrom] = useState(`${year}-01-01`);
	const [through, setThrough] = useState(today);
	const [sections, setSections] = useState<WrappedSection[]>(
		DEFAULT_WRAPPED_SECTIONS,
	);
	const [view, setView] = useState<View>({ status: "builder" });
	const root = useRef<HTMLDivElement>(null);
	const previousReport = useRef<string | null>(null);
	const run = useRef<AbortController | null>(null);
	const history = useRef<{ range: WrappedRange; listens: WrappedListen[] }>(
		null,
	);
	const metadata = useRef<WrappedMetadata>(null);
	const range = wrappedRange(preset, from, through, now);

	useEffect(() => () => run.current?.abort(), []);
	useEffect(() => {
		if (reportId || previousReport.current || view.status === "unsaved")
			root.current?.focus({ preventScroll: true });
		previousReport.current = reportId;
		root.current?.scrollIntoView({ block: "start" });
	}, [reportId, view.status]);

	async function persist(report: SavedWrapped, signal?: AbortSignal) {
		try {
			await saveWrapped(owner, report);
			if (signal?.aborted) return;
			setView({ status: "builder" });
			setParams({ report: report.summary.id });
		} catch {
			if (!signal?.aborted)
				setView((current) => ({
					status: "unsaved",
					report,
					storyOpen: current.status === "unsaved" ? current.storyOpen : true,
					statsOpen: current.status === "unsaved" && current.statsOpen,
				}));
		}
	}

	const edit = useCallback(
		(report: SavedWrapped) => {
			const { range, sections } = report.snapshot;
			setPreset(range.from ? "custom" : "all");
			if (range.from) setFrom(range.from);
			setThrough(range.through);
			setSections(sections);
			setView({ status: "builder" });
			setParams({}, { replace: true });
		},
		[setParams],
	);

	async function generate(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const requestedRange = wrappedRange(preset, from, through);
		if (
			account.status !== "connected" ||
			!requestedRange ||
			!sections.length ||
			run.current
		)
			return;
		const controller = new AbortController();
		run.current = controller;
		const { signal } = controller;
		const progress = (message: string) => {
			if (!signal.aborted) setView({ status: "loading", message });
		};
		progress("Loading your listening history…");
		try {
			const cached = history.current;
			const matching =
				cached?.range.from === requestedRange.from &&
				cached.range.through === requestedRange.through &&
				cached.range.timezone === requestedRange.timezone
					? cached
					: undefined;
			const chosenRange = matching?.range ?? requestedRange;
			const listens =
				matching?.listens ??
				(await loadWrappedHistory(
					account.username,
					token,
					chosenRange,
					progress,
					signal,
				));
			signal.throwIfAborted();
			history.current = { range: chosenRange, listens };
			metadata.current ??= new WrappedMetadata();
			const reportListens = sections.includes("albums")
				? await fillAlbumTitles(
						listens,
						token,
						metadata.current,
						progress,
						signal,
					)
				: listens;
			signal.throwIfAborted();
			progress("Calculating your listening recap…");
			const recap = makeRecap(reportListens, chosenRange, sections);
			const insights = await makeInsights(
				reportListens,
				recap,
				sections,
				token,
				metadata.current,
				progress,
				signal,
			);
			signal.throwIfAborted();
			progress("Saving your Wrapped…");
			await persist(
				newSavedWrapped(
					account.username,
					chosenRange,
					sections,
					recap,
					insights,
				),
				signal,
			);
		} catch (error) {
			if (!signal.aborted) {
				const relink =
					error instanceof ListenBrainzError &&
					[401, 403].includes(error.status);
				const message = relink
					? "ListenBrainz rejected the linked token. Update it in Settings."
					: error instanceof ListenBrainzError && error.status === 429
						? "ListenBrainz is limiting requests. Try generating again in a minute."
						: error instanceof Error &&
								!(error instanceof TypeError) &&
								!(error instanceof DOMException)
							? error.message
							: "Could not finish loading your listening history. Check your connection and try again.";
				setView({ status: "builder", error: message, relink });
			}
		} finally {
			if (run.current === controller) run.current = null;
		}
	}

	function cancel() {
		run.current?.abort();
		run.current = null;
		setView({ status: "builder" });
	}

	const saveNotice = (
		<Alert className="my-1" variant="destructive">
			<AlertTitle>Could not save your Wrapped</AlertTitle>
			<AlertDescription>
				Free some device storage and try saving the report again.
			</AlertDescription>
		</Alert>
	);

	return (
		<div
			className="mx-auto flex max-w-5xl scroll-mt-6 flex-col gap-5 px-4 py-6 outline-none sm:gap-6 sm:px-7 sm:py-9"
			ref={root}
			tabIndex={-1}
		>
			{reportId ? (
				<SavedWrappedView
					back={() => setParams({}, { replace: true })}
					edit={edit}
					id={reportId}
					key={`${reportId}:${reportMode}`}
					mode={reportMode}
					owner={owner}
				/>
			) : view.status === "unsaved" ? (
				<>
					<BuilderHeader />
					<SavedWraps owner={owner} />
					{!view.storyOpen && saveNotice}
					<div className="flex flex-wrap gap-2">
						<Button
							onClick={() => setView({ ...view, storyOpen: true })}
							size="sm"
						>
							Open story
						</Button>
						<Button
							disabled={view.saving}
							onClick={() => {
								setView({ ...view, saving: true });
								void persist(view.report);
							}}
							size="sm"
							variant="outline"
						>
							{view.saving ? "Saving…" : "Retry saving"}
						</Button>
						<Button
							disabled={view.saving}
							onClick={() => edit(view.report)}
							size="sm"
							variant="outline"
						>
							Edit Wrapped
						</Button>
						<Button
							aria-expanded={!!view.statsOpen}
							onClick={() => setView({ ...view, statsOpen: !view.statsOpen })}
							size="sm"
							variant="outline"
						>
							{view.statsOpen ? "Hide full stats" : "Full stats"}
						</Button>
					</div>
					{view.statsOpen && (
						<WrappedReport
							{...view.report.snapshot}
							username={view.report.summary.username}
						/>
					)}
					{view.storyOpen && (
						<WrappedExperience
							notice={saveNotice}
							onClose={() => setView({ ...view, storyOpen: false })}
							snapshot={view.report.snapshot}
							username={view.report.summary.username}
						/>
					)}
				</>
			) : (
				<>
					<BuilderHeader />
					{view.status === "builder" && <SavedWraps owner={owner} />}
					{account.status === "checking" && (
						<p className="text-sm text-muted-foreground" role="status">
							Checking your ListenBrainz account…
						</p>
					)}
					{(account.status === "invalid" ||
						account.status === "missing" ||
						account.status === "unavailable") && (
						<Alert>
							<AlertTitle>
								{account.status === "unavailable"
									? "Could not reach ListenBrainz"
									: "Link your ListenBrainz account"}
							</AlertTitle>
							<AlertDescription>
								{account.status === "invalid"
									? "ListenBrainz rejected your token. Check it in Settings."
									: account.status === "unavailable"
										? "Check your connection and try verifying your account again."
										: "Enter your ListenBrainz user token in Settings to use your listening history."}
							</AlertDescription>
							{account.status === "unavailable" && (
								<Button
									className="mt-2 w-fit"
									onClick={retry}
									size="sm"
									variant="outline"
								>
									Retry
								</Button>
							)}
						</Alert>
					)}
					{view.status === "loading" && (
						<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card p-4">
							<div className="flex items-center gap-2 text-sm" role="status">
								<LoaderCircle
									aria-hidden="true"
									className="size-4 motion-safe:animate-spin"
								/>
								{view.message}
							</div>
							<Button onClick={cancel} size="sm" variant="outline">
								Cancel
							</Button>
						</div>
					)}
					{view.status === "builder" && account.status === "connected" && (
						<form className="flex flex-col gap-6" onSubmit={generate}>
							{view.error && (
								<Alert variant="destructive">
									<AlertTitle>Could not generate Wrapped</AlertTitle>
									<AlertDescription>
										{view.error}
										{view.relink && (
											<>
												{" "}
												<Link to={SETTINGS_LINK}>
													Open ListenBrainz settings
												</Link>
											</>
										)}
									</AlertDescription>
								</Alert>
							)}
							<div className="grid items-start gap-5 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
								<Fieldset.Root className="min-w-0 rounded-2xl border border-border bg-card p-4 sm:p-5">
									<Fieldset.Legend className="px-1 text-base font-semibold">
										Timeframe
									</Fieldset.Legend>
									<div className="flex flex-col gap-3">
										<p className="wrap-break-word text-sm text-muted-foreground">
											Connected as{" "}
											<span className="font-medium text-foreground">
												{account.username}
											</span>
										</p>
										<Field.Root className="flex flex-col gap-1.5">
											<Field.Label
												className="text-sm font-medium"
												htmlFor="wrapped-timeframe"
											>
												Date range
											</Field.Label>
											<div className="relative">
												<select
													className="h-9 w-full appearance-none rounded-4xl border border-input bg-input/30 px-3 pr-9 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
													id="wrapped-timeframe"
													onChange={(event) => setPreset(event.target.value)}
													value={preset}
												>
													<option className="bg-card" value="year">
														This year
													</option>
													<option className="bg-card" value="days-30">
														Last 30 days
													</option>
													<option className="bg-card" value="days-90">
														Last 90 days
													</option>
													<option className="bg-card" value="days-365">
														Last 365 days
													</option>
													<option className="bg-card" value="all">
														All time
													</option>
													<option className="bg-card" value="custom">
														Custom dates
													</option>
													<optgroup className="bg-card" label="Previous years">
														{Array.from(
															{ length: Math.max(0, year - FIRST_LISTEN_YEAR) },
															(_, index) => year - index - 1,
														).map((prior) => (
															<option key={prior} value={prior}>
																{prior}
															</option>
														))}
													</optgroup>
												</select>
												<ChevronDown
													aria-hidden="true"
													className="pointer-events-none absolute top-2.5 right-3 size-4 text-muted-foreground"
												/>
											</div>
										</Field.Root>
										{preset === "custom" && (
											<div className="grid gap-3 min-[450px]:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
												<Field.Root
													className="flex flex-col gap-1.5"
													invalid={!range}
												>
													<Field.Label
														className="text-sm font-medium"
														htmlFor="wrapped-start"
													>
														Start date
													</Field.Label>
													<Input
														aria-invalid={!range}
														id="wrapped-start"
														max={today}
														min={`${FIRST_LISTEN_YEAR}-01-01`}
														onChange={(event) => setFrom(event.target.value)}
														required
														type="date"
														value={from}
													/>
												</Field.Root>
												<Field.Root
													className="flex flex-col gap-1.5"
													invalid={!range}
												>
													<Field.Label
														className="text-sm font-medium"
														htmlFor="wrapped-end"
													>
														End date
													</Field.Label>
													<Input
														aria-invalid={!range}
														id="wrapped-end"
														max={today}
														min={from || `${FIRST_LISTEN_YEAR}-01-01`}
														onChange={(event) => setThrough(event.target.value)}
														required
														type="date"
														value={through}
													/>
												</Field.Root>
											</div>
										)}
										<p
											className={cn(
												"text-xs",
												range ? "text-muted-foreground" : "text-destructive",
											)}
										>
											{range ? (
												<RangeLabel range={range} />
											) : (
												"Enter dates in order, through today."
											)}
										</p>
									</div>
								</Fieldset.Root>
								<Fieldset.Root className="min-w-0 rounded-2xl border border-border bg-card p-4 sm:p-5">
									<Fieldset.Legend className="px-1 text-base font-semibold">
										Report sections
									</Fieldset.Legend>
									<div className="mb-1 flex flex-wrap items-center justify-between gap-2">
										<p className="text-xs text-muted-foreground">
											{sections.length} of {WRAPPED_SECTIONS.length} selected
										</p>
										<div className="flex gap-1">
											<Button
												onClick={() =>
													setSections(WRAPPED_SECTIONS.map(({ id }) => id))
												}
												size="xs"
												type="button"
												variant="ghost"
											>
												Select all
											</Button>
											<Button
												onClick={() => setSections([])}
												size="xs"
												type="button"
												variant="ghost"
											>
												Clear
											</Button>
										</div>
									</div>
									<div className="divide-y divide-border">
										{WRAPPED_SECTIONS.map(({ id, title, description }) => (
											<label
												className="flex cursor-pointer items-start gap-3 py-2.5"
												key={id}
											>
												<input
													aria-describedby={`wrapped-option-${id}`}
													aria-labelledby={`wrapped-option-title-${id}`}
													checked={sections.includes(id)}
													className="mt-0.5 size-4 shrink-0 cursor-pointer accent-primary outline-ring focus-visible:outline-2"
													onChange={(event) =>
														setSections((current) =>
															event.target.checked
																? [...current, id]
																: current.filter((value) => value !== id),
														)
													}
													type="checkbox"
												/>
												<span className="min-w-0">
													<span
														className="block text-sm font-medium"
														id={`wrapped-option-title-${id}`}
													>
														{title}
													</span>
													<span
														className="block text-xs text-muted-foreground"
														id={`wrapped-option-${id}`}
													>
														{description}
													</span>
												</span>
											</label>
										))}
									</div>
								</Fieldset.Root>
							</div>
							<div className="flex flex-wrap items-center gap-3">
								<Button
									disabled={!range || !sections.length}
									size="lg"
									type="submit"
								>
									<Disc3 data-icon="inline-start" /> Generate Wrapped
								</Button>
								<p className="max-w-xs text-xs text-muted-foreground">
									{sections.length
										? "Ranges with many listens may need an export, which can take a few minutes and trigger a ListenBrainz email."
										: "Select at least one section to generate a report."}
								</p>
							</div>
						</form>
					)}
				</>
			)}
		</div>
	);
}

export default function WrappedPage() {
	const [settings] = useSettings();
	const { accountId } = useCloudSync();
	const token = settings.listenbrainzToken.trim();
	return (
		<WrappedBuilder
			key={JSON.stringify([accountId, token])}
			owner={accountId}
			token={token}
		/>
	);
}
