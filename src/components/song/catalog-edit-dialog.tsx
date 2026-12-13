import { Dialog } from "@base-ui/react/dialog";
import {
	ArrowDown,
	ArrowUp,
	Link2,
	Music2,
	PencilLine,
	Plus,
	X,
} from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
	Field,
	FieldDescription,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
	type CatalogCredit,
	type CatalogTrack,
	isCatalogChannelId,
	isPublishedCatalogTrack,
	refreshCatalogTrack,
} from "@/lib/music/catalog";
import {
	type CatalogTitleEntry,
	catalogEntryValues,
	inferLanguageFromScript,
	mergeCatalogNameEntries,
	normalizeCatalogLanguage,
	normalizeCatalogNameEntries,
} from "@/lib/music/catalog-aliases";
import {
	type CorrectionCredit,
	catalogMusicBrainzInput,
	inheritedCorrectionCreditChannel,
	type SongCatalogSnapshot,
	submitSongCorrection,
} from "@/lib/music/catalog-moderation";
import { provisionalArtistCredits } from "@/lib/music/catalog-song";
import { mbid } from "@/lib/music/musicbrainz";
import type { Song } from "@/lib/music/song";
import {
	readSongArtistRole,
	songArtistRoleLabels,
} from "@/lib/music/song-artist-role";
import {
	displayEditedSongTitle,
	readSongClassification,
	songTitleParts,
	songVersions,
} from "@/lib/music/song-title-metadata";
import { useCatalogTrack } from "@/lib/music/use-catalog-track";
import { useSettings } from "@/lib/stores/settings";
import { showToast } from "@/lib/stores/toast";
import { proxiedImageUrl } from "@/lib/utils/tauri";
import {
	displayArtistName,
	splitDualTitle,
	type TitleMode,
} from "@/lib/utils/title";
import {
	ArtistEditDialog,
	CatalogExternalLink,
	channelIdFromInput,
} from "./artist-edit-dialog";
import { creditSeparator } from "./artist-link";
import {
	catalogSelectClass,
	LocalizedNameListField,
	nameRows,
	PrimaryNameFields,
} from "./catalog-alias-field";
import {
	CatalogClassificationFields,
	classificationDraft,
	classificationFromDraft,
} from "./catalog-classification-fields";
import { CatalogYouTubeSource } from "./catalog-youtube-source";
import { SongTitlePreview } from "./song-title";

function newCredit(credit: CorrectionCredit, index: number, artistId?: string) {
	return {
		...credit,
		key: crypto.randomUUID(),
		role:
			readSongArtistRole(credit.role) ??
			(index === 0 ? ("primary" as const) : ("additional" as const)),
		artistId,
	};
}
type EditorCredit = ReturnType<typeof newCredit>;

function localDetails(song: Song): SongCatalogSnapshot {
	const parts = songTitleParts(
		song.title,
		"both",
		true,
		song.artist,
		song.upload,
	);
	const pair = splitDualTitle(parts.main);
	const title = pair?.original || parts.main || song.title;
	const translation: CatalogTitleEntry[] = pair
		? [{ value: pair.translation, type: "translation" }]
		: [];
	return {
		title,
		titleType: song.titleType,
		titleLanguage: song.titleLanguage ?? inferLanguageFromScript(title),
		alternativeTitleEntries: mergeCatalogNameEntries(
			[song.alternativeTitleEntries, translation],
			song.alternativeTitles,
			title,
		),
		credits: provisionalArtistCredits(song).map(
			({ name, role, youtubeId }) => ({ name, role, channelId: youtubeId }),
		),
		classification: {
			...songVersions(song.title, song.description),
			credits: parts.credits,
		},
	};
}

