import {
	ArrowLeft,
	ChevronLeft,
	ChevronRight,
	ExternalLink,
	Search,
	Trash2,
} from "lucide-react";
import { type FormEvent, Fragment, useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import {
	CatalogAliasDetails,
	CatalogAliasField,
} from "@/components/song/catalog-alias-field";
import { CatalogEditDialog } from "@/components/song/catalog-edit-dialog";
import {
	catalogListDraft,
	catalogListValues,
} from "@/components/song/catalog-list-field";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { refreshCatalogArtist, refreshCatalogTrack } from "@/lib/music/catalog";
import {
	type CatalogAction,
	type CatalogArtistEntry,
	type CatalogCorrectionEntry,
	type CatalogSection,
	type CatalogSections,
	type CatalogSongEntry,
	type CatalogTimingEntry,
	type CatalogUserEntry,
	catalogMusicBrainzInput,
	listCatalogAdmin,
	type SongCatalogSnapshot,
	updateCatalogAdmin,
	useCatalogAdmin,
} from "@/lib/music/catalog-moderation";
import { songArtistRoleLabels } from "@/lib/music/song-artist-role";
import {
	readSongClassification,
	readSongTitleMetadata,
	remixTypeLabels,
	titleTagLabels,
} from "@/lib/music/song-title-metadata";
import { useCatalogArtist } from "@/lib/music/use-catalog-artist";
import { useSettings } from "@/lib/stores/settings";
import { showToast } from "@/lib/stores/toast";
import { formatDuration } from "@/lib/utils/utils";

const sections: Record<CatalogSection, string> = {
	corrections: "Corrections",
	songs: "Songs",
	artists: "Artists",
	timings: "Timings",
	users: "Users",
};
const labels: Record<CatalogSection, string> = {
	corrections: "Search by song, contributor, or status",
	songs: "Search by title, artist, or ID",
	artists: "Search by name or ID",
	timings: "Search by song, section, or status",
	users: "Search by email or user ID",
};
const pageSize = 30;

type RunAction = (
	action: CatalogAction,
	payload: object,
	message: string,
	videoId?: string,
) => Promise<boolean>;

function ReferenceLink({
	href,
	children,
}: {
	href: string;
	children: React.ReactNode;
}) {
	return (
		<a
			className="inline-flex items-center gap-1 underline-offset-3 hover:underline"
			href={href}
			rel="noreferrer"
			target="_blank"
		>
			<span className="min-w-0 wrap-anywhere">{children}</span>
			<ExternalLink aria-hidden className="size-3 shrink-0" />
		</a>
	);
}

function ArtistMusicBrainzLink({
	artistMbid,
	channelId,
}: {
	artistMbid?: string;
	channelId?: string;
}) {
	const artist = useCatalogArtist(artistMbid ? undefined : channelId);
	const id =
		artistMbid ?? (artist?.verifiedAt ? artist.musicbrainzId : undefined);
	return id ? (
		<ReferenceLink href={`https://musicbrainz.org/artist/${id}`}>
			MusicBrainz
		</ReferenceLink>
	) : null;
}

const youtubeVideo = (id: string) => `https://music.youtube.com/watch?v=${id}`;
const recordingLink = (id: string) => `https://musicbrainz.org/recording/${id}`;

function BackToSettings() {
	return (
		<Button
			aria-label="Back to settings"
			render={<Link to="/settings" />}
			size="sm"
			title="Back to settings"
			variant="ghost"
		>
			<ArrowLeft data-icon="inline-start" />
			<span className="hidden @lg/catalog:inline">Settings</span>
		</Button>
	);
}

export default function CatalogAdminPage() {
	const [settings] = useSettings();
	const owner = useCatalogAdmin(settings.developerMode);
	if (!settings.developerMode) return <Navigate replace to="/settings" />;
	return (
		<section
			aria-label="Catalog administration"
			className="@container/catalog w-full min-w-0"
		>
			{owner ? (
				<CatalogBrowser key={owner} owner={owner} />
			) : (
				<div className="flex flex-col items-start gap-4 px-3 py-4 sm:px-6">
					<BackToSettings />
					<p className="text-sm text-muted-foreground" role="status">
						{owner === undefined
							? "Checking catalog access…"
							: "Sign in to account sync with the administrator Google account."}
					</p>
				</div>
			)}
		</section>
	);
}

function CatalogBrowser({ owner }: { owner: string }) {
	const [section, setSection] = useState<CatalogSection>("corrections");
	const [text, setText] = useState("");
	const [query, setQuery] = useState("");
	const [offset, setOffset] = useState(0);
	const [revision, setRevision] = useState(0);
	const [result, setResult] = useState<{
		rows: CatalogSections[CatalogSection][];
		more: boolean;
	}>();
	const [error, setError] = useState("");
	const [actionError, setActionError] = useState("");
	const [busy, setBusy] = useState(false);
	const [editor, setEditor] = useState<{
		entry: CatalogSongEntry;
		candidate?: string;
	}>();
	const reload = () => setRevision((value) => value + 1);

	// biome-ignore lint/correctness/useExhaustiveDependencies: revision explicitly reloads the same page after an action.
	useEffect(() => {
		const request = new AbortController();
		setResult(undefined);
		setError("");
		void listCatalogAdmin(owner, section, query, offset, request.signal).then(
			(data) => {
				if (!request.signal.aborted) setResult(data);
			},
			(error: Error) => {
				if (!request.signal.aborted) setError(error.message);
			},
		);
		return () => request.abort();
	}, [owner, section, query, offset, revision]);

	async function action(
		name: CatalogAction,
		payload: object,
		message: string,
		videoId?: string,
	) {
		if (busy) return false;
		setBusy(true);
		setActionError("");
		try {
			await updateCatalogAdmin(owner, name, payload);
			if (videoId) await refreshCatalogTrack(videoId);
			showToast(message);
			reload();
			return true;
		} catch (error) {
			setActionError(
				error instanceof Error
					? error.message
					: "Could not update the catalog.",
			);
			return false;
		} finally {
			setBusy(false);
		}
	}

	function switchSection(value: string) {
		if (!Object.hasOwn(sections, value) || value === section) return;
		setResult(undefined);
		setText("");
		setQuery("");
		setOffset(0);
		setActionError("");
		setSection(value as CatalogSection);
	}

	function search(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (query === text.trim() && offset === 0) return;
		setResult(undefined);
		setQuery(text.trim());
		setOffset(0);
	}

	return (
		<Tabs
			className="w-full min-w-0 gap-0"
			onValueChange={switchSection}
			value={section}
		>
			<header className="flex flex-wrap items-center justify-between gap-x-2 border-b border-border px-3 pt-1 sm:px-6">
				<TabsList
					aria-label="Catalog section"
					className="h-auto max-w-full flex-wrap justify-start"
					variant="line"
				>
					{Object.entries(sections).map(([id, name]) => (
						<TabsTrigger className="px-1.5 sm:px-3" key={id} value={id}>
							{name}
						</TabsTrigger>
					))}
				</TabsList>
				<div className="ml-auto">
					<BackToSettings />
				</div>
			</header>
			<TabsContent
				className="flex min-w-0 flex-col gap-4 px-3 py-4 sm:px-6"
				value={section}
			>
				<form className="flex w-full items-end gap-2" onSubmit={search}>
					<Field className="min-w-0 flex-1">
						<FieldLabel className="sr-only" htmlFor="catalog-search">
							{labels[section]}
						</FieldLabel>
						<Input
							id="catalog-search"
							maxLength={512}
							onChange={(e) => setText(e.target.value)}
							placeholder={labels[section]}
							type="search"
							value={text}
						/>
					</Field>
					<Button type="submit" variant="outline">
						<Search data-icon="inline-start" />
						Search
					</Button>
				</form>
				{section === "users" && (
					<p className="text-sm text-muted-foreground">
						Trusted users’ future corrections and Wrapped timings publish
						automatically.
					</p>
				)}
				{actionError && (
					<p className="text-sm text-destructive" role="alert">
						{actionError}
					</p>
				)}
				{error ? (
					<div className="flex items-center gap-3">
						<p className="text-sm text-destructive" role="alert">
							{error}
						</p>
						<Button onClick={reload} size="sm" variant="outline">
							Retry
						</Button>
					</div>
				) : !result ? (
					<p className="py-8 text-sm text-muted-foreground" role="status">
						Loading {sections[section].toLowerCase()}…
					</p>
				) : !result.rows.length ? (
					<p className="py-8 text-sm text-muted-foreground">
						No {sections[section].toLowerCase()} match this view.
					</p>
				) : (
					<div className="w-full min-w-0 divide-y divide-border border-y border-border">
						{section === "songs" &&
							(result.rows as CatalogSongEntry[]).map((entry) => (
								<SongRow
									action={action}
									busy={busy}
									edit={(candidate) => setEditor({ entry, candidate })}
									entry={entry}
									key={entry.videoId}
								/>
							))}
						{section === "artists" &&
							(result.rows as CatalogArtistEntry[]).map((entry) => (
								<ArtistRow
									action={action}
									busy={busy}
									entry={entry}
									key={entry.id}
								/>
							))}
						{section === "corrections" &&
							(result.rows as CatalogCorrectionEntry[]).map((entry) => (
								<CorrectionRow
									action={action}
									busy={busy}
									entry={entry}
									key={entry.id}
								/>
							))}
						{section === "timings" &&
							(result.rows as CatalogTimingEntry[]).map((entry) => (
								<TimingRow
									action={action}
									busy={busy}
									entry={entry}
									key={`${entry.videoId}:${entry.analyzer}:${entry.startMs}:${entry.endMs}:${entry.durationMs}:${entry.label}:${entry.state}`}
								/>
							))}
						{section === "users" &&
							(result.rows as CatalogUserEntry[]).map((entry) => (
								<UserRow
									action={action}
									busy={busy}
									entry={entry}
									key={entry.id}
								/>
							))}
					</div>
				)}
				{(offset > 0 || result?.more) && (
					<nav
						aria-label="Catalog pages"
						className="flex items-center justify-between gap-3"
					>
						<Button
							disabled={!offset || !result}
							onClick={() => {
								setResult(undefined);
								setOffset(Math.max(0, offset - pageSize));
							}}
							size="sm"
							variant="outline"
						>
							<ChevronLeft data-icon="inline-start" />
							Previous
						</Button>
						<span className="text-sm text-muted-foreground">
							Page {offset / pageSize + 1}
						</span>
						<Button
							disabled={!result?.more}
							onClick={() => {
								setResult(undefined);
								setOffset(offset + pageSize);
							}}
							size="sm"
							variant="outline"
						>
							Next
							<ChevronRight data-icon="inline-end" />
						</Button>
					</nav>
				)}
			</TabsContent>
			{editor && (
				<CatalogEditDialog
					candidate={editor.candidate}
					initial={editor.entry.song}
					key={editor.entry.videoId}
					onClose={() => setEditor(undefined)}
					onSaved={reload}
					song={{
						id: editor.entry.videoId,
						title: editor.entry.song.title,
						artist: editor.entry.song.credits
							.map(({ name }) => name)
							.join(", "),
						thumbnail: "",
					}}
				/>
			)}
		</Tabs>
	);
}

function SongDetails({
	song,
	showEmptyAliases = false,
}: {
	song: Partial<SongCatalogSnapshot>;
	showEmptyAliases?: boolean;
}) {
	const classification = readSongClassification(
		song.classification ?? song.titleMetadata,
	);
	const labels = classification && [
		...classification.tags.map((tag) => titleTagLabels[tag]),
		...classification.remixTypes.map((type) => remixTypeLabels[type]),
		...classification.versions.filter(
			(version) => !classification.tags.some((tag) => tag === version),
		),
		...classification.mixNames,
		...classification.credits.flatMap(({ tag, author }) =>
			author ? [`${titleTagLabels[tag]} by ${author}`] : [],
		),
	];
	return (
		<div className="flex min-w-0 flex-col gap-1 text-sm">
			<p className="font-medium wrap-anywhere">
				{song.title || "No title saved"}
			</p>
			{(!!song.alternativeTitles?.length || showEmptyAliases) && (
				<p className="text-xs wrap-anywhere text-muted-foreground">
					{song.alternativeTitles?.length
						? `Alternative titles: ${song.alternativeTitles.join(" / ")}`
						: "No alternative titles"}
				</p>
			)}
			{!!song.credits?.length && (
				<ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
					{song.credits.map(({ name, channelId, artistMbid, role }, index) => (
						<li
							className="flex flex-wrap items-center gap-1"
							// biome-ignore lint/suspicious/noArrayIndexKey: stored credit positions disambiguate repeated names
							key={`${name}-${channelId ?? ""}-${index}`}
						>
							{channelId ? (
								<ReferenceLink
									href={`https://www.youtube.com/channel/${channelId}`}
								>
									{name}
								</ReferenceLink>
							) : (
								name
							)}
							{role && <span>({songArtistRoleLabels[role]})</span>}
							<ArtistMusicBrainzLink
								artistMbid={artistMbid}
								channelId={channelId}
							/>
						</li>
					))}
				</ul>
			)}
			{labels && (
				<p className="text-xs text-muted-foreground wrap-anywhere">
					{labels.length ? labels.join(" · ") : "No classification"}
				</p>
			)}
			{song.recordingMbid && (
				<p className="text-xs text-muted-foreground">
					<ReferenceLink href={recordingLink(song.recordingMbid)}>
						MusicBrainz recording
					</ReferenceLink>
				</p>
			)}
		</div>
	);
}

function ClearEntryButton({
	disabled,
	label,
	onClick,
}: {
	disabled: boolean;
	label: string;
	onClick: () => void;
}) {
	return (
		<Button
			aria-label={label}
			disabled={disabled}
			onClick={onClick}
			size="icon-sm"
			title={label}
			variant="ghost"
		>
			<Trash2 aria-hidden />
		</Button>
	);
}

function SongRow({
	entry,
	edit,
	action,
	busy,
}: {
	entry: CatalogSongEntry;
	edit: (candidate?: string) => void;
	action: RunAction;
	busy: boolean;
}) {
	const { song } = entry;
	const classification = readSongClassification(
		song.classification ?? song.titleMetadata,
	);
	return (
		<article className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-2 py-4 @3xl/catalog:grid-cols-[minmax(0,1fr)_minmax(10rem,22%)_auto] @3xl/catalog:gap-x-6">
			<header className="col-span-full min-w-0 @3xl/catalog:col-span-1">
				<div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
					<h2 className="min-w-0 text-base font-semibold wrap-anywhere">
						{song.title || "No title saved"}
					</h2>
					{song.editedAt && <Badge variant="outline">Edited</Badge>}
				</div>
				<p className="mt-0.5 text-sm wrap-anywhere text-muted-foreground">
					{song.credits.map(({ name }) => name).join(", ") ||
						"No artist credits"}
				</p>
				{!!classification?.tags.length && (
					<div className="mt-2 flex flex-wrap gap-1">
						{classification.tags.map((tag) => (
							<Badge key={tag} variant="secondary">
								{titleTagLabels[tag]}
							</Badge>
						))}
					</div>
				)}
			</header>

			<div className="flex min-w-0 flex-col items-start gap-1 self-center text-xs text-muted-foreground @3xl/catalog:self-start @3xl/catalog:pt-1.5">
				<ReferenceLink href={youtubeVideo(entry.videoId)}>
					YouTube video
				</ReferenceLink>
				{song.recordingMbid ? (
					<ReferenceLink href={recordingLink(song.recordingMbid)}>
						MusicBrainz recording
					</ReferenceLink>
				) : entry.recordingStatus === "ambiguous" ? (
					<span className="text-foreground">Multiple MusicBrainz matches</span>
				) : entry.recordingStatus === "no_match" ? (
					"No MusicBrainz match"
				) : (
					"MusicBrainz not checked"
				)}
			</div>

			<div className="flex items-center justify-end gap-1">
				<Button
					disabled={busy}
					onClick={() => edit()}
					size="sm"
					variant="outline"
				>
					Fix details
				</Button>
				<ClearEntryButton
					disabled={busy}
					label="Clear song entry"
					onClick={() => {
						if (
							window.confirm(
								`Clear the catalog entry for “${song.title}”? Public videos can be added again during playback.`,
							)
						)
							void action(
								"clear-song",
								{ videoId: entry.videoId },
								"Song entry cleared",
								entry.videoId,
							);
					}}
				/>
			</div>

			<details className="group col-span-full min-w-0 text-xs">
				<summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm py-1 font-medium text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
					<ChevronRight aria-hidden className="size-3 group-open:rotate-90" />
					{entry.candidates.length
						? "Metadata and recording candidates"
						: "Song metadata"}
				</summary>
				<SongEntryDetails busy={busy} edit={edit} entry={entry} />
			</details>
		</article>
	);
}

function SongEntryDetails({
	entry,
	edit,
	busy,
}: {
	entry: CatalogSongEntry;
	edit: (candidate: string) => void;
	busy: boolean;
}) {
	const { song } = entry;
	const metadata = readSongTitleMetadata(song.titleMetadata);
	const classification = readSongClassification(
		song.classification ?? metadata,
	);
	const sourceFields = [
		{ label: "Original title", value: metadata?.sourceTitle },
		{
			label: "Translated title",
			value:
				metadata?.titles.translation !== metadata?.titles.original
					? metadata?.titles.translation
					: undefined,
		},
		{
			label: "Duration",
			value: metadata?.durationMs
				? formatDuration(metadata.durationMs / 1000)
				: undefined,
		},
	];
	const songFields = [
		{ label: "Alternative titles", value: song.alternativeTitles?.join(" / ") },
		{
			label: "Featured in source title",
			value: metadata?.featuredArtists.join(", "),
		},
		{
			label: "Remix styles",
			value: classification?.remixTypes
				.map((type) => remixTypeLabels[type])
				.join(", "),
		},
		{
			label: "Versions",
			value: classification?.versions
				.filter(
					(version) => !classification.tags.some((tag) => tag === version),
				)
				.join(", "),
		},
		{ label: "Mix names", value: classification?.mixNames.join(", ") },
		{
			label: "Version credits",
			value: classification?.credits
				.flatMap(({ tag, author }) =>
					author ? [`${titleTagLabels[tag]} by ${author}`] : [],
				)
				.join(", "),
		},
	];
	return (
		<div className="mt-1 grid gap-x-6 gap-y-4 rounded-lg border border-border bg-muted/25 p-3 @2xl/catalog:grid-cols-2 sm:p-4">
			<section className="min-w-0">
				<h3 className="mb-2 text-sm font-medium">YouTube source</h3>
				<dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-muted-foreground">
					<dt>Video ID</dt>
					<dd className="wrap-anywhere text-foreground">{entry.videoId}</dd>
					{sourceFields.map(
						({ label, value }) =>
							value && (
								<Fragment key={label}>
									<dt>{label}</dt>
									<dd className="wrap-anywhere text-foreground">{value}</dd>
								</Fragment>
							),
					)}
				</dl>
			</section>
			{(song.credits.length > 0 || songFields.some(({ value }) => value)) && (
				<section className="min-w-0">
					<h3 className="mb-2 text-sm font-medium">Credits and versions</h3>
					<dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-muted-foreground">
						{song.credits.length > 0 && (
							<>
								<dt>Artist credits</dt>
								<dd>
									<ul className="grid gap-1">
										{song.credits.map(
											({ name, channelId, artistMbid, role }, index) => (
												<li
													className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"
													// biome-ignore lint/suspicious/noArrayIndexKey: stored credit positions disambiguate repeated names
													key={`${name}-${channelId ?? ""}-${index}`}
												>
													<span className="wrap-anywhere text-foreground">
														{name}
													</span>
													{role && <span>{songArtistRoleLabels[role]}</span>}
													{channelId && (
														<ReferenceLink
															href={`https://www.youtube.com/channel/${channelId}`}
														>
															YouTube
														</ReferenceLink>
													)}
													<ArtistMusicBrainzLink
														artistMbid={artistMbid}
														channelId={channelId}
													/>
												</li>
											),
										)}
									</ul>
								</dd>
							</>
						)}
						{songFields.map(
							({ label, value }) =>
								value && (
									<Fragment key={label}>
										<dt>{label}</dt>
										<dd className="wrap-anywhere text-foreground">{value}</dd>
									</Fragment>
								),
						)}
					</dl>
				</section>
			)}
			{entry.candidates.length > 0 && (
				<section className="col-span-full min-w-0 border-t border-border pt-3">
					<h3 className="mb-2 text-sm font-medium">
						MusicBrainz recording candidates
					</h3>
					<ul className="flex flex-col gap-1 text-muted-foreground">
						{entry.candidates.map((id) => (
							<li
								className="flex flex-wrap items-center gap-x-3 gap-y-1"
								key={id}
							>
								<ReferenceLink href={recordingLink(id)}>{id}</ReferenceLink>
								<Button
									disabled={busy}
									onClick={() => edit(id)}
									size="xs"
									variant="outline"
								>
									Use recording
								</Button>
							</li>
						))}
					</ul>
				</section>
			)}
		</div>
	);
}

function CorrectionRow({
	entry,
	action,
	busy,
}: {
	entry: CatalogCorrectionEntry;
	action: RunAction;
	busy: boolean;
}) {
	const state =
		entry.state === "published"
			? "Published"
			: entry.state === "rejected"
				? "Rejected"
				: "Pending";
	return (
		<article className="flex flex-col gap-3 py-4">
			<header className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
				<Badge variant={entry.state === "pending" ? "secondary" : "outline"}>
					{state}
				</Badge>
				<ReferenceLink href={youtubeVideo(entry.videoId)}>
					{entry.videoId}
				</ReferenceLink>
				<span>{entry.submittedBy ?? "Former contributor"}</span>
				<time dateTime={entry.createdAt}>
					{new Date(entry.createdAt).toLocaleString()}
				</time>
			</header>
			<div className="grid gap-3 sm:grid-cols-2">
				<div className="rounded-lg border border-border p-3">
					<h2 className="mb-1 text-xs text-muted-foreground">Before</h2>
					<SongDetails song={entry.before} />
				</div>
				<div className="rounded-lg border border-border bg-muted/25 p-3">
					<h2 className="mb-1 text-xs text-muted-foreground">Correction</h2>
					<SongDetails
						showEmptyAliases={entry.proposed.alternativeTitles?.length === 0}
						song={{
							...entry.proposed,
							alternativeTitles:
								entry.proposed.alternativeTitles ??
								entry.before.alternativeTitles,
							classification:
								entry.proposed.classification ?? entry.before.classification,
							titleMetadata: entry.before.titleMetadata,
						}}
					/>
				</div>
			</div>
			{entry.proposed.reason && (
				<p className="text-sm wrap-anywhere text-muted-foreground">
					{entry.proposed.reason}
				</p>
			)}
			{entry.state === "pending" && (
				<div className="flex flex-wrap gap-2">
					<Button
						disabled={busy}
						onClick={() =>
							void action(
								"approve",
								{ id: entry.id, videoId: entry.videoId },
								"Correction published",
								entry.videoId,
							)
						}
						size="sm"
					>
						Publish correction
					</Button>
					<Button
						disabled={busy}
						onClick={() =>
							void action("reject", { id: entry.id }, "Correction rejected")
						}
						size="sm"
						variant="outline"
					>
						Reject
					</Button>
				</div>
			)}
		</article>
	);
}

function ArtistRow({
	entry,
	action,
	busy,
}: {
	entry: CatalogArtistEntry;
	action: RunAction;
	busy: boolean;
}) {
	const [unlinked] = entry.artistId ? [] : entry.channels;
	return (
		<article className="flex flex-col gap-3 py-4">
			<ArtistDetails
				action={action}
				busy={busy}
				entry={unlinked ? { ...entry, ...unlinked } : entry}
			/>
			{entry.artistId && entry.channels.length > 0 && (
				<ul
					aria-label="YouTube channels"
					className="ml-1 divide-y divide-border border-l border-border pl-3 sm:pl-4"
				>
					{entry.channels.map((channel) => (
						<li className="py-2" key={channel.channelId}>
							<ArtistDetails
								action={action}
								busy={busy}
								entry={{
									...channel,
									id: entry.id,
									musicbrainzId: entry.musicbrainzId,
								}}
								linked
							/>
						</li>
					))}
				</ul>
			)}
		</article>
	);
}

function ArtistDetails({
	entry,
	action,
	busy,
	linked = false,
}: {
	entry: Pick<
		CatalogArtistEntry,
		"id" | "name" | "alternativeNames" | "musicbrainzId" | "musicbrainzAliases"
	> & {
		channelId?: string;
	};
	action: RunAction;
	busy: boolean;
	linked?: boolean;
}) {
	const [editing, setEditing] = useState(false);
	const [name, setName] = useState(entry.name);
	const [mbid, setMbid] = useState(entry.musicbrainzId ?? "");
	const savedAliases = entry.alternativeNames ?? [];
	const [aliases, setAliases] = useState(() => catalogListDraft(savedAliases));
	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const alternativeNames = catalogListValues(aliases);
		const saved = entry.channelId
			? await action(
					"save-artist",
					{
						channelId: entry.channelId,
						name,
						musicbrainzId: catalogMusicBrainzInput(mbid, "artist"),
						...(!linked &&
							JSON.stringify(alternativeNames) !==
								JSON.stringify(savedAliases) && {
								alternativeNames,
							}),
					},
					"Channel details saved",
				)
			: await action(
					"save-artist-aliases",
					{ id: entry.id, name, alternativeNames },
					"Artist details saved",
				);
		if (saved) {
			setEditing(false);
			void refreshCatalogArtist({
				channelId: entry.channelId,
				musicbrainzId: entry.musicbrainzId ?? undefined,
			});
		}
	}
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-col gap-3 sm:flex-row sm:justify-between">
				<div className="min-w-0">
					<p className="text-sm font-medium wrap-anywhere">{entry.name}</p>
					{!linked && !!entry.alternativeNames?.length && (
						<p className="mt-1 text-sm wrap-anywhere text-muted-foreground">
							{entry.alternativeNames.join(" / ")}
						</p>
					)}
					<div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
						{entry.channelId && (
							<ReferenceLink
								href={`https://www.youtube.com/channel/${entry.channelId}`}
							>
								{entry.channelId}
							</ReferenceLink>
						)}
						{entry.musicbrainzId && !entry.channelId && (
							<ReferenceLink
								href={`https://musicbrainz.org/artist/${entry.musicbrainzId}`}
							>
								MusicBrainz artist
							</ReferenceLink>
						)}
					</div>
				</div>
				{!editing && (
					<div className="flex shrink-0 flex-wrap gap-2">
						<Button
							disabled={busy}
							onClick={() => {
								setName(entry.name);
								setMbid(entry.musicbrainzId ?? "");
								setAliases(catalogListDraft(savedAliases));
								setEditing(true);
							}}
							size="sm"
							variant="outline"
						>
							{entry.channelId ? "Edit channel" : "Edit artist"}
						</Button>
						{entry.channelId && (
							<ClearEntryButton
								disabled={busy}
								label="Clear channel entry"
								onClick={() => {
									if (
										window.confirm(
											`Clear the YouTube channel entry for “${entry.name}”?`,
										)
									)
										void action(
											"clear-artist",
											{ channelId: entry.channelId },
											"Channel entry cleared",
										).then((cleared) => {
											if (cleared)
												void refreshCatalogArtist({
													channelId: entry.channelId,
												});
										});
								}}
							/>
						)}
					</div>
				)}
			</div>
			{!linked && (
				<CatalogAliasDetails
					musicbrainzAliases={entry.musicbrainzAliases ?? undefined}
					values={savedAliases}
				/>
			)}
			{editing && (
				<form
					className="max-w-lg rounded-lg border border-border p-3"
					onSubmit={save}
				>
					<FieldGroup className="gap-3">
						{!linked && (
							<Field>
								<FieldLabel
									htmlFor={`catalog-name-${entry.channelId ?? entry.id}`}
								>
									{entry.channelId ? "Channel name" : "Artist name"}
								</FieldLabel>
								<Input
									id={`catalog-name-${entry.channelId ?? entry.id}`}
									maxLength={512}
									onChange={(e) => setName(e.target.value)}
									required
									value={name}
								/>
							</Field>
						)}
						{entry.channelId && (
							<Field>
								<FieldLabel htmlFor={`catalog-mbid-${entry.channelId}`}>
									MusicBrainz artist ID or link
								</FieldLabel>
								<Input
									id={`catalog-mbid-${entry.channelId}`}
									maxLength={160}
									onChange={(e) => setMbid(e.target.value)}
									value={mbid}
								/>
							</Field>
						)}
						{!linked && (
							<CatalogAliasField
								disabled={busy}
								kind="names"
								onChange={setAliases}
								value={aliases}
							/>
						)}
						<div className="flex gap-2">
							<Button disabled={busy || !name.trim()} size="sm">
								Save changes
							</Button>
							<Button
								disabled={busy}
								onClick={() => setEditing(false)}
								size="sm"
								type="button"
								variant="outline"
							>
								Cancel
							</Button>
						</div>
					</FieldGroup>
				</form>
			)}
		</div>
	);
}

