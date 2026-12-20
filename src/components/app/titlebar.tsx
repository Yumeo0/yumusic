import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";
import { useEffect, useState } from "react";
import { IS_MOBILE } from "@/lib/utils/tauri";
import { cn } from "@/lib/utils/utils";

const appWindow = isTauri() ? getCurrentWindow() : null;

/**
 * Custom window decorations: drag region + minimize/maximize/close. The
 * maximize button reflects the window state via the resize event.
 */
export function Titlebar() {
	const [maximized, setMaximized] = useState(false);

	useEffect(() => {
		if (!appWindow || IS_MOBILE) return;
		let mounted = true;
		let unlisten: (() => void) | undefined;
		const update = () =>
			appWindow
				.isMaximized()
				.then((value) => {
					if (mounted) setMaximized(value);
				})
				.catch(() => undefined);
		appWindow
			.onResized(update)
			.then((dispose) => {
				if (mounted) unlisten = dispose;
				else dispose();
			})
			.catch(() => undefined);
		void update();
		return () => {
			mounted = false;
			unlisten?.();
		};
	}, []);

	// Mobile platforms keep their system window chrome.
	if (IS_MOBILE || !appWindow) return null;

	// WebView2 handles native caption dragging. Keep Tauri's drag region for
	// webviews without app-region support and leave the window buttons clickable.
	return (
		<div
			className="relative z-[70] flex h-9 shrink-0 items-center justify-between bg-sidebar pl-2 select-none [app-region:drag]"
			data-tauri-drag-region
		>
			<div className="pointer-events-none flex items-center gap-2 pl-1">
				<img alt="" className="size-5 rounded-md" src="/icon-128.png" />
				<span className="text-sm font-semibold tracking-tight">YuMusic</span>
			</div>
			<div className="flex items-center gap-0.5 self-stretch pr-1 [app-region:no-drag]">
				<button
					aria-label="Minimize window"
					className={cn(TitlebarButtonClass)}
					onClick={() => appWindow.minimize()}
					type="button"
				>
					<Minus className="size-4" />
				</button>
				<button
					aria-label={maximized ? "Restore window" : "Maximize window"}
					className={cn(TitlebarButtonClass)}
					onClick={() => appWindow.toggleMaximize()}
					type="button"
				>
					{maximized ? (
						<Copy className="size-3.5 -scale-x-100" />
					) : (
						<Square className="size-3" />
					)}
				</button>
				<button
					aria-label="Close window"
					className={cn(
						TitlebarButtonClass,
						"hover:bg-destructive hover:text-white",
					)}
					onClick={() => appWindow.close()}
					type="button"
				>
					<X className="size-4" />
				</button>
			</div>
		</div>
	);
}

const TitlebarButtonClass =
	"grid size-8 place-items-center rounded-md text-muted-foreground transition-colors duration-150 hover:bg-foreground/10 hover:text-foreground";
