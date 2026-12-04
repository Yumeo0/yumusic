import {
	ArrowLeft,
	ChevronLeft,
	ChevronRight,
	ExternalLink,
	Search,
} from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { CatalogEditDialog } from "@/components/song/catalog-edit-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { refreshCatalogTrack } from "@/lib/music/catalog";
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
	type SongCorrectionData,
	updateCatalogAdmin,
	useCatalogAdmin,
} from "@/lib/music/catalog-moderation";
import {
	readSongTitleMetadata,
	remixTypeLabels,
} from "@/lib/music/song-title-metadata";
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
			{children}
			<ExternalLink aria-hidden className="size-3" />
		</a>
	);
}

const youtubeVideo = (id: string) => `https://music.youtube.com/watch?v=${id}`;
const recordingLink = (id: string) => `https://musicbrainz.org/recording/${id}`;

export default function CatalogAdminPage() {
	const [settings] = useSettings();
	const owner = useCatalogAdmin(settings.developerMode);
	if (!settings.developerMode) return <Navigate replace to="/settings" />;
	return (
		<main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-6 sm:px-8">
			<header className="flex flex-col gap-3">
				<Button
					className="self-start"
					render={<Link to="/settings" />}
					size="sm"
					variant="ghost"
				>
					<ArrowLeft data-icon="inline-start" />
					Settings
				</Button>
				<h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
					Music catalog
				</h1>
			</header>
			{owner ? (
				<CatalogBrowser key={owner} owner={owner} />
			) : (
				<p className="text-sm text-muted-foreground" role="status">
					{owner === undefined
						? "Checking catalog access…"
						: "Sign in to account sync with the administrator Google account."}
				</p>
			)}
		</main>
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
		<Tabs onValueChange={switchSection} value={section}>
			<TabsList
				aria-label="Catalog section"
				className="h-auto max-w-full flex-wrap justify-start"
				variant="line"
			>
				{Object.entries(sections).map(([id, name]) => (
					<TabsTrigger key={id} value={id}>
						{name}
					</TabsTrigger>
				))}
			</TabsList>
			<TabsContent className="flex flex-col gap-5" value={section}>
				{section === "users" && (
					<p className="text-sm text-muted-foreground">
						Trusted users’ future corrections and Wrapped timings publish
						automatically.
					</p>
				)}
				<form className="flex items-end gap-2" onSubmit={search}>
					<Field className="min-w-0 max-w-lg flex-1">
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
					<div className="divide-y divide-border border-y border-border">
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
									key={entry.channelId ?? entry.id}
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

function SongDetails({ song }: { song: Partial<SongCorrectionData> }) {
	return (
		<div className="flex min-w-0 flex-col gap-1 text-sm">
			<p className="font-medium wrap-anywhere">
				{song.title || "No title saved"}
			</p>
			{!!song.credits?.length && (
				<ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
					{song.credits.map(({ name, channelId, artistMbid }, index) => (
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
							{artistMbid && (
								<ReferenceLink
									href={`https://musicbrainz.org/artist/${artistMbid}`}
								>
									MusicBrainz
								</ReferenceLink>
							)}
						</li>
					))}
				</ul>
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
	const metadata = readSongTitleMetadata(entry.song.titleMetadata);
	return (
		<article className="flex flex-col gap-3 py-4 sm:flex-row sm:justify-between">
			<div className="min-w-0 flex-1">
				<div className="mb-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
					<ReferenceLink href={youtubeVideo(entry.videoId)}>
						{entry.videoId}
					</ReferenceLink>
					{entry.song.editedAt && <Badge variant="outline">Edited</Badge>}
					{entry.recordingStatus === "ambiguous" && (
						<Badge variant="secondary">Ambiguous recording</Badge>
					)}
				</div>
				<SongDetails song={entry.song} />
				{metadata && (
					<details className="mt-3 text-xs text-muted-foreground">
						<summary className="cursor-pointer text-foreground">
							Derived metadata
						</summary>
						<dl className="mt-2 grid gap-2 sm:grid-cols-[auto_1fr]">
							<dt>YouTube title</dt>
							<dd className="wrap-anywhere">{metadata.sourceTitle}</dd>
							{metadata.titles.translation !== metadata.titles.original && (
								<>
									<dt>Translated title</dt>
									<dd className="wrap-anywhere">
										{metadata.titles.translation}
									</dd>
								</>
							)}
							{metadata.tags.length > 0 && (
								<>
									<dt>Tags</dt>
									<dd className="capitalize">{metadata.tags.join(", ")}</dd>
								</>
							)}
							{metadata.remixTypes.length > 0 && (
								<>
									<dt>Remix types</dt>
									<dd>
										{metadata.remixTypes
											.map((type) => remixTypeLabels[type])
											.join(", ")}
									</dd>
								</>
							)}
							{metadata.versions.length > 0 && (
								<>
									<dt>Version qualifiers</dt>
									<dd className="capitalize">{metadata.versions.join(", ")}</dd>
								</>
							)}
							{metadata.mixNames.length > 0 && (
								<>
									<dt>Mix names</dt>
									<dd className="wrap-anywhere">
										{metadata.mixNames.join(", ")}
									</dd>
								</>
							)}
							{metadata.credits.some(({ author }) => !!author) && (
								<>
									<dt>Version credits</dt>
									<dd className="wrap-anywhere">
										{metadata.credits
											.flatMap(({ tag, author }) =>
												author ? [`${author} (${tag})`] : [],
											)
											.join(", ")}
									</dd>
								</>
							)}
							{metadata.featuredArtists.length > 0 && (
								<>
									<dt>Featured artists</dt>
									<dd className="wrap-anywhere">
										{metadata.featuredArtists.join(", ")}
									</dd>
								</>
							)}
							{metadata.durationMs > 0 && (
								<>
									<dt>Duration</dt>
									<dd>{formatDuration(metadata.durationMs / 1000)}</dd>
								</>
							)}
						</dl>
					</details>
				)}
				{!!entry.candidates.length && (
					<ul className="mt-3 flex flex-col gap-1 text-xs text-muted-foreground">
						{entry.candidates.map((id) => (
							<li className="flex flex-wrap items-center gap-2" key={id}>
								<ReferenceLink href={recordingLink(id)}>{id}</ReferenceLink>
								<Button
									disabled={busy}
									onClick={() => edit(id)}
									size="xs"
									variant="ghost"
								>
									Use recording
								</Button>
							</li>
						))}
					</ul>
				)}
			</div>
			<div className="flex shrink-0 flex-wrap gap-2">
				<Button
					disabled={busy}
					onClick={() => edit()}
					size="sm"
					variant="outline"
				>
					Fix details
				</Button>
				<Button
					disabled={busy}
					onClick={() => {
						if (
							window.confirm(
								`Clear the catalog entry for “${entry.song.title}”? Public videos can be added again during playback.`,
							)
						)
							void action(
								"clear-song",
								{ videoId: entry.videoId },
								"Song entry cleared",
								entry.videoId,
							);
					}}
					size="sm"
					variant="ghost"
				>
					Clear entry
				</Button>
			</div>
		</article>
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
					<SongDetails song={entry.proposed} />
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
								{ id: entry.id },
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
	const [editing, setEditing] = useState(false);
	const [name, setName] = useState(entry.name);
	const [mbid, setMbid] = useState(entry.musicbrainzId ?? "");
	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (
			await action(
				"save-artist",
				{
					channelId: entry.channelId,
					name,
					musicbrainzId: catalogMusicBrainzInput(mbid, "artist"),
				},
				"Artist link saved",
			)
		)
			setEditing(false);
	}
	return (
		<article className="flex flex-col gap-3 py-4">
			<div className="flex flex-col gap-3 sm:flex-row sm:justify-between">
				<div className="min-w-0">
					<p className="text-sm font-medium wrap-anywhere">{entry.name}</p>
					<div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
						{entry.channelId && (
							<ReferenceLink
								href={`https://www.youtube.com/channel/${entry.channelId}`}
							>
								{entry.channelId}
							</ReferenceLink>
						)}
						{entry.musicbrainzId && (
							<ReferenceLink
								href={`https://musicbrainz.org/artist/${entry.musicbrainzId}`}
							>
								MusicBrainz artist
							</ReferenceLink>
						)}
					</div>
				</div>
				{entry.channelId && !editing && (
					<div className="flex shrink-0 flex-wrap gap-2">
						<Button
							disabled={busy}
							onClick={() => {
								setName(entry.name);
								setMbid(entry.musicbrainzId ?? "");
								setEditing(true);
							}}
							size="sm"
							variant="outline"
						>
							Edit artist link
						</Button>
						<Button
							disabled={busy}
							onClick={() => {
								if (
									window.confirm(`Clear the catalog entry for “${entry.name}”?`)
								)
									void action(
										"clear-artist",
										{ channelId: entry.channelId },
										"Artist entry cleared",
									);
							}}
							size="sm"
							variant="ghost"
						>
							Clear entry
						</Button>
					</div>
				)}
			</div>
			{editing && (
				<form
					className="max-w-lg rounded-lg border border-border p-3"
					onSubmit={save}
				>
					<FieldGroup className="gap-3">
						<Field>
							<FieldLabel htmlFor={`catalog-name-${entry.channelId}`}>
								Artist name
							</FieldLabel>
							<Input
								id={`catalog-name-${entry.channelId}`}
								maxLength={512}
								onChange={(e) => setName(e.target.value)}
								required
								value={name}
							/>
						</Field>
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
						<div className="flex gap-2">
							<Button disabled={busy || !name.trim()} size="sm">
								Save artist link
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
		</article>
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
