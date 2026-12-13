import { Check } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import {
	type RemixType,
	remixTypeLabels,
	type SongClassification,
	titleTagLabels,
} from "@/lib/music/song-title-metadata";
import type { TitleTag } from "@/lib/utils/title";
import {
	type CatalogListDraft,
	CatalogListField,
	catalogListDraft,
	catalogListValues,
} from "./catalog-list-field";

const tags = Object.keys(titleTagLabels) as TitleTag[];
const remixTypes = Object.keys(remixTypeLabels) as RemixType[];

export type ClassificationDraft = {
	tags: TitleTag[];
	remixTypes: RemixType[];
	mixNames: CatalogListDraft;
	versions: CatalogListDraft;
	authors: Record<TitleTag, CatalogListDraft>;
};

export function classificationDraft(
	value: SongClassification = {
		tags: [],
		credits: [],
		remixTypes: [],
		mixNames: [],
		versions: [],
	},
): ClassificationDraft {
	const authorsFor = (tag: TitleTag) =>
		catalogListDraft(
			value.credits.flatMap((credit) =>
				credit.tag === tag && credit.author ? [credit.author] : [],
			),
		);
	return {
		tags: tags.filter(
			(tag) =>
				value.tags.includes(tag) ||
				(tag === "remix" && value.remixTypes.length > 0) ||
				value.credits.some((credit) => credit.tag === tag),
		),
		remixTypes: remixTypes.filter((type) => value.remixTypes.includes(type)),
		mixNames: catalogListDraft(value.mixNames),
		versions: catalogListDraft(value.versions),
		authors: {
			cover: authorsFor("cover"),
			remix: authorsFor("remix"),
			edit: authorsFor("edit"),
		},
	};
}

export function classificationFromDraft(
	draft: ClassificationDraft,
): SongClassification {
	const values = (items: CatalogListDraft) => [
		...new Set(catalogListValues(items)),
	];
	return {
		tags: draft.tags,
		remixTypes: draft.remixTypes,
		mixNames: values(draft.mixNames),
		versions: values(draft.versions),
		credits: draft.tags.flatMap((tag) =>
			values(draft.authors[tag]).map((author) => ({ tag, author })),
		),
	};
}

const popular: RemixType[] = [
	"nightcore",
	"sped-up",
	"slowed",
	"bootleg",
	"mashup",
	"vip",
	"acoustic",
	"lo-fi",
	"orchestral",
];
const moreStyles = remixTypes.filter((type) => !popular.includes(type));
const creditLabels = {
	cover: "Cover credit",
	remix: "Remixed by",
	edit: "Edit credit",
};

export function CatalogClassificationFields({
	value,
	disabled,
	onChange,
}: {
	value: ClassificationDraft;
	disabled: boolean;
	onChange: (value: ClassificationDraft) => void;
}) {
	const [expanded, setExpanded] = useState(false);
	const styles = expanded
		? [...popular, ...moreStyles]
		: [
				...popular,
				...moreStyles.filter((type) => value.remixTypes.includes(type)),
			];

	function toggleTag(tag: TitleTag, checked: boolean) {
		const nextTags = tags.filter((item) =>
			item === tag ? checked : value.tags.includes(item),
		);
		onChange({
			...value,
			tags: nextTags,
			remixTypes: tag === "remix" && !checked ? [] : value.remixTypes,
			versions: checked
				? value.versions
				: value.versions.filter(
						({ text }) => text.trim().toLowerCase() !== tag,
					),
		});
	}

	return (
		<FieldSet className="min-w-0" disabled={disabled}>
			<FieldLegend>Song type &amp; version</FieldLegend>
			<div className="flex flex-wrap gap-1.5">
				{tags.map((tag) => {
					const active = value.tags.includes(tag);
					return (
						<Button
							aria-pressed={active}
							key={tag}
							onClick={() => toggleTag(tag, !active)}
							size="sm"
							type="button"
							variant={active ? "default" : "outline"}
						>
							{active && <Check aria-hidden className="size-3.5" />}
							{titleTagLabels[tag]}
						</Button>
					);
				})}
			</div>
			{value.tags.map((tag) => (
				<div className="grid gap-3 border-l-2 border-primary/40 pl-3" key={tag}>
					<CatalogListField
						disabled={disabled}
						itemLabel={tag === "remix" ? "remixer" : "credit"}
						label={creditLabels[tag]}
						maxItems={32}
						maxLength={512}
						onChange={(authors) =>
							onChange({
								...value,
								authors: { ...value.authors, [tag]: authors },
							})
						}
						value={value.authors[tag]}
					/>
					{tag === "remix" && (
						<FieldSet className="min-w-0 gap-1.5">
							<FieldLegend className="mb-1.5 text-xs text-muted-foreground">
								Remix styles
							</FieldLegend>
							<div className="flex flex-wrap gap-1.5">
								{styles.map((type) => {
									const active = value.remixTypes.includes(type);
									return (
										<Button
											aria-pressed={active}
											key={type}
											onClick={() =>
												onChange({
													...value,
													remixTypes: remixTypes.filter((other) =>
														other === type
															? !active
															: value.remixTypes.includes(other),
													),
												})
											}
											size="xs"
											type="button"
											variant={active ? "default" : "outline"}
										>
											{active && <Check aria-hidden />}
											{remixTypeLabels[type]}
										</Button>
									);
								})}
								<Button
									aria-expanded={expanded}
									onClick={() => setExpanded(!expanded)}
									size="xs"
									type="button"
									variant="ghost"
								>
									{expanded ? "Fewer styles" : "More styles"}
								</Button>
							</div>
						</FieldSet>
					)}
				</div>
			))}
			<details open={!!(value.mixNames.length || value.versions.length)}>
				<summary className="w-fit cursor-pointer text-sm text-muted-foreground hover:text-foreground">
					Extra version labels
				</summary>
				<div className="mt-3 grid gap-3 sm:grid-cols-2">
					<CatalogListField
						disabled={disabled}
						itemLabel="mix name"
						label="Mix names"
						maxItems={12}
						maxLength={512}
						onChange={(mixNames) => onChange({ ...value, mixNames })}
						value={value.mixNames}
					/>
					<CatalogListField
						disabled={disabled}
						itemLabel="version label"
						label="Version labels"
						maxItems={32}
						maxLength={160}
						onChange={(versions) => onChange({ ...value, versions })}
						value={value.versions}
					/>
				</div>
			</details>
		</FieldSet>
	);
}
