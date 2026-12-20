import { useSyncExternalStore } from "react";
import { useSearchParams } from "react-router-dom";
import { HomeFeed } from "@/components/home/home-feed";
import { SearchBar } from "@/components/search/search-bar";
import { cn } from "@/lib/utils/utils";
import { getYoutubeClient } from "@/lib/youtube/client-session";
import { searchAll } from "@/lib/youtube/search";
import SearchResults from "../components/search/search-results";

function watchNetwork(update: () => void) {
	window.addEventListener("online", update);
	window.addEventListener("offline", update);
	return () => {
		window.removeEventListener("online", update);
		window.removeEventListener("offline", update);
	};
}

export default function HomePage() {
	const online = useSyncExternalStore(watchNetwork, () => navigator.onLine);
	const [searchParams, setSearchParams] = useSearchParams();
	const query = searchParams.get("q") || "";

	const handleSearch = (next: string) => {
		const cleaned = next.trim();
		if (cleaned) {
			// Start at submit, without issuing searches for partial input.
			if (cleaned !== query)
				void getYoutubeClient()
					.then((client) => searchAll(client, cleaned))
					.catch(() => undefined);
			setSearchParams({ q: cleaned });
		} else {
			setSearchParams({});
		}
	};

	return (
		<div
			className={cn(
				"mx-auto flex w-full flex-col px-6 pt-6 sm:px-8 sm:pt-10",
				query ? "max-w-3xl" : "max-w-5xl",
			)}
		>
			<SearchBar online={online} onSearch={handleSearch} query={query} />

			{query && (
				<div className="mt-10">
					<SearchResults key={query} query={query} />
				</div>
			)}

			{!query && (
				<div className="mt-14 pb-4">
					<HomeFeed online={online} />
				</div>
			)}
		</div>
	);
}
