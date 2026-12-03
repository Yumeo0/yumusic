import { isTauri } from "@tauri-apps/api/core";
import { proxiedFetch, USER_AGENT } from "../utils/tauri";

export const LISTENBRAINZ_API = "https://api.listenbrainz.org/1";

let nextRequestAt = 0;

export function waitForListenBrainz(
	ms: number,
	signal: AbortSignal,
): Promise<void> {
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const abort = () => {
			clearTimeout(timer);
			reject(signal.reason);
		};
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", abort);
			resolve();
		}, ms);
		signal.addEventListener("abort", abort, { once: true });
	});
}

export class ListenBrainzError extends Error {
	constructor(readonly status: number) {
		super(`ListenBrainz returned HTTP ${status}.`);
	}
}

export async function listenBrainzRequest(
	path: string,
	token: string,
	signal: AbortSignal,
	json?: object,
	retryServerError = true,
): Promise<Response> {
	const body = json === undefined ? undefined : JSON.stringify(json);
	const headers: Record<string, string> = {};
	if (token) headers.Authorization = `Token ${token}`;
	if (body !== undefined) headers["Content-Type"] = "application/json";
	if (isTauri()) headers["User-Agent"] = USER_AGENT;
	for (let attempt = 0; ; attempt++) {
		while (nextRequestAt > Date.now()) {
			await waitForListenBrainz(nextRequestAt - Date.now(), signal);
		}
		signal.throwIfAborted();
		nextRequestAt = Date.now() + 1_000;
		let response: Response;
		try {
			response = await proxiedFetch(`${LISTENBRAINZ_API}${path}`, headers, {
				method: body === undefined ? "GET" : "POST",
				body,
				signal: AbortSignal.any([
					signal,
					AbortSignal.timeout(path.endsWith("/download") ? 180_000 : 25_000),
				]),
			});
		} catch (error) {
			signal.throwIfAborted();
			if (!retryServerError || attempt >= 2) throw error;
			await waitForListenBrainz(2_000 * (attempt + 1), signal);
			continue;
		}
		if (
			response.status === 429 ||
			response.headers.get("X-RateLimit-Remaining") === "0"
		) {
			const seconds = Number(
				response.headers.get("X-RateLimit-Reset-In") ??
					response.headers.get("Retry-After"),
			);
			const delay = Number.isFinite(seconds) && seconds > 0 ? seconds : 5;
			nextRequestAt = Math.max(nextRequestAt, Date.now() + (delay + 1) * 1_000);
		}
		if (response.ok) return response;
		void response.body?.cancel().catch(() => undefined);
		if (
			attempt >= 2 ||
			(response.status !== 429 && (!retryServerError || response.status < 500))
		) {
			throw new ListenBrainzError(response.status);
		}
		if (response.status >= 500)
			await waitForListenBrainz(2_000 * (attempt + 1), signal);
	}
}
