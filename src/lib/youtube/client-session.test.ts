import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { type Innertube, Player } from "youtubei.js/web";
import { ensurePlayer } from "./client-session";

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
