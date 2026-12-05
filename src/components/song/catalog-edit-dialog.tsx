import { Dialog } from "@base-ui/react/dialog";
import { Plus, X } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
	type CatalogCredit,
	catalogNeedsEnrichment,
	catalogSongPending,
	isPublishedCatalogTrack,
	refreshCatalogTrack,
} from "@/lib/music/catalog";
import {
	type CatalogMusicBrainzAlias,
	catalogAliases,
	withoutYouTubeTopicAliases,
} from "@/lib/music/catalog-aliases";
import {
	type CorrectionCredit,
	catalogMusicBrainzInput,
	inheritedCorrectionCreditChannel,
	type SongCatalogSnapshot,
	submitSongCorrection,
} from "@/lib/music/catalog-moderation";
import { applyCatalogSong } from "@/lib/music/catalog-song";
import type { Song } from "@/lib/music/song";
import {
	readSongArtistRole,
	songArtistRoleLabels,
} from "@/lib/music/song-artist-role";
import { readSongClassification } from "@/lib/music/song-title-metadata";
import { useCatalogTrack } from "@/lib/music/use-catalog-track";
import { showToast } from "@/lib/stores/toast";
import { pendingSongDetails, pendingSongLinks } from "./artist-link";
import { CatalogAliasDetails, CatalogAliasField } from "./catalog-alias-field";
import {
	CatalogClassificationFields,
	classificationDraft,
	classificationFromDraft,
} from "./catalog-classification-fields";
import { catalogListDraft, catalogListValues } from "./catalog-list-field";
import { CatalogYouTubeSource } from "./catalog-youtube-source";

type EditorCredit = CorrectionCredit & {
	key: string;
	alternativeNames?: string[];
	musicbrainzAliases?: CatalogMusicBrainzAlias[];
};
const newCredit = (credit: Omit<EditorCredit, "key">): EditorCredit => ({
	...credit,
	key: crypto.randomUUID(),
});

