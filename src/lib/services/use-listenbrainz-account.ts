import { useEffect, useState } from "react";
import { validateListenbrainzToken } from "./listenbrainz";

type Account =
	| { status: "missing" | "checking" | "invalid" | "unavailable" }
	| { status: "connected"; username: string };

export function useListenBrainzAccount(token: string) {
	const [check, setCheck] = useState(0);
	const [result, setResult] = useState<{
		token: string;
		check: number;
		account: Account;
	}>();
	useEffect(() => {
		if (!token) return;
		const controller = new AbortController();
		const timer = setTimeout(async () => {
			try {
				const { valid, user } = await validateListenbrainzToken(
					token,
					controller.signal,
				);
				if (controller.signal.aborted) return;
				setResult({
					token,
					check,
					account:
						valid && user
							? { status: "connected", username: user }
							: { status: "invalid" },
				});
			} catch {
				if (!controller.signal.aborted)
					setResult({ token, check, account: { status: "unavailable" } });
			}
		}, 350);
		return () => {
			clearTimeout(timer);
			controller.abort();
		};
	}, [token, check]);
	const account: Account = !token
		? { status: "missing" }
		: result?.token === token && result.check === check
			? result.account
			: { status: "checking" };
	return { account, retry: () => setCheck((value) => value + 1) };
}
