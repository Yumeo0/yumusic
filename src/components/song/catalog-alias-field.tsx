import {
	type CatalogMusicBrainzAlias,
	MAX_CATALOG_ALIAS_LENGTH,
	MAX_CATALOG_ALIASES,
} from "@/lib/music/catalog-aliases";
import { type CatalogListDraft, CatalogListField } from "./catalog-list-field";

export function CatalogAliasDetails({
	values = [],
	musicbrainzAliases = [],
}: {
	values?: readonly string[];
	musicbrainzAliases?: readonly CatalogMusicBrainzAlias[];
}) {
	const known = new Set(
		musicbrainzAliases.map(({ name }) => name.normalize("NFC").toLowerCase()),
	);
	const uncategorized = values.filter(
		(name) => !known.has(name.normalize("NFC").toLowerCase()),
	);
	if (!uncategorized.length && !musicbrainzAliases.length) return null;
	return (
		<details className="text-xs text-muted-foreground">
			<summary className="w-fit cursor-pointer">Alias categories</summary>
			<dl className="mt-1 flex flex-col gap-1 pl-3">
				{musicbrainzAliases.map(({ name, type, locale, primary }) => (
					<div
						className="wrap-anywhere"
						key={JSON.stringify([name, type, locale])}
					>
						<dt className="inline text-foreground">{name}</dt>
						<dd className="inline">
							{" · "}
							{[
								type ?? "Unspecified MusicBrainz type",
								locale,
								primary && "Primary",
							]
								.filter(Boolean)
								.join(" · ")}
						</dd>
					</div>
				))}
				{uncategorized.map((name) => (
					<div className="wrap-anywhere" key={name}>
						<dt className="inline text-foreground">{name}</dt>
						<dd className="inline"> · Uncategorized</dd>
					</div>
				))}
			</dl>
		</details>
	);
}

export function CatalogAliasField({
	kind,
	value,
	disabled,
	onChange,
}: {
	kind: "titles" | "names";
	value: CatalogListDraft;
	disabled?: boolean;
	onChange: (value: CatalogListDraft) => void;
}) {
	return (
		<CatalogListField
			disabled={disabled}
			itemLabel={kind === "titles" ? "alternative title" : "alternative name"}
			label={`Alternative ${kind}`}
			maxItems={MAX_CATALOG_ALIASES}
			maxLength={MAX_CATALOG_ALIAS_LENGTH}
			onChange={onChange}
			value={value}
		/>
	);
}
