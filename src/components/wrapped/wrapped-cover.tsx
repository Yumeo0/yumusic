import { type ReactNode, useState } from "react";
import { wrappedCoverSources } from "@/lib/wrapped/artwork";

export function WrappedCover({
	src,
	className,
	selected,
	highResolution = true,
	loading = "eager",
	fallback,
}: {
	src: string;
	className: string;
	selected?: boolean;
	highResolution?: boolean;
	loading?: "eager" | "lazy";
	fallback?: ReactNode;
}) {
	const [pixelRatio] = useState(() => globalThis.devicePixelRatio ?? 1);
	const [attempt, setAttempt] = useState(0);
	const [decoded, setDecoded] = useState<string>();
	const url = (highResolution ? wrappedCoverSources(src, pixelRatio) : [src])[
		attempt
	];
	if (!url) return fallback ?? null;

	function tryNextSize() {
		setAttempt((current) => (current === attempt ? current + 1 : current));
	}

	return (
		<img
			alt=""
			className={className}
			data-visible={
				selected === undefined ? undefined : selected && decoded === url
			}
			key={url}
			loading={loading}
			onError={tryNextSize}
			onLoad={({ currentTarget: img }) => {
				if (selected === undefined) return;
				void img.decode().then(
					() => {
						if (img.isConnected) setDecoded(url);
					},
					() => {
						if (img.isConnected) tryNextSize();
					},
				);
			}}
			referrerPolicy="no-referrer"
			src={url}
		/>
	);
}
