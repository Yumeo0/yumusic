import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { type Innertube, Player } from "youtubei.js/web";
import * as tauri from "../utils/tauri";
import { ensurePlayer } from "./client-session";
import * as network from "./youtube-fetch";

afterEach(() => mock.restore());

const client = () => ({ session: {} }) as Innertube;

test("concurrent tracks share one player per client and reuse it after setup", async () => {
	const ready = Promise.withResolvers<Player>();
	const create = spyOn(Player, "create").mockReturnValue(ready.promise);
	const first = client();
	const second = client();
	const a = ensurePlayer(first);
	const b = ensurePlayer(first);
	expect(create).toHaveBeenCalledTimes(1);
	expect(first.session.player).toBeUndefined();
	const player = { signature_timestamp: 42 } as Player;
	ready.resolve(player);
	await Promise.all([a, b]);
	expect(first.session.player).toBe(player);
	await ensurePlayer(first);
	expect(create).toHaveBeenCalledTimes(1);
	await ensurePlayer(second);
	expect(create).toHaveBeenCalledTimes(2);
});

test("an unsuccessful player setup can be retried on the same client", async () => {
	const youtube = client();
	const create = spyOn(Player, "create")
		.mockRejectedValueOnce(new Error("offline"))
		.mockResolvedValue({} as Player);
	await expect(ensurePlayer(youtube)).rejects.toThrow("offline");
	expect(youtube.session.player).toBeUndefined();
	await ensurePlayer(youtube);
	expect(create).toHaveBeenCalledTimes(2);
	expect(youtube.session.player).toBeDefined();
});

test("only a fresh player script schedules cleanup, once after shared setup", async () => {
	const cleanup = spyOn(tauri, "releasePlayerMemory");
	const request = spyOn(network, "youtubeFetch").mockResolvedValue(
		new Response("fixture"),
	);
	spyOn(Player, "create")
		.mockImplementationOnce(async (_, fetch) => {
			await fetch?.(new URL("https://www.youtube.com/iframe_api"));
			await fetch?.(new URL("https://www.youtube.com/s/player/v1/base.js"));
			expect(cleanup).not.toHaveBeenCalled();
			return new Player("v1", 42);
		})
		.mockImplementationOnce(async (_, fetch) => {
			await fetch?.(new URL("https://www.youtube.com/iframe_api"));
			return new Player("v1", 42);
		});

	const youtube = client();
	await Promise.all([ensurePlayer(youtube), ensurePlayer(youtube)]);
	expect(cleanup).toHaveBeenCalledTimes(1);
	await ensurePlayer(youtube);
	await ensurePlayer(client());
	expect(request).toHaveBeenCalledTimes(3);
	expect(cleanup).toHaveBeenCalledTimes(1);
});

test("a failed script download does not request garbage collection", async () => {
	const cleanup = spyOn(tauri, "releasePlayerMemory");
	spyOn(network, "youtubeFetch").mockResolvedValue(
		new Response(null, { status: 503 }),
	);
	spyOn(Player, "create").mockImplementation(async (_, fetch) => {
		const response = await fetch?.(
			new Request("https://www.youtube.com/s/player/v1/base.js"),
		);
		throw new Error(`unavailable: ${response?.status}`);
	});
	await expect(ensurePlayer(client())).rejects.toThrow("unavailable: 503");
	expect(cleanup).not.toHaveBeenCalled();
});
