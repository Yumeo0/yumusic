import { join } from "node:path";
import { write } from "bun";
import type { DownloadEntry } from "@/lib/downloads/downloads";
import { song, trackSeconds } from "./suite";

// PCM silence exercises the asset protocol and decoder without playing sound.
export function silentWave() {
	const rate = 44100;
	const bytes = rate * trackSeconds * 2;
	const wav = Buffer.alloc(44 + bytes);
	wav.write("RIFF");
	wav.writeUInt32LE(36 + bytes, 4);
	wav.write("WAVEfmt ", 8);
	wav.writeUInt32LE(16, 16);
	wav.writeUInt16LE(1, 20);
	wav.writeUInt16LE(1, 22);
	wav.writeUInt32LE(rate, 24);
	wav.writeUInt32LE(rate * 2, 28);
	wav.writeUInt16LE(2, 32);
	wav.writeUInt16LE(16, 34);
	wav.write("data", 36);
	wav.writeUInt32LE(bytes, 40);
	return wav;
}

export async function seedDownloads(root: string) {
	const wav = silentWave();
	const entries: DownloadEntry[] = [];
	for (const index of [0, 1]) {
		const track = song(index);
		const path = join(root, "downloads", "audio", `${track.id}.wav`);
		await write(path, wav);
		entries.push({
			...track,
			path,
			ext: "wav",
			description: null,
			size: wav.length,
			downloadedAt: Date.now(),
		});
	}
	await write(join(root, "downloads", "index.json"), JSON.stringify(entries));
}
