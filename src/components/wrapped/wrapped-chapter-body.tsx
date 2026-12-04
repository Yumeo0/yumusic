import type { ComponentProps } from "react";
import { cn } from "@/lib/utils/utils";

export function WrappedChapterBody({
	children,
	className = "contents",
	style,
}: Pick<ComponentProps<"div">, "children" | "className" | "style">) {
	return (
		<div className="wrapped-chapter-body">
			<div className={cn("wrapped-chapter-content", className)} style={style}>
				{children}
			</div>
		</div>
	);
}
