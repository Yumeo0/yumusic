import { Disc3 } from "lucide-react";
import { type PointerEvent, type RefObject, useEffect, useRef } from "react";
import { prefersReducedMotion } from "@/lib/motion/spring";

type Tear = { id: number; x: number; direction: number; nextFleck: number };
type Peel = { progress: number; direction: number };

function scatterFoil(
	layer: HTMLElement,
	seam: number,
	direction: number,
	burst = false,
) {
	const colors = ["#f3d9ec", "#fff5d0", "#b9e8ef"];
	const count = burst ? 15 : 3;
	for (let index = 0; index < count; index++) {
		const piece = layer.ownerDocument.createElement("i");
		const spread = index / (count - 1);
		const x = burst
			? (spread - 0.5) * 112 + direction * 14
			: direction * (8 + index * 6);
		const y = burst ? 41 + ((index * 17) % 46) : 14 + index * 6;
		const spin = (index % 2 ? -1 : 1) * (65 + index * 22);
		piece.style.left = `${100 * (burst ? 0.08 + spread * 0.84 : seam)}%`;
		piece.style.backgroundColor = colors[index % colors.length];
		layer.append(piece);
		const flight = piece.animate(
			[
				{ transform: "translate3d(0, 0, 0)", opacity: 1 },
				{
					offset: 0.55,
					transform: `translate3d(${x * 0.66}px, ${-y}px, 0) rotate(${spin * 0.6}deg)`,
					opacity: 1,
				},
				{
					transform: `translate3d(${x}px, ${-y * 0.52}px, 0) rotate(${spin}deg)`,
					opacity: 0,
				},
			],
			{ duration: (burst ? 490 : 250) + (index % 5) * 38, easing: "ease-out" },
		);
		flight.onfinish = () => piece.remove();
	}
}

