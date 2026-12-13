import { Dialog } from "@base-ui/react/dialog";
import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ArrowUpRight, MicVocal, X } from "lucide-react";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
	getCatalogArtist,
	getCatalogArtistById,
	isCatalogChannelId,
	lookupCatalogArtists,
	refreshCatalogArtist,
} from "@/lib/music/catalog";
import {
	type CatalogMusicBrainzAlias,
	catalogEntryValues,
	mergeCatalogNameEntries,
	musicBrainzAliasesToNameEntries,
	normalizeCatalogLanguage,
	normalizeCatalogNameEntries,
} from "@/lib/music/catalog-aliases";
import {
	type ArtistCatalogSnapshot,
	catalogMusicBrainzInput,
	submitArtistCorrection,
} from "@/lib/music/catalog-moderation";
import { mbid } from "@/lib/music/musicbrainz";
import { useSettings } from "@/lib/stores/settings";
import { showToast } from "@/lib/stores/toast";
import { displayArtistName, type TitleMode } from "@/lib/utils/title";
import {
	LocalizedNameListField,
	nameRows,
	PrimaryNameFields,
} from "./catalog-alias-field";

export function channelIdFromInput(value?: string) {
	const text = value?.trim();
	return (
		text?.match(
			/^https?:\/\/(?:(?:www|music|m)\.)?youtube\.com\/channel\/([^/?#]+)(?:[/?#].*)?$/i,
		)?.[1] ||
		text ||
		undefined
	);
}

export function CatalogExternalLink({
	href,
	label,
}: {
	href: string;
	label: string;
}) {
	return (
		<a
			className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
			href={href}
			onClick={(event) => {
				if (!isTauri()) return;
				event.preventDefault();
				void openUrl(href).catch(() => showToast("Could not open this link"));
			}}
			rel="noreferrer"
			target="_blank"
		>
			{label}
			<ArrowUpRight aria-hidden className="size-3" />
		</a>
	);
}

type ArtistInitial = Partial<ArtistCatalogSnapshot> & {
	musicbrainzAliases?: CatalogMusicBrainzAlias[];
};
export function artistDraft(initial: ArtistInitial) {
	const name = initial.name ?? "";
	// A published edit can intentionally remove an automatic MusicBrainz name.
	const aliases = initial.editedAt
		? []
		: musicBrainzAliasesToNameEntries(
				initial.musicbrainzAliases ?? [],
				"artist",
				name,
			);
	return {
		name,
		nameType: initial.nameType ?? "original",
		nameLanguage: initial.nameLanguage ?? "",
		entries: nameRows(
			mergeCatalogNameEntries(
				[initial.alternativeNameEntries, aliases],
				initial.alternativeNames ?? [],
				name,
			),
		),
		channel: initial.channelId ?? "",
		musicbrainz: initial.musicbrainzId ?? "",
		originalMusicbrainzId: initial.musicbrainzId,
		editedAt: initial.editedAt ?? null,
		artistId: initial.artistId,
		reason: "",
	};
}

export function ArtistEditDialog({
	artistId,
	channelId,
	initialName,
	initial,
	onClose,
	onSaved,
}: {
	artistId?: string | null;
	channelId?: string | null;
	initialName?: string;
	initial?: ArtistInitial;
	onClose: () => void;
	onSaved?: () => void;
}) {
	const id = useId();
	const [{ titleMode }] = useSettings();
	const [source] = useState(() => ({
		...initial,
		artistId: artistId ?? initial?.artistId,
		channelId: channelId ?? initial?.channelId,
		name: initial?.name ?? initialName,
	}));
	const [draft, setDraft] = useState(() => artistDraft(source));
	const dirty = useRef(false);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const links = useRef<HTMLDetailsElement>(null);

	useEffect(() => {
		let active = true;
		async function load() {
			const byChannel = source.channelId
				? await getCatalogArtist(source.channelId)
				: null;
			const artist =
				source.artistId && source.artistId !== byChannel?.artistId
					? await getCatalogArtistById(source.artistId)
					: (byChannel ??
						(source.musicbrainzId && !source.channelId
							? (
									await lookupCatalogArtists({
										musicbrainzIds: [source.musicbrainzId],
									})
								)[0]
							: null));
			if (!artist || !active || dirty.current) return;
			setDraft(
				artistDraft({
					...artist,
					artistId: artist.artistId ?? source.artistId,
					channelId:
						source.channelId ??
						(source.artistId ? artist.channelId : undefined),
					name: artist.name ?? source.name,
				}),
			);
		}
		void load().catch(() => undefined);
		return () => {
			active = false;
		};
	}, [source]);

	function update(change: Partial<typeof draft>) {
		dirty.current = true;
		setDraft((current) => ({ ...current, ...change }));
	}
	const name = draft.name.trim();
	const alternativeNameEntries = normalizeCatalogNameEntries(
		draft.entries,
		name,
	);
	const nameLanguage = normalizeCatalogLanguage(draft.nameLanguage);
	const musicbrainz = catalogMusicBrainzInput(draft.musicbrainz, "artist");
	const musicbrainzId = mbid(musicbrainz);
	const channel = channelIdFromInput(draft.channel);
	const display = (mode: TitleMode) =>
		displayArtistName(name, mode, [], undefined, {
			nameLanguage,
			nameType: draft.nameType,
			alternativeNameEntries,
		});
	const original = display("original");
	const translation = display("translation");

	async function save(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		if (saving || !name) return;
		if (!draft.artistId && !channel) {
			if (links.current) links.current.open = true;
			setError("Link a YouTube channel to identify this artist.");
			return;
		}
		if (
			(musicbrainz && !musicbrainzId) ||
			(channel && !isCatalogChannelId(channel))
		) {
			if (links.current) links.current.open = true;
			setError(
				musicbrainz && !musicbrainzId
					? "Enter a MusicBrainz artist ID or link."
					: "Enter a YouTube channel ID starting with UC or a channel link.",
			);
			return;
		}
		dirty.current = true;
		setSaving(true);
		setError("");
		try {
			const { status } = await submitArtistCorrection({
				artistId: draft.artistId,
				channelId: source.channelId ?? channel,
				editedAt: draft.editedAt,
				proposed: {
					name,
					nameType: draft.nameType,
					nameLanguage: nameLanguage ?? null,
					alternativeNameEntries,
					alternativeNames: catalogEntryValues(
						alternativeNameEntries.filter((entry) => entry.type !== "legal"),
						name,
					),
					// An explicit null unlinks the channel, so only send it when removing an existing link.
					musicbrainzId:
						musicbrainzId ?? (draft.originalMusicbrainzId ? null : undefined),
					channelId: channel ?? null,
					reason: draft.reason.trim(),
				},
			});
			if (status === "published")
				await refreshCatalogArtist({
					channelId: channel ?? source.channelId ?? undefined,
					musicbrainzId:
						musicbrainzId ?? draft.originalMusicbrainzId ?? undefined,
				});
			showToast(
				status === "published"
					? "Artist details saved"
					: status === "unchanged"
						? "Artist details are already up to date"
						: "Artist details sent for review",
			);
			onSaved?.();
			onClose();
		} catch (error) {
			setError(
				error instanceof Error
					? error.message
					: "Could not save artist details.",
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
				<Dialog.Backdrop className="ui-backdrop fixed inset-0 z-110 bg-black/50 backdrop-blur-xs" />
				<Dialog.Popup className="ui-popup fixed top-1/2 left-1/2 z-110 flex max-h-[90dvh] w-[min(38rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-border bg-popover shadow-2xl outline-none">
					<header className="flex items-start justify-between gap-4 border-b border-border p-4 sm:px-5">
						<div>
							<Dialog.Title className="text-base font-semibold">
								Edit artist
							</Dialog.Title>
							<Dialog.Description className="mt-1 text-sm text-muted-foreground">
								These details apply across the artist’s songs.
							</Dialog.Description>
						</div>
						<Dialog.Close
							render={
								<Button
									aria-label="Close artist editor"
									disabled={saving}
									size="icon-sm"
									variant="ghost"
								/>
							}
						>
							<X />
						</Dialog.Close>
					</header>
					<form className="flex min-h-0 flex-col" onSubmit={save}>
						<div className="min-h-0 overflow-y-auto p-4 sm:px-5">
							<FieldSet className="min-w-0 gap-4" disabled={saving}>
								<section
									aria-label="Artist preview"
									className="flex items-center gap-3 rounded-xl bg-muted/60 p-3"
								>
									<span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
										<MicVocal aria-hidden className="size-5" />
									</span>
									<div className="min-w-0 wrap-anywhere">
										<p className="font-semibold">
											{display(titleMode) || "Artist name"}
										</p>
										{original !== translation && (
											<p className="text-xs text-muted-foreground">
												{titleMode === "both" ? (
													"Original / Translation"
												) : titleMode === "original" ? (
													<>Translation · {translation}</>
												) : (
													<>Original · {original}</>
												)}
											</p>
										)}
									</div>
								</section>
								<div className="grid gap-2">
									<Field>
										<FieldLabel htmlFor={id}>Artist name</FieldLabel>
										<Input
											id={id}
											maxLength={512}
											onChange={(event) => update({ name: event.target.value })}
											required
											value={draft.name}
										/>
									</Field>
									<PrimaryNameFields
										kind="artist"
										language={draft.nameLanguage}
										onLanguage={(nameLanguage) => update({ nameLanguage })}
										onType={(nameType) => update({ nameType })}
										type={draft.nameType}
									/>
								</div>
								<LocalizedNameListField
									kind="artist"
									onChange={(entries) => update({ entries })}
									primary={name}
									value={draft.entries}
								/>
								<details className="border-t border-border pt-3" ref={links}>
									<summary className="w-fit cursor-pointer text-sm font-medium">
										External links
									</summary>
									<div className="mt-3 grid gap-3 sm:grid-cols-2">
										<Field>
											<FieldLabel htmlFor={`${id}-mbid`}>
												MusicBrainz artist
											</FieldLabel>
											<Input
												id={`${id}-mbid`}
												maxLength={160}
												onChange={(event) =>
													update({ musicbrainz: event.target.value })
												}
												placeholder="Artist ID or link"
												value={draft.musicbrainz}
											/>
											{musicbrainzId && (
												<CatalogExternalLink
													href={`https://musicbrainz.org/artist/${musicbrainzId}`}
													label="View on MusicBrainz"
												/>
											)}
										</Field>
										<Field>
											<FieldLabel htmlFor={`${id}-channel`}>
												YouTube channel
											</FieldLabel>
											<Input
												id={`${id}-channel`}
												maxLength={160}
												onChange={(event) =>
													update({ channel: event.target.value })
												}
												placeholder="Channel ID or link"
												readOnly={isCatalogChannelId(channelId)}
												value={draft.channel}
											/>
											{isCatalogChannelId(channel) && (
												<CatalogExternalLink
													href={`https://www.youtube.com/channel/${channel}`}
													label={
														channelId
															? "View linked channel on YouTube"
															: "View on YouTube"
													}
												/>
											)}
										</Field>
									</div>
								</details>
								<Field>
									<FieldLabel htmlFor={`${id}-reason`}>
										Note for reviewers (optional)
									</FieldLabel>
									<Input
										id={`${id}-reason`}
										maxLength={1000}
										onChange={(event) => update({ reason: event.target.value })}
										placeholder="What changed and why?"
										value={draft.reason}
									/>
								</Field>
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
							<Button disabled={saving || !name} type="submit">
								{saving ? "Saving…" : "Save changes"}
							</Button>
						</footer>
					</form>
				</Dialog.Popup>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
