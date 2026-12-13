import { Plus, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Field,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
	CATALOG_ARTIST_NAME_TYPES,
	CATALOG_COMMON_LANGUAGES,
	CATALOG_TITLE_TYPES,
	type CatalogArtistNameType,
	type CatalogNameEntry,
	type CatalogTitleType,
	catalogArtistNameTypeLabels,
	formatCatalogLanguage,
	MAX_CATALOG_ALIAS_LENGTH,
	MAX_CATALOG_ALIASES,
	mergeCatalogNameEntries,
} from "@/lib/music/catalog-aliases";

export const catalogSelectClass =
	"h-8 w-full min-w-0 rounded-4xl border border-input bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50";

export function CatalogLanguageSelect({
	id,
	label = "Language",
	value = "",
	onChange,
}: {
	id?: string;
	label?: string;
	value?: string;
	onChange: (value: string) => void;
}) {
	const [custom, setCustom] = useState(false);
	const showInput =
		custom ||
		(!!value &&
			!CATALOG_COMMON_LANGUAGES.some((language) => language.code === value));
	return (
		<div className="flex min-w-0 flex-col gap-1">
			<select
				aria-label={label}
				className={catalogSelectClass}
				id={id}
				onChange={(event) => {
					const next = event.target.value;
					setCustom(next === "custom");
					onChange(next === "custom" ? "" : next);
				}}
				value={showInput ? "custom" : value}
			>
				<option value="">Unspecified</option>
				{CATALOG_COMMON_LANGUAGES.map(({ code, label }) => (
					<option key={code} value={code}>
						{code === "ja-Latn" ? "Romaji" : label} ({code})
					</option>
				))}
				<option value="custom">Custom…</option>
			</select>
			{showInput && (
				<Input
					aria-label={`${label} code`}
					className="h-8"
					onChange={(event) => {
						setCustom(true);
						onChange(event.target.value);
					}}
					pattern="[a-zA-Z]{2,3}((_|-)[a-zA-Z0-9]{2,8}){0,3}"
					placeholder="e.g. pt-BR"
					required
					title="Enter a BCP-47 language code such as pt-BR"
					value={value}
				/>
			)}
		</div>
	);
}

export function PrimaryNameFields({
	kind,
	type,
	language,
	onType,
	onLanguage,
}: {
	kind: "artist" | "title";
	type: CatalogArtistNameType;
	language?: string;
	onType: (type: CatalogTitleType) => void;
	onLanguage: (language: string) => void;
}) {
	const id = useId();
	return (
		<div className="grid grid-cols-2 gap-2">
			<Field>
				<FieldLabel className="text-xs text-muted-foreground" htmlFor={id}>
					{kind === "artist" ? "Name type" : "Title type"}
				</FieldLabel>
				<select
					className={catalogSelectClass}
					id={id}
					onChange={(event) => onType(event.target.value as CatalogTitleType)}
					value={type}
				>
					{type === "legal" && <option value="legal">Legal name</option>}
					{CATALOG_TITLE_TYPES.map((t) => (
						<option key={t} value={t}>
							{catalogArtistNameTypeLabels[t]}
						</option>
					))}
				</select>
			</Field>
			<Field>
				<FieldLabel
					className="text-xs text-muted-foreground"
					htmlFor={`${id}-language`}
				>
					Language
				</FieldLabel>
				<CatalogLanguageSelect
					id={`${id}-language`}
					onChange={onLanguage}
					value={language}
				/>
			</Field>
		</div>
	);
}

type NameRow<T extends CatalogArtistNameType> = CatalogNameEntry<
	T | CatalogTitleType
> & { key: string };
export function nameRows<T extends CatalogArtistNameType>(
	entries: readonly CatalogNameEntry<T>[],
): NameRow<T>[] {
	return entries.map((entry) => ({ ...entry, key: crypto.randomUUID() }));
}

