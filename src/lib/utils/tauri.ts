import { invoke, isTauri } from "@tauri-apps/api/core";
import { platform } from "@tauri-apps/plugin-os";
import packageJson from "../../../package.json";
import { bytesToBase64 } from "./base64";
import { hiResThumb } from "./utils";

// The shim exists only in the app window; tests and plain-browser tooling
// import this module without one.
if (typeof window !== "undefined") {
	window.electron = {
		login: () => invoke<string | null>("login"),
		getCookie: () => invoke<string | null>("get_cookie"),
		validateSession: () => invoke<string | null>("validate_session"),
		logout: () => invoke<boolean>("logout"),
	};
}

/** The running OS, or null outside a Tauri window (plain browser dev). */
const OS = isTauri() ? platform() : null;

/** Reclaim the player parser's temporary heap when the UI has time to spare. */
export function releasePlayerMemory() {
	if (OS !== "windows") return;
	window.requestIdleCallback?.(() => {
		void invoke("release_player_memory").catch(() => undefined);
	});
}

const PROXY_ORIGIN =
	OS === "windows" || OS === "android"
		? "http://proxy.localhost"
		: "proxy://localhost";

export function buildProxyUrl(target: URL): URL {
	const proxy = new URL(`${PROXY_ORIGIN}${target.pathname}${target.search}`);
	// A signed upstream query must survive without URLSearchParams re-encoding.
	if (proxy.searchParams.has("__host")) proxy.searchParams.delete("__host");
	const separator = proxy.search ? "&" : "?";
	return new URL(
		`${proxy.href}${separator}__host=${encodeURIComponent(target.host)}`,
	);
}

/** App identity for third-party APIs that ask for a descriptive User-Agent. */
export const USER_AGENT = `YuMusic v${packageJson.version} (https://git.yumeo.dev/Yumeo/YuMusic)`;

/**
 * Routes a request through the app's Tauri proxy. The proxy forwards the given
 * headers upstream from Rust — the only way to send headers the WebView
 * forbids from scripts, notably `User-Agent`. The request method and abort
 * signal pass through too. String request bodies can also be proxied, including
 * on Android. Outside Tauri the request goes out directly (browser dev, where
 * such headers cannot be set at all).
 */
export function proxiedFetch(
	url: string,
	headers: Record<string, string> = {},
	init: Pick<RequestInit, "method" | "signal"> & { body?: string } = {},
): Promise<Response> {
	const target = new URL(url);
	if (!isTauri()) return fetch(url, { ...init, headers });
	const proxyHeaders: Record<string, string> = {
		"X-Proxy-Headers": JSON.stringify(headers),
	};
	if (NEEDS_BODY_HEADER && init.body) {
		proxyHeaders["X-Proxy-Body"] = bytesToBase64(
			new TextEncoder().encode(init.body),
		);
	}
	return fetch(buildProxyUrl(target), { ...init, headers: proxyHeaders });
}

/**
 * Mobile targets (Android/iOS) keep the system window chrome and have no
 * draggable desktop window, so the custom titlebar and its window controls
 * are omitted there.
 */
export const IS_MOBILE = OS === "android" || OS === "ios";
export const IS_ANDROID = OS === "android";

/**
 * Android WebView's `shouldInterceptRequest` does not expose request bodies
 * to custom protocol handlers, so wry always delivers an empty body to the
 * proxy on Android. The frontend compensates by base64-encoding the body
 * into the X-Proxy-Body header, which the proxy decodes server-side.
 */
export const NEEDS_BODY_HEADER = OS === "android";

/**
 * Rewrites a remote image URL to load through the app's Tauri proxy. The
 * proxy keeps an in-memory image cache (custom-scheme responses bypass the
 * WebView's HTTP cache), paces concurrent upstream fetches and backs off on
 * 429 — so every artwork goes upstream at most once per app run instead of
 * once per <img> mount, which is what gets images rate-limited. Data,
 * blob, relative and already-proxied URLs pass through unchanged.
 */
export function proxiedImageUrl(
	url: string | undefined | null,
	size = 384,
): string {
	if (!url || url.startsWith(PROXY_ORIGIN) || url.startsWith("proxy://")) {
		return url ?? "";
	}
	if (
		url.startsWith("data:") ||
		url.startsWith("blob:") ||
		url.startsWith("/")
	) {
		return url;
	}
	try {
		const parsed = new URL(hiResThumb(url, size));
		// Keep the frame's aspect ratio so the existing square crop stays valid.
		if (size <= 192 && parsed.hostname === "i.ytimg.com") {
			parsed.pathname = parsed.pathname
				.replace(/\/(?:maxresdefault|hq720)\./, "/mqdefault.")
				.replace(/\/sddefault\./, "/hqdefault.");
		}
		return buildProxyUrl(parsed).toString();
	} catch {
		return url;
	}
}
