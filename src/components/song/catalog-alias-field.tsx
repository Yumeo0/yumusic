import { useId } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import {
	MAX_CATALOG_ALIAS_LENGTH,
	MAX_CATALOG_ALIASES,
} from "@/lib/music/catalog-aliases";

export function catalogAliasLines(value: string) {
	return value
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
}

export function CatalogAliasField({
	kind,
	value,
	disabled,
	onChange,
}: {
	kind: "titles" | "names";
	value: string;
	disabled?: boolean;
	onChange: (value: string) => void;
}) {
	const id = useId();
	return (
		<Field>
			<FieldLabel htmlFor={id}>Alternative {kind}</FieldLabel>
			<textarea
				aria-describedby={`${id}-hint`}
				className="w-full rounded-lg border border-input bg-transparent px-3 py-2 text-sm focus-visible:outline-ring disabled:opacity-50"
				disabled={disabled}
				id={id}
				maxLength={MAX_CATALOG_ALIASES * (MAX_CATALOG_ALIAS_LENGTH + 1)}
				onChange={(event) => onChange(event.target.value)}
				rows={3}
				value={value}
			/>
			<FieldDescription id={`${id}-hint`}>Enter one per line.</FieldDescription>
		</Field>
	);
}