export function songDraft(
	song: Song,
	initial?: SongCatalogSnapshot,
	track?: CatalogTrack,
	candidate?: string,
) {
	const published =
		!initial && isPublishedCatalogTrack(track) ? track : undefined;
	const source: SongCatalogSnapshot =
		initial ??
		(published
			? {
					...published,
					recordingMbid: published.recording,
					classification: published.classificationOverride,
					credits: published.credits.map((credit) => ({
						name: credit.name,
						role: credit.role,
						channelId: credit.channelFromArtist ? undefined : credit.youtubeId,
						artistMbid: credit.musicbrainzIdFromChannel
							? undefined
							: credit.musicbrainzId,
					})),
				}
			: localDetails(song));
	// Automatic bilingual titles may already have both halves in the entry list.
	const titles = source.titleMetadata?.titles;
	const dual =
		!source.editedAt &&
		!source.titleType &&
		titles &&
		titles.original !== titles.translation
			? titles
			: undefined;
	const title = dual?.original ?? source.title;
	const translated: CatalogTitleEntry[] = dual
		? [{ type: "translation", value: dual.translation }]
		: [];
	const credits = source.credits.length ? source.credits : [{ name: "" }];
	const classification = classificationDraft(
		readSongClassification(source.classification) ??
			readSongClassification(source.titleMetadata),
	);
	return {
		title,
		titleType: source.titleType ?? "original",
		titleLanguage: source.titleLanguage ?? "",
		entries: nameRows(
			mergeCatalogNameEntries(
				[source.alternativeTitleEntries, translated],
				source.alternativeTitles ?? [],
				title,
			),
		),
		credits: credits.map((credit, index) =>
			newCredit(credit, index, published?.credits[index]?.artistId),
		),
		recording: candidate ?? source.recordingMbid ?? "",
		editedAt: source.editedAt ?? null,
		originalClassification: classificationFromDraft(classification),
		classification,
		reason: "",
	};
}

function creditIdentity(credit: EditorCredit, known: CatalogCredit[]) {
	const channelId = channelIdFromInput(credit.channelId);
	const artistMbid = mbid(
		catalogMusicBrainzInput(credit.artistMbid ?? "", "artist"),
	);
	const artist =
		known.find(
			(item) => credit.artistId && item.artistId === credit.artistId,
		) ??
		known.find(
			(item) =>
				(channelId &&
					item.youtubeId === channelId &&
					(!artistMbid || artistMbid === item.musicbrainzId)) ||
				(!channelId && artistMbid && item.musicbrainzId === artistMbid),
		);
	return {
		artist,
		channelId: channelId ?? inheritedCorrectionCreditChannel(credit, known),
		artistMbid: artistMbid ?? artist?.musicbrainzId,
	};
}
function ArtistYouTubeChannelField({
	credit,
	knownCredits,
	disabled,
	onChange,
}: {
	credit: EditorCredit;
	knownCredits: CatalogCredit[];
	disabled: boolean;
	onChange: (value: string) => void;
}) {
	const inherited = inheritedCorrectionCreditChannel(credit, knownCredits);
	const fieldId = `${credit.key}-channel`;
	const descriptionId = `${fieldId}-inherited`;
	return (
		<Field>
			<FieldLabel htmlFor={fieldId}>YouTube channel (optional)</FieldLabel>
			<Input
				aria-describedby={inherited ? descriptionId : undefined}
				disabled={disabled}
				id={fieldId}
				maxLength={120}
				onChange={(event) => onChange(event.target.value)}
				placeholder={
					inherited ? "Override channel ID or link" : "Channel ID or link"
				}
				value={credit.channelId ?? ""}
			/>
			{inherited && (
				<FieldDescription className="wrap-anywhere" id={descriptionId}>
					Linked through MusicBrainz.{" "}
					<a
						className="underline"
						href={`https://music.youtube.com/channel/${inherited}`}
						rel="noreferrer"
						target="_blank"
					>
						{inherited}
					</a>
				</FieldDescription>
			)}
		</Field>
	);
}

function ArtistMusicBrainzField({
	credit,
	knownCredits,
	disabled,
	onChange,
}: {
	credit: EditorCredit;
	knownCredits: CatalogCredit[];
	disabled: boolean;
	onChange: (value: string) => void;
}) {
	const channel = channelIdFromInput(credit.channelId);
	const inherited =
		!credit.artistMbid?.trim() && channel
			? knownCredits.find(
					(candidate) =>
						candidate.youtubeId === channel &&
						candidate.musicbrainzIdFromChannel,
				)
			: undefined;
	const fieldId = `${credit.key}-mbid`;
	return (
		<Field>
			<FieldLabel htmlFor={fieldId}>MusicBrainz artist (optional)</FieldLabel>
			<Input
				disabled={disabled}
				id={fieldId}
				maxLength={160}
				onChange={(event) => onChange(event.target.value)}
				placeholder="Artist ID or link"
				value={credit.artistMbid ?? ""}
			/>
			{inherited?.musicbrainzId && (
				<FieldDescription>
					Linked through the YouTube channel.{" "}
					<a
						className="underline"
						href={`https://musicbrainz.org/artist/${inherited.musicbrainzId}`}
						rel="noreferrer"
						target="_blank"
					>
						View {inherited.canonicalName || inherited.name} on MusicBrainz
					</a>
				</FieldDescription>
			)}
		</Field>
	);
}

