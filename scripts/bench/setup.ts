import { type Launch, live } from "./suite";

declare global {
	interface Window {
		__YUMUSIC_BENCHMARK__?: Launch;
	}
}

const options = window.__YUMUSIC_BENCHMARK__;
if (!options) throw new Error("Missing isolated benchmark context");
export const launch = options;

localStorage.setItem("yumusic-volume", "0");
localStorage.setItem(
	"yumusic:settings:v1",
	JSON.stringify({
		autoplay: false,
		watchHistory: false,
	}),
);

if (!live(launch.scenario)) {
	// Keep local runs independent of the catalog, home feed and YouTube.
	Object.defineProperty(navigator, "onLine", { value: false });
	const original = window.fetch.bind(window);
	window.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(
			input instanceof Request ? input.url : String(input),
			location.href,
		);
		if (
			url.protocol === "proxy:" ||
			url.hostname === "proxy.localhost" ||
			(["http:", "https:"].includes(url.protocol) &&
				!["tauri.localhost", "ipc.localhost", "asset.localhost"].includes(
					url.hostname,
				))
		) {
			return Promise.reject(new TypeError("Offline benchmark"));
		}
		return original(input, init);
	}) as typeof window.fetch;
}
