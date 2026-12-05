import {
	MAX_CATALOG_ALIAS_LENGTH,
	MAX_CATALOG_ALIASES,
} from "@/lib/music/catalog-aliases";
import { type CatalogListDraft, CatalogListField } from "./catalog-list-field";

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
