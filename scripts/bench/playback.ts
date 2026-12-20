function activate(selector: string, key?: string) {
	const target = document.querySelector<HTMLElement>(selector);
	if (!target || target.matches(":disabled"))
		throw new Error(`Unavailable control ${selector}`);
	if (key)
		target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
	else target.click();
}

// Listen before clicking. A play() call or a changed icon can precede decoding.
function timedEvent(
	event: string,
	action: () => void,
	timeout: number,
	expected?: HTMLVideoElement,
) {
	return new Promise<{ media: HTMLVideoElement; ms: number; start: number }>(
		(resolve, reject) => {
			const controller = new AbortController();
			const cleanup = () => {
				controller.abort();
				clearTimeout(timer);
			};
			const timer = setTimeout(() => {
				cleanup();
				reject(new Error(`Timed out waiting for media ${event}`));
			}, timeout);
			for (const media of document.querySelectorAll("video")) {
				if (expected && media !== expected) continue;
				const options = { signal: controller.signal };
				media.addEventListener(
					event,
					() => {
						const ms = performance.now() - start;
						cleanup();
						resolve({ media, ms, start });
					},
					options,
				);
				media.addEventListener(
					"error",
					() => {
						cleanup();
						reject(new Error(media.error?.message || "Media decode error"));
					},
					options,
				);
			}
			const start = performance.now();
			try {
				action();
			} catch (error) {
				cleanup();
				reject(error);
			}
		},
	);
}

async function advancing(media: HTMLVideoElement) {
	const initial = media.currentTime;
	const deadline = performance.now() + 5000;
	while (media.currentTime <= initial || media.paused) {
		if (performance.now() > deadline) throw new Error("Media clock stalled");
		// Inactive WebViews can suspend rendering for seconds while audio
		// continues. Check the media clock even when no frame arrives.
		await new Promise<void>((resolve) => {
			const frame = requestAnimationFrame(check);
			const timer = setTimeout(check, 16);
			function check() {
				cancelAnimationFrame(frame);
				clearTimeout(timer);
				resolve();
			}
		});
	}
}

export async function startPlayback(live: boolean) {
	for (const media of document.querySelectorAll("video")) media.muted = true;
	const { media, ms, start } = await timedEvent(
		"playing",
		() => activate('button[aria-label="Play all"]'),
		live ? 45000 : 10000,
	);
	await advancing(media);
	return {
		media,
		timings: {
			clickToPlayingMs: ms,
			clickToProgressMs: performance.now() - start,
		},
	};
}

export async function controls(media: HTMLVideoElement) {
	const toggle = () => activate("[data-mini-play]");
	const pause = await timedEvent("pause", toggle, 5000, media);
	const resume = await timedEvent("playing", toggle, 5000, media);
	await advancing(media);
	const seek = await timedEvent(
		"seeked",
		() => activate('[data-mini-progress] [aria-label="Seek"]', "PageUp"),
		5000,
		media,
	);
	if (media.currentTime < media.duration * 0.09)
		throw new Error("Seek did not move to target");
	await advancing(media);
	const previous = media.currentSrc;
	const next = await timedEvent(
		"playing",
		() => activate("[data-mini-next]"),
		10000,
	);
	if (next.media.currentSrc === previous)
		throw new Error("Next track did not change");
	await advancing(next.media);
	return {
		pauseMs: pause.ms,
		resumeMs: resume.ms,
		seekMs: seek.ms,
		nextMs: next.ms,
	};
}
