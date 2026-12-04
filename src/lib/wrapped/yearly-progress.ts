import { useSyncExternalStore } from "react";

type YearlyProgress = {
	owner: string | null;
	id: string;
	year: number;
	detail: string;
	retry?: () => void;
};

let progress: YearlyProgress | undefined;
const listeners = new Set<() => void>();

export function setYearlyWrappedProgress(value?: YearlyProgress) {
	progress = value;
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function useYearlyWrappedProgress(owner: string | null) {
	return useSyncExternalStore(subscribe, () =>
		progress?.owner === owner ? progress : undefined,
	);
}