function CreditRow({
	credit,
	index,
	total,
	knownCredits,
	disabled,
	onChange,
	onMove,
	onRemove,
	onEdit,
	focus,
}: {
	credit: EditorCredit;
	index: number;
	total: number;
	knownCredits: CatalogCredit[];
	disabled: boolean;
	onChange: (patch: Partial<EditorCredit>) => void;
	onMove: (offset: number) => void;
	onRemove: () => void;
	onEdit: () => void;
	focus: (input: HTMLInputElement | null) => void;
}) {
	const [links, setLinks] = useState(false);
	const { artist, channelId, artistMbid } = creditIdentity(
		credit,
		knownCredits,
	);
	const aliases = artist?.alternativeNames?.join(" / ");
	const linked = !!(artistMbid || isCatalogChannelId(channelId));
	const label = credit.name.trim() || `artist ${index + 1}`;
	return (
		<li className="grid gap-1 py-2 first:pt-0 last:pb-0">
			<div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-1.5 sm:grid-cols-[minmax(0,1fr)_8rem_auto]">
				<Input
					aria-label={`Artist ${index + 1} name`}
					className="col-span-2 h-8 sm:col-span-1"
					maxLength={512}
					onChange={(event) => onChange({ name: event.target.value })}
					placeholder="Artist name"
					ref={focus}
					required
					value={credit.name}
				/>
				<select
					aria-label={`Role for ${label}`}
					className={catalogSelectClass}
					onChange={(event) =>
						onChange({
							role: readSongArtistRole(event.target.value) ?? "additional",
						})
					}
					value={credit.role}
				>
					{Object.entries(songArtistRoleLabels).map(([role, label]) => (
						<option key={role} value={role}>
							{role === "additional" ? "Artist" : label}
						</option>
					))}
				</select>
				<div className="flex items-center">
					<Button
						aria-label={`Move ${label} up`}
						disabled={index === 0 || disabled}
						onClick={() => onMove(-1)}
						size="icon-sm"
						title="Move up"
						type="button"
						variant="ghost"
					>
						<ArrowUp />
					</Button>
					<Button
						aria-label={`Move ${label} down`}
						disabled={index === total - 1 || disabled}
						onClick={() => onMove(1)}
						size="icon-sm"
						title="Move down"
						type="button"
						variant="ghost"
					>
						<ArrowDown />
					</Button>
					<Button
						aria-label={`Remove ${label}`}
						disabled={total === 1 || disabled}
						onClick={onRemove}
						size="icon-sm"
						title="Remove artist"
						type="button"
						variant="ghost"
					>
						<X />
					</Button>
				</div>
			</div>
			<div className="flex min-w-0 items-center gap-1 text-muted-foreground">
				<span className="min-w-0 flex-1 truncate pl-2 text-xs" title={aliases}>
					{aliases}
				</span>
				{(linked || artist?.artistId || credit.artistId) && (
					<Button onClick={onEdit} size="xs" type="button" variant="ghost">
						<PencilLine />
						Edit artist
					</Button>
				)}
				<Button
					aria-expanded={links}
					onClick={() => setLinks(!links)}
					size="xs"
					type="button"
					variant="ghost"
				>
					<Link2 />
					Links
					{linked && (
						<span
							aria-label="Linked"
							className="size-1.5 rounded-full bg-primary"
							role="img"
						/>
					)}
				</Button>
			</div>
			{links && (
				<div className="mt-1 grid gap-2 sm:grid-cols-2">
					<ArtistYouTubeChannelField
						credit={credit}
						disabled={disabled}
						knownCredits={knownCredits}
						onChange={(channelId) =>
							onChange({ channelId, artistId: undefined })
						}
					/>
					<ArtistMusicBrainzField
						credit={credit}
						disabled={disabled}
						knownCredits={knownCredits}
						onChange={(artistMbid) =>
							onChange({ artistMbid, artistId: undefined })
						}
					/>
				</div>
			)}
		</li>
	);
}

