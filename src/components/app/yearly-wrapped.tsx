import { useEffect } from "react";
import { validateListenbrainzToken } from "@/lib/services/listenbrainz";
import { useSettings } from "@/lib/stores/settings";
import { useCloudSync } from "@/lib/sync/sync";
import { addDays, eligibleWrappedYear, localDay } from "@/lib/wrapped/range";
import { setYearlyWrappedProgress } from "@/lib/wrapped/yearly-progress";

const RETRY_DELAY = 15 * 60 * 1000;

export function YearlyWrapped() {
	const [settings] = useSettings();
	const token = settings.listenbrainzToken.trim();
	const { accountId, lastSynced, youtubeStatus } = useCloudSync();
	const ready =
		(youtubeStatus === "ready" || youtubeStatus === "signed-out") &&
		(!accountId || lastSynced !== null);

	useEffect(() => {
		if (!token || !ready) return;
		const controller = new AbortController();
		const { signal } = controller;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let running = false;
		let username: string | undefined;
		let completedYear: number | undefined;
		let checkedDay: string | undefined;

		async function check() {
			if (running || signal.aborted || !navigator.onLine) return;
			clearTimeout(timer);
			const now = new Date();
			const day = localDay(now);
			const year = eligibleWrappedYear(now);
			let wakeAt = addDays(now, 1).getTime();
			let generatingId: string | undefined;
			running = true;
			try {
				if (year === completedYear || day === checkedDay) return;
				if (!username) {
					const account = await validateListenbrainzToken(token, signal);
					if (!account.valid || !account.user) {
						completedYear = year;
						return;
					}
					username = account.user;
				}
				const { ensureYearlyWrapped } = await import("@/lib/wrapped/yearly");
				signal.throwIfAborted();
				if (
					await ensureYearlyWrapped(
						accountId,
						username,
						token,
						now,
						signal,
						(id, detail) => {
							if (signal.aborted) return;
							generatingId = id;
							setYearlyWrappedProgress({ owner: accountId, id, year, detail });
						},
					)
				)
					completedYear = year;
				if (!signal.aborted) setYearlyWrappedProgress();
				checkedDay = day;
			} catch (error) {
				if (!signal.aborted) {
					if (generatingId)
						setYearlyWrappedProgress({
							owner: accountId,
							id: generatingId,
							year,
							detail:
								error instanceof Error
									? error.message
									: "Could not finish generating your Wrapped.",
							retry: check,
						});
					wakeAt = Math.min(wakeAt, Date.now() + RETRY_DELAY);
					console.warn("[wrapped] Could not create a yearly Wrap:", error);
				}
			} finally {
				running = false;
				if (!signal.aborted)
					timer = setTimeout(check, Math.max(0, wakeAt - Date.now()));
			}
		}

		void check();
		window.addEventListener("online", check);
		document.addEventListener("visibilitychange", check);
		return () => {
			controller.abort();
			setYearlyWrappedProgress();
			clearTimeout(timer);
			window.removeEventListener("online", check);
			document.removeEventListener("visibilitychange", check);
		};
	}, [accountId, ready, token]);
	return null;
}