export function WrappedArtistPack({
	onOpen,
	sealed,
	grip,
}: {
	onOpen: () => void;
	sealed: boolean;
	grip: RefObject<HTMLButtonElement | null>;
}) {
	const pack = useRef<HTMLDivElement>(null);
	const attached = useRef<HTMLSpanElement>(null);
	const lifted = useRef<HTMLSpanElement>(null);
	const flecks = useRef<HTMLSpanElement>(null);
	const tear = useRef<Tear>(null);
	const presented = useRef<Peel>({ progress: 0, direction: 1 });
	const animation = useRef(0);
	const opening = useRef(false);

	useEffect(() => () => cancelAnimationFrame(animation.current), []);

	function paint(progress: number, direction: number) {
		presented.current = { progress, direction };
		pack.current?.toggleAttribute("data-ripping", progress > 0);
		const held = attached.current;
		const strip = lifted.current;
		if (!held || !strip) return;
		const torn = progress * 100;
		const seam = direction > 0 ? torn : 100 - torn;
		held.style.clipPath =
			direction > 0 ? `inset(0 0 0 ${torn}%)` : `inset(0 ${torn}% 0 0)`;
		strip.style.clipPath =
			direction > 0
				? `inset(0 ${100 - torn}% 0 0)`
				: `inset(0 0 0 ${100 - torn}%)`;
		strip.style.transformOrigin = `${seam}% bottom`;
		strip.style.transform = `translateY(${-2 * progress}px) rotate(${4 * direction * progress}deg)`;
	}

	function settle(to: number, duration: number, finish?: () => void) {
		cancelAnimationFrame(animation.current);
		const { progress: from, direction } = presented.current;
		const start = performance.now();
		const step = (now: number) => {
			const time = Math.max(0, Math.min(1, (now - start) / duration));
			paint(from + (to - from) * (1 - (1 - time) ** 3), direction);
			if (time < 1) animation.current = requestAnimationFrame(step);
			else finish?.();
		};
		animation.current = requestAnimationFrame(step);
	}

	function complete() {
		if (opening.current) return;
		opening.current = true;
		tear.current = null;
		if (prefersReducedMotion()) {
			onOpen();
			return;
		}
		const { direction, progress } = presented.current;
		const pop = () => {
			const strip = lifted.current;
			strip?.animate(
				[
					{ transform: strip.style.transform, opacity: 1 },
					{
						offset: 0.32,
						transform: `translate3d(${direction * 8}px, -38px, 0) rotate(${direction * 5}deg)`,
						opacity: 1,
					},
					{
						transform: `translate3d(${direction * 23}px, -83px, 0) rotate(${direction * 9}deg)`,
						opacity: 0,
					},
				],
				{
					duration: 420,
					easing: "cubic-bezier(0.19, 0.73, 0.3, 1)",
					fill: "forwards",
				},
			);
			if (flecks.current) scatterFoil(flecks.current, 0.5, direction, true);
			onOpen();
		};
		if (progress >= 1) pop();
		else settle(1, 200, pop);
	}

	function track(event: PointerEvent<HTMLButtonElement>) {
		const pull = tear.current;
		const body = pack.current;
		if (!pull || pull.id !== event.pointerId || !body) return;
		const delta = event.clientX - pull.x;
		if (!pull.direction && Math.abs(delta) < 6) return;
		pull.direction ||= Math.sign(delta);
		const { left, right, width } = body.getBoundingClientRect();
		const along =
			pull.direction > 0 ? event.clientX - left : right - event.clientX;
		// Blend in the initial bite, then keep the tear edge under the pointer.
		const bite = Math.min(1, Math.abs(delta) / 32);
		const progress = Math.min(
			1,
			Math.max(
				presented.current.progress,
				(along / Math.max(1, width - 4)) * bite,
			),
		);
		if (prefersReducedMotion())
			presented.current = { progress, direction: pull.direction };
		else paint(progress, pull.direction);
		if (progress === 1) {
			complete();
			return;
		}
		if (
			!prefersReducedMotion() &&
			flecks.current &&
			progress >= pull.nextFleck
		) {
			const seam = pull.direction > 0 ? progress : 1 - progress;
			scatterFoil(flecks.current, seam, pull.direction);
			pull.nextFleck = progress + 0.14;
		}
	}

	function release(event: PointerEvent<HTMLButtonElement>) {
		if (tear.current?.id !== event.pointerId) return;
		if (event.type === "pointerup") track(event);
		tear.current = null;
		if (opening.current) return;
		if (prefersReducedMotion())
			presented.current = { progress: 0, direction: 1 };
		else if (presented.current.progress) settle(0, 155);
	}

	return (
		<div className="wrapped-artist-pack" ref={pack}>
			<span aria-hidden="true" className="wrapped-artist-pack-front">
				<span className="wrapped-artist-pack-print">
					<span className="wrapped-artist-pack-edition">YuMusic Wrapped</span>
					<span className="wrapped-artist-pack-title">
						Top
						<br />
						Artists
					</span>
					<Disc3 className="wrapped-artist-pack-record" strokeWidth={0.65} />
				</span>
			</span>
			<span
				aria-hidden="true"
				className="wrapped-artist-pack-seal"
				ref={attached}
			>
				<span className="wrapped-artist-pack-foil" />
			</span>
			<span
				aria-hidden="true"
				className="wrapped-artist-pack-seal"
				data-lifted=""
				ref={lifted}
			>
				<span className="wrapped-artist-pack-foil" />
			</span>
			<span
				aria-hidden="true"
				className="wrapped-artist-pack-flecks"
				ref={flecks}
			/>
			{sealed && (
				<button
					aria-label="Rip open the artist pack"
					className="wrapped-artist-pack-grip"
					data-wrapped-reveal-handle=""
					onClick={(event) => {
						if (event.detail === 0) complete();
					}}
					onLostPointerCapture={release}
					onPointerCancel={release}
					onPointerDown={(event) => {
						if (!event.isPrimary || event.button !== 0 || opening.current)
							return;
						cancelAnimationFrame(animation.current);
						const pose = presented.current;
						tear.current = {
							id: event.pointerId,
							x: event.clientX,
							direction: pose.progress ? pose.direction : 0,
							nextFleck: pose.progress + 0.09,
						};
						event.currentTarget.setPointerCapture(event.pointerId);
					}}
					onPointerMove={track}
					onPointerUp={release}
					ref={grip}
					type="button"
				/>
			)}
		</div>
	);
}