function previewCredits(
	credits: EditorCredit[],
	knownCredits: CatalogCredit[],
	mode: TitleMode,
) {
	return credits
		.map((credit, index) => {
			const { artist } = creditIdentity(credit, knownCredits);
			const name = credit.name.trim() || "Artist name";
			const label = displayArtistName(
				name,
				mode,
				artist?.alternativeNames,
				name === artist?.name ? artist.canonicalName : undefined,
				artist,
			);
			const separator = creditSeparator(credit.role, credits[index - 1]);
			return separator + label;
		})
		.join("");
}

export function CatalogEditDialog({
	song,
	initial,
	candidate,
	onClose,
	onSaved,
}: {
	song: Song;
	initial?: SongCatalogSnapshot;
	candidate?: string;
	onClose: () => void;
	onSaved?: () => void;
}) {
	const id = useId();
	const [{ titleMode }] = useSettings();
	const track = useCatalogTrack(song.id);
	const knownCredits = isPublishedCatalogTrack(track) ? track.credits : [];
	const [draft, setDraft] = useState(() =>
		songDraft(song, initial, track, candidate),
	);
	const [sourceOpened, setSourceOpened] = useState(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const [editing, setEditing] = useState<EditorCredit>();
	const dirty = useRef(false);
	const focus = useRef<string>(undefined);
	const advanced = useRef<HTMLDetailsElement>(null);

	useEffect(() => {
		void refreshCatalogTrack(song.id);
	}, [song.id]);
	useEffect(() => {
		if (!initial && !dirty.current && isPublishedCatalogTrack(track))
			setDraft(songDraft(song, undefined, track, candidate));
	}, [song, initial, track, candidate]);

	function update(change: Partial<typeof draft>) {
		dirty.current = true;
		setDraft((previous) => ({ ...previous, ...change }));
	}
	const { credits, classification } = draft;
	const title = draft.title.trim();
	const titleLanguage = normalizeCatalogLanguage(draft.titleLanguage);
	const alternativeTitleEntries = normalizeCatalogNameEntries(
		draft.entries,
		title,
	);
	const alternativeTitles = catalogEntryValues(alternativeTitleEntries, title);
	const display = (mode: TitleMode) =>
		displayEditedSongTitle(title, mode, alternativeTitles, {
			titleType: draft.titleType,
			titleLanguage,
			alternativeTitleEntries,
		});
	const main = display(titleMode);
	const secondary =
		titleMode === "both"
			? undefined
			: display(titleMode === "original" ? "translation" : "original");
	const version = classificationFromDraft(classification);
	const recording = catalogMusicBrainzInput(draft.recording, "recording");
	const recordingId = mbid(recording);
	const identity = editing && creditIdentity(editing, knownCredits);

	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (saving || editing) return;
		if (recording && !recordingId) {
			if (advanced.current) advanced.current.open = true;
			setError("Enter a MusicBrainz recording ID or link.");
			return;
		}
		dirty.current = true;
		setSaving(true);
		setError("");
		try {
			const changed =
				JSON.stringify(version) !==
				JSON.stringify(draft.originalClassification);
			const { status } = await submitSongCorrection(song.id, draft.editedAt, {
				title,
				titleLanguage: titleLanguage ?? null,
				titleType: draft.titleType,
				alternativeTitleEntries,
				alternativeTitles,
				recordingMbid: recordingId ?? null,
				credits: credits.map(({ name, role, channelId, artistMbid }) => ({
					name: name.trim(),
					role,
					channelId: channelIdFromInput(channelId),
					artistMbid:
						catalogMusicBrainzInput(artistMbid ?? "", "artist") ?? undefined,
				})),
				...(changed && { classification: version }),
				reason: draft.reason.trim(),
			});
			if (status === "published") await refreshCatalogTrack(song.id);
			showToast(
				status === "published"
					? "Song details saved"
					: status === "unchanged"
						? "Song details are already up to date"
						: "Song details sent for review",
			);
			onSaved?.();
			onClose();
		} catch (error) {
			setError(
				error instanceof Error ? error.message : "Could not save song details.",
			);
		} finally {
			setSaving(false);
		}
	}
	return (
		<Dialog.Root
			onOpenChange={(open) => {
				if (!open && !saving && !editing) onClose();
			}}
			open
		>
			<Dialog.Portal>
				<Dialog.Backdrop className="ui-backdrop fixed inset-0 z-100 bg-black/50 backdrop-blur-xs" />
				<Dialog.Popup className="ui-popup fixed top-1/2 left-1/2 z-100 flex max-h-[90dvh] w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-popover shadow-2xl outline-none">
					<header className="flex items-start justify-between gap-4 px-4 pt-4 sm:px-5">
						<div>
							<Dialog.Title className="text-base font-semibold">
								Fix song details
							</Dialog.Title>
							<Dialog.Description className="mt-1 text-sm text-muted-foreground">
								Fix how this song is named and credited for everyone.
							</Dialog.Description>
						</div>
						<Dialog.Close
							render={
								<Button
									aria-label="Close"
									disabled={saving}
									size="icon-sm"
									variant="ghost"
								/>
							}
						>
							<X />
						</Dialog.Close>
					</header>
					<Tabs
						className="min-h-0 gap-0"
						defaultValue="details"
						onValueChange={(value) => {
							if (value === "source") setSourceOpened(true);
						}}
					>
						<div className="shrink-0 border-b border-border px-4 py-3 sm:px-5">
							<TabsList aria-label="Song details">
								<TabsTrigger disabled={saving} value="details">
									Details
								</TabsTrigger>
								<TabsTrigger disabled={saving} value="source">
									YouTube source
								</TabsTrigger>
							</TabsList>
						</div>
						<TabsContent
							className="flex min-h-0 flex-col data-[hidden]:hidden"
							keepMounted
							value="details"
						>
							<form className="flex min-h-0 flex-col" onSubmit={save}>
								<div className="min-h-0 overflow-y-auto p-4 sm:px-5">
									<FieldSet className="min-w-0 gap-4" disabled={saving}>
										<section
											aria-label="Song preview"
											className="flex items-center gap-3 rounded-xl bg-muted/60 p-3"
										>
											{song.thumbnail ? (
												<img
													alt=""
													className="size-12 shrink-0 rounded-lg object-cover"
													src={proxiedImageUrl(song.thumbnail, 96)}
												/>
											) : (
												<Music2
													aria-hidden
													className="mx-3 size-6 shrink-0 text-muted-foreground"
												/>
											)}
											<div className="min-w-0 wrap-anywhere">
												<p className="text-base font-semibold">
													<SongTitlePreview
														main={main || "Song title"}
														{...version}
													/>
												</p>
												{secondary && main !== secondary && (
													<p className="text-xs text-muted-foreground">
														{titleMode === "original"
															? "Translation"
															: "Original"}{" "}
														· {secondary}
													</p>
												)}
												<p className="text-sm text-muted-foreground">
													{previewCredits(credits, knownCredits, titleMode)}
												</p>
											</div>
										</section>
										<div className="grid gap-2">
											<Field>
												<FieldLabel htmlFor={id}>Song title</FieldLabel>
												<Input
													id={id}
													maxLength={512}
													onChange={(event) =>
														update({ title: event.target.value })
													}
													required
													value={draft.title}
												/>
											</Field>
											<PrimaryNameFields
												kind="title"
												language={draft.titleLanguage}
												onLanguage={(titleLanguage) =>
													update({ titleLanguage })
												}
												onType={(titleType) => update({ titleType })}
												type={draft.titleType}
											/>
										</div>
										<LocalizedNameListField
											kind="title"
											onChange={(entries) => update({ entries })}
											primary={title}
											value={draft.entries}
										/>
										<div className="border-y border-border py-4">
											<FieldSet className="min-w-0 gap-2">
												<FieldLegend>Artists</FieldLegend>
												<ol className="divide-y divide-border">
													{credits.map((credit, index) => (
														<CreditRow
															credit={credit}
															disabled={saving}
															focus={(input) => {
																if (input && focus.current === credit.key) {
																	focus.current = undefined;
																	input.focus();
																}
															}}
															index={index}
															key={credit.key}
															knownCredits={knownCredits}
															onChange={(patch) =>
																update({
																	credits: credits.map((item) =>
																		item === credit
																			? { ...item, ...patch }
																			: item,
																	),
																})
															}
															onEdit={() => setEditing(credit)}
															onMove={(offset) => {
																const next = [...credits];
																next.splice(index, 1);
																next.splice(index + offset, 0, credit);
																update({ credits: next });
															}}
															onRemove={() => {
																focus.current = (
																	credits[index + 1] ?? credits[index - 1]
																)?.key;
																update({
																	credits: credits.filter(
																		(item) => item !== credit,
																	),
																});
															}}
															total={credits.length}
														/>
													))}
												</ol>
												<Button
													className="self-start"
													disabled={saving || credits.length >= 32}
													onClick={() => {
														const credit = newCredit(
															{ name: "" },
															credits.length,
														);
														focus.current = credit.key;
														update({ credits: [...credits, credit] });
													}}
													size="sm"
													type="button"
													variant="outline"
												>
													<Plus data-icon="inline-start" />
													Add artist
												</Button>
											</FieldSet>
										</div>
										<CatalogClassificationFields
											disabled={saving}
											onChange={(classification) => update({ classification })}
											value={classification}
										/>
										<details
											className="border-t border-border pt-3"
											open={!!candidate}
											ref={advanced}
										>
											<summary className="w-fit cursor-pointer text-sm font-medium">
												Advanced &amp; links
											</summary>
											<div className="mt-3 grid gap-3">
												<Field>
													<FieldLabel htmlFor={`${id}-recording`}>
														MusicBrainz recording
													</FieldLabel>
													<Input
														id={`${id}-recording`}
														maxLength={160}
														onChange={(event) =>
															update({ recording: event.target.value })
														}
														placeholder="Recording ID or link"
														value={draft.recording}
													/>
													<FieldDescription>
														{track?.recordingStatus === "ambiguous"
															? "Multiple recordings matched. Choose the recording for this version."
															: track?.recordingStatus === "no_match"
																? "No verified recording matched."
																: "Use the recording for this version of the song."}
													</FieldDescription>
													{recordingId && (
														<CatalogExternalLink
															href={
																"https://musicbrainz.org/recording/" +
																recordingId
															}
															label="View recording on MusicBrainz"
														/>
													)}
												</Field>
												<Field>
													<FieldLabel htmlFor={`${id}-reason`}>
														Note for reviewers (optional)
													</FieldLabel>
													<Input
														id={`${id}-reason`}
														maxLength={1000}
														onChange={(event) =>
															update({ reason: event.target.value })
														}
														placeholder="What changed and why?"
														value={draft.reason}
													/>
												</Field>
											</div>
										</details>
									</FieldSet>
								</div>
								<footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-4 sm:px-5">
									{error && (
										<p
											className="mr-auto text-sm text-destructive wrap-anywhere"
											role="alert"
										>
											{error}
										</p>
									)}
									<Button
										disabled={saving}
										onClick={onClose}
										type="button"
										variant="ghost"
									>
										Cancel
									</Button>
									<Button
										disabled={
											saving ||
											!title ||
											credits.some((credit) => !credit.name.trim())
										}
										type="submit"
									>
										{saving ? "Saving…" : "Save changes"}
									</Button>
								</footer>
							</form>
						</TabsContent>
						<TabsContent
							className="min-h-0 overflow-y-auto p-4 sm:px-5"
							keepMounted
							value="source"
						>
							{sourceOpened && (
								<CatalogYouTubeSource key={song.id} videoId={song.id} />
							)}
						</TabsContent>
					</Tabs>
					{editing && identity && (
						<ArtistEditDialog
							artistId={identity.artist?.artistId ?? editing.artistId}
							channelId={
								isCatalogChannelId(identity.channelId)
									? identity.channelId
									: undefined
							}
							initial={{
								...identity.artist,
								// Published credit entries already include the effective MusicBrainz aliases.
								musicbrainzAliases: identity.artist?.alternativeNameEntries
									? undefined
									: identity.artist?.musicbrainzAliases,
								name: identity.artist?.canonicalName ?? editing.name,
								musicbrainzId: identity.artistMbid,
							}}
							initialName={editing.name}
							onClose={() => setEditing(undefined)}
							onSaved={() => void refreshCatalogTrack(song.id)}
						/>
					)}
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
