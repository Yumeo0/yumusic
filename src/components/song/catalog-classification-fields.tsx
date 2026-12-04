import { useId } from "react";
import {
	Field,
	FieldDescription,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from "@/components/ui/field";
import {
	type RemixType,
	remixTypeLabels,
	type SongClassification,
	titleTagLabels,
} from "@/lib/music/song-title-metadata";
import type { TitleTag } from "@/lib/utils/title";

const tags = Object.keys(titleTagLabels) as TitleTag[];
const remixTypes = Object.keys(remixTypeLabels) as RemixType[];

export type ClassificationDraft = {
	tags: TitleTag[];
	remixTypes: RemixType[];
	mixNames: string;
	versions: string;
	authors: Record<TitleTag, string>;
};

export function classificationDraft(
	value: SongClassification,
): ClassificationDraft {
	const authorsFor = (tag: TitleTag) =>
		value.credits
			.flatMap((credit) =>
				credit.tag === tag && credit.author ? [credit.author] : [],
			)
			.join("\n");
	return {
		tags: tags.filter(
			(tag) =>
				value.tags.includes(tag) ||
				value.credits.some((credit) => credit.tag === tag),
		),
		remixTypes: remixTypes.filter((type) => value.remixTypes.includes(type)),
		mixNames: value.mixNames.join("\n"),
		versions: value.versions.join("\n"),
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
	const lines = (text: string) => [
		...new Set(
			text
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean),
		),
	];
	return {
		tags: draft.tags,
		remixTypes: draft.remixTypes,
		mixNames: lines(draft.mixNames),
		versions: lines(draft.versions),
		credits: draft.tags.flatMap((tag) =>
			lines(draft.authors[tag]).map((author) => ({ tag, author })),
		),
	};
}

function ListField({
	label,
	value,
	placeholder,
	onChange,
}: {
	label: string;
	value: string;
	placeholder?: string;
	onChange: (value: string) => void;
}) {
	const id = useId();
	return (
		<Field>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<textarea
				className="w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm focus-visible:outline-ring disabled:opacity-50"
				id={id}
				maxLength={4096}
				onChange={(event) => onChange(event.target.value)}
				placeholder={placeholder}
				rows={2}
				value={value}
			/>
		</Field>
	);
}

export function CatalogClassificationFields({
	value,
	disabled,
	onChange,
}: {
	value: ClassificationDraft;
	disabled: boolean;
	onChange: (value: ClassificationDraft) => void;
}) {
	return (
		<FieldSet disabled={disabled}>
			<FieldLegend>Song classification</FieldLegend>
			<div className="flex flex-wrap gap-x-5 gap-y-2">
				{tags.map((tag) => (
					<label className="flex items-center gap-2 text-sm" key={tag}>
						<input
							checked={value.tags.includes(tag)}
							className="size-4 accent-primary"
							onChange={(event) => {
								const checked = event.target.checked;
								const nextTags = tags.filter((item) =>
									item === tag ? checked : value.tags.includes(item),
								);
								onChange({
									...value,
									tags: nextTags,
									remixTypes:
										tag === "remix" && !checked ? [] : value.remixTypes,
									mixNames:
										!checked &&
										tag !== "cover" &&
										!nextTags.includes("remix") &&
										!nextTags.includes("edit")
											? ""
											: value.mixNames,
									versions: checked
										? value.versions
										: value.versions
												.split("\n")
												.filter((line) => line.trim().toLowerCase() !== tag)
												.join("\n"),
								});
							}}
							type="checkbox"
						/>
						{titleTagLabels[tag]}
					</label>
				))}
			</div>
			<details className="rounded-lg border border-border p-3">
				<summary className="cursor-pointer text-sm font-medium">
					Remix styles and version details
				</summary>
				<div className="mt-3 flex flex-col gap-3">
					<FieldSet>
						<FieldLegend>Remix styles</FieldLegend>
						<div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
							{remixTypes.map((type) => (
								<label className="flex items-center gap-2 text-sm" key={type}>
									<input
										checked={value.remixTypes.includes(type)}
										className="size-4 shrink-0 accent-primary"
										onChange={(event) =>
											onChange({
												...value,
												remixTypes: remixTypes.filter((item) =>
													item === type
														? event.target.checked
														: value.remixTypes.includes(item),
												),
											})
										}
										type="checkbox"
									/>
									{remixTypeLabels[type]}
								</label>
							))}
						</div>
					</FieldSet>
					<FieldDescription>
						Enter one name or version label per line.
					</FieldDescription>
					<ListField
						label="Version labels"
						onChange={(versions) => onChange({ ...value, versions })}
						placeholder="Live, instrumental, English…"
						value={value.versions}
					/>
					<ListField
						label="Mix names"
						onChange={(mixNames) => onChange({ ...value, mixNames })}
						value={value.mixNames}
					/>
					{value.tags.map((tag) => (
						<ListField
							key={tag}
							label={`${titleTagLabels[tag]} credits`}
							onChange={(authors) =>
								onChange({
									...value,
									authors: { ...value.authors, [tag]: authors },
								})
							}
							value={value.authors[tag]}
						/>
					))}
				</div>
			</details>
		</FieldSet>
	);
}