function channelIdFromInput(value?: string) {
	return (
		value
			?.trim()
			.replace(/^https?:\/\/(?:www\.|music\.)?youtube\.com\/channel\//i, "")
			.replace(/\/$/, "") || undefined
	);
}

function ArtistCreditAliases({
	credit,
	knownCredits,
}: {
	credit: EditorCredit;
	knownCredits: CatalogCredit[];
}) {
	const artistMbid = catalogMusicBrainzInput(credit.artistMbid ?? "", "artist");
	const channelId = channelIdFromInput(credit.channelId);
	const known = knownCredits.find(
		(candidate) =>
			(artistMbid && candidate.musicbrainzId === artistMbid) ||
			(channelId && candidate.youtubeId === channelId),
	);
	const aliases = catalogAliases(
		[
			...withoutYouTubeTopicAliases(credit.alternativeNames ?? [], credit.name),
			known?.name,
			...(known?.alternativeNames ?? []),
		],
		credit.name,
	);
	const musicbrainzAliases =
		known?.musicbrainzAliases ?? credit.musicbrainzAliases;
	if (!aliases.length && !musicbrainzAliases?.length) return null;
	return (
		<div className="flex flex-col gap-1">
			{aliases.length > 0 && (
				<p className="text-xs text-muted-foreground">Alternative names</p>
			)}
			{aliases.length > 0 && (
				<ul aria-label="Alternative names" className="flex flex-wrap gap-1">
					{aliases.map((name) => (
						<li className="min-w-0" key={name}>
							<Badge
								className="h-auto max-w-full whitespace-normal wrap-anywhere"
								variant="outline"
							>
								{name}
							</Badge>
						</li>
					))}
				</ul>
			)}
			<CatalogAliasDetails
				musicbrainzAliases={musicbrainzAliases}
				values={aliases}
			/>
		</div>
	);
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
	const [title, setTitle] = useState(initial?.title ?? song.title);
	const [originalAliases, setOriginalAliases] = useState(
		initial?.alternativeTitles ?? song.alternativeTitles ?? [],
	);
	const [aliases, setAliases] = useState(() =>
		catalogListDraft(originalAliases),
	);
	const track = useCatalogTrack(song.id);
	const knownCredits = isPublishedCatalogTrack(track) ? track.credits : [];
	const recordingStatus = track?.recordingStatus;
	const dirty = useRef(false);
	const [credits, setCredits] = useState(() => {
		if (initial?.credits.length) return initial.credits.map(newCredit);
		const source = applyCatalogSong(song);
		return (
			source.artists?.length ? source.artists : [{ name: source.artist }]
		).map(({ name }) => newCredit({ name }));
	});
	const [recording, setRecording] = useState(
		candidate ?? initial?.recordingMbid ?? "",
	);
	const [editedAt, setEditedAt] = useState(
		initial?.editedAt ?? song.catalogEditedAt ?? null,
	);
	const [reason, setReason] = useState("");
	const [originalClassification, setOriginalClassification] = useState(() =>
		classificationDraft(
			readSongClassification(initial?.classification) ??
				readSongClassification(initial?.titleMetadata) ??
				undefined,
		),
	);
	const [classification, setClassification] = useState(originalClassification);
	const [sourceOpened, setSourceOpened] = useState(false);
	const [loading, setLoading] = useState(!initial);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");

	useEffect(() => {
		let active = true;
		void refreshCatalogTrack(song.id).then(() => {
			if (active) setLoading(false);
		});
		return () => {
			active = false;
		};
	}, [song.id]);

	useEffect(() => {
		if (initial || dirty.current || loading) return;
		if (isPublishedCatalogTrack(track)) {
			setTitle(track.title);
			if (track.credits.length)
				setCredits(
					track.credits.map((credit) =>
						newCredit({
							name: credit.name,
							role: credit.role,
							channelId: credit.channelFromArtist
								? undefined
								: credit.youtubeId,
							artistMbid: credit.musicbrainzIdFromChannel
								? undefined
								: credit.musicbrainzId,
							alternativeNames: credit.alternativeNames,
							musicbrainzAliases: credit.musicbrainzAliases,
						}),
					),
				);
		}
		setRecording(track?.recording ?? "");
		setEditedAt(track?.editedAt ?? null);
		if (track?.alternativeTitles) {
			setOriginalAliases(track.alternativeTitles);
			setAliases(catalogListDraft(track.alternativeTitles));
		}
		const published = track?.classificationOverride ?? track?.titleMetadata;
		if (published) {
			const draft = classificationDraft(published);
			setOriginalClassification(draft);
			setClassification(draft);
		}
	}, [initial, loading, track]);

	function updateCredit(key: string, patch: Partial<CorrectionCredit>) {
		setCredits((items) =>
			items.map((credit) =>
				credit.key === key
					? {
							...credit,
							...patch,
							...(("channelId" in patch || "artistMbid" in patch) && {
								alternativeNames: undefined,
								musicbrainzAliases: undefined,
							}),
						}
					: credit,
			),
		);
	}

	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (saving || loading) return;
		setSaving(true);
		setError("");
		try {
			const version = classificationFromDraft(classification);
			const changedClassification =
				JSON.stringify(version) !==
				JSON.stringify(classificationFromDraft(originalClassification));
			const alternativeTitles = catalogListValues(aliases);
			const proposed = {
				title: title.trim(),
				reason: reason.trim(),
				recordingMbid: catalogMusicBrainzInput(recording, "recording"),
				credits: credits.map(({ name, channelId, artistMbid, role }) => ({
					name: name.trim(),
					role,
					channelId: channelIdFromInput(channelId),
					artistMbid:
						catalogMusicBrainzInput(artistMbid ?? "", "artist") ?? undefined,
				})),
				...(changedClassification && { classification: version }),
				...(JSON.stringify(alternativeTitles) !==
					JSON.stringify(originalAliases) && {
					alternativeTitles,
				}),
			};
			const { status } = await submitSongCorrection(
				song.id,
				editedAt,
				proposed,
			);
			if (status === "published") await refreshCatalogTrack(song.id);
			showToast(
				status === "published"
					? "Song correction published"
					: status === "unchanged"
						? "Song details are already up to date"
						: "Song correction sent for review",
			);
			onSaved?.();
			onClose();
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: "Could not save the correction.",
			);
		} finally {
			setSaving(false);
		}
	}

	return (
		<Dialog.Root
			onOpenChange={(open) => {
				if (!open && !saving) onClose();
			}}
			open
		>
			<Dialog.Portal>
				<Dialog.Backdrop className="ui-backdrop fixed inset-0 z-100 bg-black/50 backdrop-blur-xs" />
				<Dialog.Popup className="ui-popup fixed top-1/2 left-1/2 z-100 flex max-h-[85dvh] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-popover shadow-2xl outline-none">
					<header className="flex items-start justify-between gap-4 border-b border-border p-4 sm:px-5">
						<div className="min-w-0">
							<Dialog.Title className="text-base font-semibold">
								Fix song details
							</Dialog.Title>
							<Dialog.Description className="mt-1 text-sm text-muted-foreground">
								Published corrections appear with an Edited tag. Your changes
								are saved in the catalog’s review history.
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
						defaultValue="correction"
						onValueChange={(value) => {
							if (value === "source") setSourceOpened(true);
						}}
					>
						<div className="shrink-0 border-b border-border px-4 py-2 sm:px-5">
							<TabsList aria-label="Song details">
								<TabsTrigger disabled={saving} value="correction">
									Correction
								</TabsTrigger>
								<TabsTrigger disabled={saving} value="source">
									Original YouTube data
								</TabsTrigger>
							</TabsList>
						</div>
						<TabsContent
							className="flex min-h-0 flex-col data-[hidden]:hidden"
							value="correction"
						>
							<form
								className="flex min-h-0 flex-col"
								onChangeCapture={() => {
									dirty.current = true;
								}}
								onSubmit={save}
							>
								<div className="min-h-0 overflow-y-auto p-4 sm:px-5">
									<FieldGroup className="gap-5">
										{!loading && catalogSongPending(track) && (
											<FieldDescription>{pendingSongDetails}</FieldDescription>
										)}
										{!loading &&
											!catalogSongPending(track) &&
											catalogNeedsEnrichment(track) && (
												<FieldDescription>{pendingSongLinks}</FieldDescription>
											)}
										<Field>
											<FieldLabel htmlFor={`${id}-title`}>
												Song title
											</FieldLabel>
											<Input
												disabled={loading || saving}
												id={`${id}-title`}
												maxLength={512}
												onChange={(e) => setTitle(e.target.value)}
												required
												value={title}
											/>
										</Field>
										<CatalogAliasField
											disabled={loading || saving}
											kind="titles"
											onChange={(next) => {
												dirty.current = true;
												setAliases(next);
											}}
											value={aliases}
										/>
										<CatalogAliasDetails
											musicbrainzAliases={track?.musicbrainzAliases}
											values={originalAliases}
										/>
										<FieldSet>
											<FieldLegend>Artist credits</FieldLegend>
											{credits.map((credit, index) => (
												<div
													className="flex flex-col gap-2 rounded-lg border border-border p-3"
													key={credit.key}
												>
													<Field>
														<FieldLabel htmlFor={`${credit.key}-name`}>
															Credited name
														</FieldLabel>
														<div className="flex gap-2">
															<Input
																aria-label={`Artist ${index + 1} credited name`}
																disabled={loading || saving}
																id={`${credit.key}-name`}
																maxLength={512}
																onChange={(e) =>
																	updateCredit(credit.key, {
																		name: e.target.value,
																	})
																}
																required
																value={credit.name}
															/>
															{credits.length > 1 && (
																<Button
																	aria-label={`Remove ${credit.name || "artist"}`}
																	disabled={loading || saving}
																	onClick={() => {
																		dirty.current = true;
																		setCredits((items) =>
																			items.filter(
																				(item) => item.key !== credit.key,
																			),
																		);
																	}}
																	size="icon"
																	type="button"
																	variant="ghost"
																>
																	<X />
																</Button>
															)}
														</div>
													</Field>
													<ArtistCreditAliases
														credit={credit}
														knownCredits={knownCredits}
													/>
													<div className="grid gap-2 sm:grid-cols-2">
														<Field className="sm:col-span-2">
															<FieldLabel htmlFor={`${credit.key}-role`}>
																Credit role
															</FieldLabel>
															<select
																className="h-9 w-full rounded-4xl border border-input bg-background px-3 text-base focus-visible:outline-ring disabled:opacity-50 md:text-sm"
																disabled={loading || saving}
																id={`${credit.key}-role`}
																onChange={(event) =>
																	updateCredit(credit.key, {
																		role: readSongArtistRole(
																			event.target.value,
																		),
																	})
																}
																value={credit.role ?? ""}
															>
																<option disabled value="">
																	Unspecified
																</option>
																{Object.entries(songArtistRoleLabels).map(
																	([role, label]) => (
																		<option key={role} value={role}>
																			{label}
																		</option>
																	),
																)}
															</select>
														</Field>
														<ArtistYouTubeChannelField
															credit={credit}
															disabled={loading || saving}
															knownCredits={knownCredits}
															onChange={(channelId) =>
																updateCredit(credit.key, { channelId })
															}
														/>
														<ArtistMusicBrainzField
															credit={credit}
															disabled={loading || saving}
															knownCredits={knownCredits}
															onChange={(artistMbid) =>
																updateCredit(credit.key, { artistMbid })
															}
														/>
													</div>
												</div>
											))}
											<Button
												className="self-start"
												disabled={loading || saving || credits.length >= 32}
												onClick={() => {
													dirty.current = true;
													setCredits((items) => [
														...items,
														newCredit({ name: "" }),
													]);
												}}
												size="sm"
												type="button"
												variant="outline"
											>
												<Plus data-icon="inline-start" />
												Add artist
											</Button>
										</FieldSet>
										<CatalogClassificationFields
											disabled={loading || saving}
											onChange={(next) => {
												dirty.current = true;
												setClassification(next);
											}}
											value={classification}
										/>
										<Field>
											<FieldLabel htmlFor={`${id}-recording`}>
												MusicBrainz recording (optional)
											</FieldLabel>
											<Input
												disabled={loading || saving}
												id={`${id}-recording`}
												maxLength={160}
												onChange={(e) => setRecording(e.target.value)}
												placeholder="Recording ID or link"
												value={recording}
											/>
											<FieldDescription>
												{recordingStatus === "ambiguous"
													? "Multiple recordings matched. Enter the ID for this version."
													: recordingStatus === "no_match"
														? "The catalog found no verified recording match."
														: "Use the recording for this version of the song."}
											</FieldDescription>
										</Field>
										<Field>
											<FieldLabel htmlFor={`${id}-reason`}>
												Note for reviewers (optional)
											</FieldLabel>
											<Input
												disabled={loading || saving}
												id={`${id}-reason`}
												maxLength={1000}
												onChange={(e) => setReason(e.target.value)}
												placeholder="What did the app get wrong?"
												value={reason}
											/>
										</Field>
									</FieldGroup>
								</div>
								<footer className="flex flex-wrap items-center justify-end gap-2 border-t border-border p-4 sm:px-5">
									{error && (
										<p
											className="mr-auto text-sm text-destructive wrap-break-word"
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
											loading ||
											saving ||
											!title.trim() ||
											credits.some((credit) => !credit.name.trim())
										}
										type="submit"
									>
										{saving ? "Saving…" : "Save correction"}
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
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
