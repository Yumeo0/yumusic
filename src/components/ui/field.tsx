import type { ComponentProps } from "react";
import { cn } from "@/lib/utils/utils";

export function FieldSet({ className, ...props }: ComponentProps<"fieldset">) {
	return (
		<fieldset
			className={cn("flex flex-col gap-3", className)}
			data-slot="field-set"
			{...props}
		/>
	);
}

export function FieldLegend({ className, ...props }: ComponentProps<"legend">) {
	return (
		<legend
			className={cn("mb-2 text-sm font-medium", className)}
			data-slot="field-legend"
			{...props}
		/>
	);
}

export function FieldGroup({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			className={cn("flex flex-col gap-4", className)}
			data-slot="field-group"
			{...props}
		/>
	);
}

export function Field({ className, ...props }: ComponentProps<"div">) {
	return (
		<div
			className={cn("flex min-w-0 flex-col gap-1.5", className)}
			data-slot="field"
			{...props}
		/>
	);
}

export function FieldLabel({
	className,
	htmlFor,
	children,
	...props
}: ComponentProps<"label"> & { htmlFor: string }) {
	return (
		<label
			className={cn("text-sm font-medium", className)}
			data-slot="field-label"
			htmlFor={htmlFor}
			{...props}
		>
			{children}
		</label>
	);
}

export function FieldDescription({ className, ...props }: ComponentProps<"p">) {
	return (
		<p
			className={cn("text-xs text-muted-foreground", className)}
			data-slot="field-description"
			{...props}
		/>
	);
}
