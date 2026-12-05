import { Plus, X } from "lucide-react";
import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

type ListItem = { id: string; text: string };
export type CatalogListDraft = ListItem[];

function listItem(text = ""): ListItem {
	return { id: crypto.randomUUID(), text };
}

export function catalogListDraft(values: readonly string[]): CatalogListDraft {
	return values.map((value) => listItem(value));
}

export function catalogListValues(items: CatalogListDraft): string[] {
	return items.map(({ text }) => text.trim()).filter(Boolean);
}

export function CatalogListField({
	label,
	itemLabel,
	value,
	disabled,
	maxItems,
	maxLength,
	onChange,
}: {
	label: string;
	itemLabel: string;
	value: CatalogListDraft;
	disabled?: boolean;
	maxItems: number;
	maxLength: number;
	onChange: (value: CatalogListDraft) => void;
}) {
	const id = useId();
	const focusItem = useRef<string>(undefined);
	const addButton = useRef<HTMLButtonElement>(null);

	return (
		<FieldSet className="gap-2" disabled={disabled}>
			<FieldLegend className="mb-1.5" id={id}>
				{label}
			</FieldLegend>
			{value.length > 0 && (
				<ul aria-labelledby={id} className="flex flex-col gap-2">
					{value.map((item, index) => (
						<li className="flex items-center gap-1.5" key={item.id}>
							<Input
								aria-label={`${label}, ${index + 1}`}
								disabled={disabled}
								maxLength={maxLength}
								onChange={(event) =>
									onChange(
										value.map((row) =>
											row.id === item.id
												? { ...row, text: event.target.value }
												: row,
										),
									)
								}
								ref={(input) => {
									if (input && focusItem.current === item.id) {
										focusItem.current = undefined;
										input.focus();
									}
								}}
								value={item.text}
							/>
							<Button
								aria-label={`Remove ${item.text.trim() || itemLabel}`}
								disabled={disabled}
								onClick={() => {
									focusItem.current = (
										value[index + 1] ?? value[index - 1]
									)?.id;
									if (!focusItem.current) addButton.current?.focus();
									onChange(value.filter((row) => row.id !== item.id));
								}}
								size="icon"
								type="button"
								variant="ghost"
							>
								<X />
							</Button>
						</li>
					))}
				</ul>
			)}
			<Button
				className="self-start"
				disabled={disabled || value.length >= maxItems}
				onClick={() => {
					const item = listItem();
					focusItem.current = item.id;
					onChange([...value, item]);
				}}
				ref={addButton}
				size="sm"
				type="button"
				variant="outline"
			>
				<Plus data-icon="inline-start" />
				Add {itemLabel}
			</Button>
		</FieldSet>
	);
}
