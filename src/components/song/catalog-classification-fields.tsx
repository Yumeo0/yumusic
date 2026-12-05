import { Switch } from "@base-ui/react/switch";
import { useId } from "react";
import { FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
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

function ClassificationSwitch({
	label,
	checked,
	disabled,
	onChange,
}: {
	label: string;
	checked: boolean;
	disabled: boolean;
	onChange: (checked: boolean) => void;
}) {
	const id = useId();
	return (
		<div className="flex min-h-9 items-center justify-between gap-4">
			<FieldLabel className="cursor-pointer" htmlFor={id} id={`${id}-label`}>
				{label}
			</FieldLabel>
			<Switch.Root
				aria-labelledby={`${id}-label`}
				checked={checked}
				className="group relative h-6 w-11 shrink-0 cursor-pointer rounded-full bg-foreground/15 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover disabled:cursor-default disabled:opacity-50 data-[checked]:bg-primary motion-reduce:transition-none"
				disabled={disabled}
				id={id}
				onCheckedChange={onChange}
			>
				<Switch.Thumb className="absolute top-0.5 left-0.5 size-5 rounded-full bg-white shadow transition-transform group-data-[checked]:translate-x-5 motion-reduce:transition-none" />
			</Switch.Root>
		</div>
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
	const hasMix = value.tags.includes("remix") || value.tags.includes("edit");

	function toggleTag(tag: TitleTag, checked: boolean) {
		const nextTags = tags.filter((item) =>
			item === tag ? checked : value.tags.includes(item),
		);
		onChange({
			...value,
			tags: nextTags,
			remixTypes: tag === "remix" && !checked ? [] : value.remixTypes,
			mixNames:
				!checked &&
				tag !== "cover" &&
				!nextTags.some((item) => item !== "cover")
					? []
					: value.mixNames,
			versions: checked
				? value.versions
				: value.versions.filter(
						({ text }) => text.trim().toLowerCase() !== tag,
					),
		});
	}

	return (
		<FieldSet disabled={disabled}>
			<FieldLegend>Song classification</FieldLegend>
			<div className="flex flex-col divide-y divide-border rounded-lg border border-border">
				{tags.map((tag) => {
					const checked = value.tags.includes(tag);
					return (
						<div className="flex flex-col gap-2 px-3 py-1.5" key={tag}>
							<ClassificationSwitch
								checked={checked}
								disabled={disabled}
								label={titleTagLabels[tag]}
								onChange={(enabled) => toggleTag(tag, enabled)}
							/>
							{checked && (
								<div className="mb-2 flex flex-col gap-3 border-l border-border pl-3">
									<CatalogListField
										disabled={disabled}
										itemLabel="credit"
										label={`${titleTagLabels[tag]} credits`}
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
										<details>
											<summary className="w-fit cursor-pointer rounded-sm text-sm font-medium focus-visible:outline-ring">
												Remix styles
											</summary>
											<div className="mt-1 flex flex-col divide-y divide-border">
												{remixTypes.map((type) => (
													<ClassificationSwitch
														checked={value.remixTypes.includes(type)}
														disabled={disabled}
														key={type}
														label={remixTypeLabels[type]}
														onChange={(checked) =>
															onChange({
																...value,
																remixTypes: remixTypes.filter((item) =>
																	item === type
																		? checked
																		: value.remixTypes.includes(item),
																),
															})
														}
													/>
												))}
											</div>
										</details>
									)}
								</div>
							)}
						</div>
					);
				})}
			</div>
			{(hasMix || value.mixNames.length > 0) && (
				<CatalogListField
					disabled={disabled}
					itemLabel="mix name"
					label="Mix names"
					maxItems={12}
					maxLength={512}
					onChange={(mixNames) => onChange({ ...value, mixNames })}
					value={value.mixNames}
				/>
			)}
			<CatalogListField
				disabled={disabled}
				itemLabel="version label"
				label="Version labels"
				maxItems={32}
				maxLength={160}
				onChange={(versions) => onChange({ ...value, versions })}
				value={value.versions}
			/>
		</FieldSet>
	);
}
