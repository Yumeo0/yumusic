import { invoke } from "@tauri-apps/api/core";
import { IS_ANDROID, IS_MOBILE } from "@/lib/utils/tauri";

type ShareResult = "shared" | "copied";
const PNG_TYPE = "image/png";

function pngBlob(canvas: HTMLCanvasElement) {
	return new Promise<Blob>((resolve, reject) => {
		canvas.toBlob((blob) => {
			if (blob) resolve(blob);
			else reject(new Error("Image export is unavailable"));
		}, PNG_TYPE);
	});
}

export async function shareWrappedImage(
	render: () => HTMLCanvasElement,
	filename: string,
	signal: AbortSignal,
	prepare?: () => Promise<HTMLCanvasElement>,
): Promise<ShareResult | null> {
	let canvas: HTMLCanvasElement | undefined;
	let pending: Promise<HTMLCanvasElement> | undefined;
	const current = () => (canvas ??= render());
	const complete = () =>
		(pending ??= prepare
			? prepare().then((ready) => (canvas = ready))
			: Promise.resolve(current()));
	let encoded: string | undefined;
	const base64 = () =>
		(encoded ??= current()
			.toDataURL(PNG_TYPE)
			.slice("data:image/png;base64,".length));

	if (IS_ANDROID) {
		try {
			await complete();
			signal.throwIfAborted();
			// The native chooser keeps the Wrapped preview active while it overlays the app.
			return await invoke<ShareResult>("share_wrapped_image", {
				filename,
				data: base64(),
			});
		} catch {
			// Fall back to the WebView's share or clipboard capability.
		}
	}

	signal.throwIfAborted();
	const canCopy =
		typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write;
	if (
		IS_MOBILE &&
		(!prepare || canvas || !canCopy) &&
		navigator.canShare &&
		navigator.share
	) {
		// Encode synchronously so Web Share can use the button's activation.
		const bytes = Uint8Array.from(atob(base64()), (char) => char.charCodeAt(0));
		const file = new File([bytes], filename, { type: PNG_TYPE });
		const share = { files: [file] };
		try {
			if (navigator.canShare(share)) {
				await navigator.share(share);
				return "shared";
			}
		} catch (error) {
			if (error instanceof DOMException && error.name === "AbortError")
				return null;
		}
	}

	// Pass the pending PNG to the clipboard during the click gesture.
	await navigator.clipboard.write([
		new ClipboardItem({ [PNG_TYPE]: complete().then(pngBlob) }),
	]);
	return "copied";
}