function TimingRow({
	entry,
	action,
	busy,
}: {
	entry: CatalogTimingEntry;
	action: RunAction;
	busy: boolean;
}) {
	return (
		<article className="flex flex-col gap-3 py-4 sm:flex-row sm:justify-between">
			<div className="min-w-0">
				<div className="flex flex-wrap items-center gap-2 text-sm">
					<p className="font-medium wrap-anywhere">{entry.title}</p>
					<Badge variant="outline">
						{entry.state === "pending" ? "Pending" : "Published"}
					</Badge>
				</div>
				<div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
					<ReferenceLink
						href={`${youtubeVideo(entry.videoId)}&t=${Math.floor(entry.startMs / 1000)}`}
					>
						Listen on YouTube
					</ReferenceLink>
					<span>
						{entry.label} {formatDuration(entry.startMs / 1000)}–
						{formatDuration(entry.endMs / 1000)}
					</span>
					<span>{entry.analyzer}</span>
				</div>
			</div>
			<div className="flex shrink-0 flex-wrap gap-2">
				{entry.state === "pending" ? (
					<>
						<Button
							disabled={busy}
							onClick={() =>
								void action("approve-timing", entry, "Timing published")
							}
							size="sm"
						>
							Publish cue
						</Button>
						<Button
							disabled={busy}
							onClick={() =>
								void action("reject-timing", entry, "Timing rejected")
							}
							size="sm"
							variant="outline"
						>
							Reject
						</Button>
					</>
				) : (
					<Button
						disabled={busy}
						onClick={() => {
							if (window.confirm("Remove this published Wrapped cue?"))
								void action("clear-timing", entry, "Timing removed");
						}}
						size="sm"
						variant="ghost"
					>
						Remove cue
					</Button>
				)}
			</div>
		</article>
	);
}

function UserRow({
	entry,
	action,
	busy,
}: {
	entry: CatalogUserEntry;
	action: RunAction;
	busy: boolean;
}) {
	return (
		<article className="flex flex-wrap items-center justify-between gap-3 py-4">
			<div className="min-w-0">
				<div className="flex flex-wrap items-center gap-2 text-sm">
					<p className="font-medium break-all">{entry.email}</p>
					{entry.trusted && <Badge variant="outline">Trusted</Badge>}
				</div>
				<p className="mt-1 text-xs text-muted-foreground">
					{entry.corrections}{" "}
					{entry.corrections === 1 ? "correction" : "corrections"}
				</p>
			</div>
			<Button
				disabled={busy}
				onClick={() =>
					void action(
						entry.trusted ? "untrust" : "trust",
						{ userId: entry.id },
						entry.trusted ? "Trust revoked" : "User trusted",
					)
				}
				size="sm"
				variant="outline"
			>
				{entry.trusted ? "Revoke trust" : "Trust user"}
			</Button>
		</article>
	);
}
