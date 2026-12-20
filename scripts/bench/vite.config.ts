import { mergeConfig } from "vite";
import base from "../../vite.config.ts";

export default mergeConfig(base, {
	plugins: [
		{
			name: "yumusic-benchmark",
			transformIndexHtml: {
				order: "pre",
				handler: (html: string) =>
					html.replace("/src/main.tsx", "/scripts/bench/webview.ts"),
			},
		},
	],
	build: { outDir: ".cache/bench/dist", emptyOutDir: true },
});