export function LocalizedNameListField<T extends CatalogArtistNameType>({
	kind,
	primary,
	value,
	onChange,
}: {
	kind: "title" | "artist";
	primary: string;
	value: NameRow<T>[];
	onChange: (value: NameRow<T>[]) => void;
}) {
	const item = kind === "title" ? "title" : "name";
	const types =
		kind === "title" ? CATALOG_TITLE_TYPES : CATALOG_ARTIST_NAME_TYPES;
	const focus = useRef<string>(undefined);
	const add = useRef<HTMLButtonElement>(null);
	function patch(key: string, changes: Partial<NameRow<T>>) {
		onChange(
			value.map((row) => (row.key === key ? { ...row, ...changes } : row)),
		);
	}
	function append() {
		const key = crypto.randomUUID();
		focus.current = key;
		const translate =
			/[^\p{Script=Latin}]/u.test(primary.replace(/[^\p{L}]/gu, "")) &&
			!value.some((row) => row.type === "translation" && row.language === "en");
		onChange([
			...value,
			{
				key,
				value: "",
				type: translate ? "translation" : "alias",
				language: translate ? "en" : undefined,
			},
		]);
	}
	return (
		<FieldSet className="min-w-0 gap-2">
			<FieldLegend className="mb-1.5">
				{kind === "title"
					? "Alternative & translated titles"
					: "Alternative names"}
			</FieldLegend>
			{value.map((row, index) => {
				const label = `Alternative ${item} ${index + 1}`;
				return (
					<div
						className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-1.5 sm:grid-cols-[minmax(0,1fr)_8.5rem_10rem_auto]"
						key={row.key}
					>
						<Input
							aria-label={label}
							className="col-span-2 h-8 sm:col-span-1"
							maxLength={MAX_CATALOG_ALIAS_LENGTH}
							onChange={(event) =>
								patch(row.key, { value: event.target.value })
							}
							placeholder={`Alternative ${item}`}
							ref={(input) => {
								if (input && focus.current === row.key) {
									focus.current = undefined;
									input.focus();
								}
							}}
							value={row.value}
						/>
						<select
							aria-label={`${label} type`}
							className={catalogSelectClass}
							onChange={(event) =>
								patch(row.key, {
									type: event.target.value as NameRow<T>["type"],
								})
							}
							value={row.type}
						>
							{types.map((type) => (
								<option key={type} value={type}>
									{catalogArtistNameTypeLabels[type]}
								</option>
							))}
						</select>
						<CatalogLanguageSelect
							label={`${label} language`}
							onChange={(language) => patch(row.key, { language })}
							value={row.language}
						/>
						<Button
							aria-label={`Remove ${row.value.trim() || label}`}
							className="col-start-3 row-start-1 sm:col-start-4"
							onClick={() => {
								focus.current = (value[index + 1] ?? value[index - 1])?.key;
								if (!focus.current) add.current?.focus();
								onChange(value.filter((entry) => entry.key !== row.key));
							}}
							size="icon-sm"
							type="button"
							variant="ghost"
						>
							<X />
						</Button>
					</div>
				);
			})}
			<Button
				className="self-start"
				disabled={value.length >= MAX_CATALOG_ALIASES}
				onClick={append}
				ref={add}
				size="sm"
				type="button"
				variant="outline"
			>
				<Plus data-icon="inline-start" />
				Add alternative {item}
			</Button>
		</FieldSet>
	);
}

export function CatalogAliasDetails({
	type,
	language,
	entries,
	values,
	canonical,
}: {
	type?: CatalogArtistNameType | null;
	language?: string | null;
	entries?: readonly CatalogNameEntry[];
	values?: readonly string[];
	canonical?: string;
}) {
	const names = mergeCatalogNameEntries([entries], values ?? [], canonical);
	const meta = (
		type?: CatalogArtistNameType | null,
		language?: string | null,
	) =>
		[
			type && catalogArtistNameTypeLabels[type],
			language && formatCatalogLanguage(language),
		]
			.filter(Boolean)
			.join(" · ");
	if (!names.length && !type && !language) return null;
	return (
		<div className="flex flex-wrap gap-1 text-xs">
			{(type || language) && (
				<Badge variant="secondary">{meta(type, language)}</Badge>
			)}
			{names.map((entry) => (
				<Badge
					className="h-auto max-w-full whitespace-normal wrap-anywhere"
					key={entry.value}
					variant="outline"
				>
					<span>
						{entry.value}
						<span className="text-muted-foreground">
							{" "}
							· {meta(entry.type, entry.language)}
						</span>
					</span>
				</Badge>
			))}
		</div>
	);
}
