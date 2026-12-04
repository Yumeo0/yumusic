import {
	type KeyboardEvent,
	type PointerEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	createSpring,
	GestureVelocity,
	prefersReducedMotion,
	projectMomentum,
	rubberband,
} from "@/lib/motion/spring";
import { WRAPPED_SWIPE_AXIS_THRESHOLD } from "./use-wrapped-chapter-scroll";

type Drag = {
	distance: number;
	id: number;
	x: number;
	y: number;
	origin?: number;
	velocity: GestureVelocity;
};

/** Keeps the horizontal gesture inside a reveal while vertical swipes page the story. */
export function useWrappedRevealSwipe({
	active,
	count,
	canMove,
	dragDistance = (element) => element.clientWidth / 3,
	overshoot = false,
	presentPosition,
	response = 0.32,
	onComplete,
}: {
	active: boolean;
	count: number;
	canMove?: (index: number) => boolean;
	dragDistance?: (element: HTMLElement) => number;
	overshoot?: boolean;
	presentPosition?: (position: number) => void;
	response?: number;
	onComplete: () => void;
}) {
	const [index, setIndex] = useState(0);
	const selected = useRef(0);
	const ref = useRef<HTMLElement>(null);
	const spring = useRef<ReturnType<typeof createSpring> | null>(null);
	const drag = useRef<Drag | null>(null);

	useLayoutEffect(() => {
		const element = ref.current;
		if (!element) return;
		const present =
			presentPosition ??
			((position: number) =>
				element.style.setProperty(
					"--wrapped-reveal-position",
					String(position),
				));
		present(selected.current);
		if (!active) return;
		if (
			element.ownerDocument.activeElement ===
			element.closest(".wrapped-story-viewport")
		)
			element.focus({ preventScroll: true });
		const motion = createSpring(selected.current, present, 0.005);
		spring.current = motion;
		return () => {
			drag.current = null;
			motion.stop();
			spring.current = null;
		};
	}, [active, presentPosition]);

	function move(direction: -1 | 1, velocity?: number) {
		if (!active || count < 1 || canMove?.(selected.current) === false) return;
		const next = selected.current + direction;
		if (next === count) {
			spring.current?.animate(selected.current, { response });
			onComplete();
			return;
		}
		selected.current = Math.max(0, next);
		setIndex(selected.current);
		const motion = spring.current;
		if (!motion) return;
		// A flick still carries energy when the drag already reached the sleeve.
		const maxVelocity = Math.max(
			overshoot ? 2.4 : 0,
			Math.abs(selected.current - motion.position) * 16,
		);
		motion.animate(selected.current, {
			momentum: overshoot && velocity !== undefined,
			response,
			velocity:
				velocity === undefined
					? undefined
					: Math.max(-maxVelocity, Math.min(maxVelocity, velocity)),
		});
	}

	function onPointerDown(event: PointerEvent<HTMLElement>) {
		if (
			!active ||
			count < 1 ||
			canMove?.(selected.current) === false ||
			!event.isPrimary ||
			event.button !== 0 ||
			(event.target instanceof Element && event.target.closest("button, a"))
		)
			return;
		const velocity = new GestureVelocity();
		velocity.add(0, event.timeStamp);
		drag.current = {
			distance: Math.max(1, dragDistance(event.currentTarget)),
			id: event.pointerId,
			x: event.clientX,
			y: event.clientY,
			velocity,
		};
	}

	function onPointerMove(event: PointerEvent<HTMLElement>) {
		const gesture = drag.current;
		const motion = spring.current;
		if (!gesture || gesture.id !== event.pointerId || !motion) return;
		const travel = gesture.x - event.clientX;
		if (gesture.origin === undefined) {
			const x = Math.abs(travel);
			const y = Math.abs(event.clientY - gesture.y);
			if (Math.max(x, y) < WRAPPED_SWIPE_AXIS_THRESHOLD) return;
			if (y >= x) {
				drag.current = null;
				return;
			}
			gesture.origin = motion.position;
			event.currentTarget.setPointerCapture(event.pointerId);
		}
		event.preventDefault();
		gesture.velocity.add(travel, event.timeStamp);
		if (prefersReducedMotion()) return;
		const position = gesture.origin + travel / gesture.distance;
		const min = Math.min(gesture.origin, Math.max(0, selected.current - 1));
		const max = Math.max(
			gesture.origin,
			Math.min(count - 1, selected.current + 1),
		);
		const limit = Math.max(min, Math.min(max, position));
		motion.jump(limit + rubberband(position - limit, 0.45));
	}

	function endDrag(event: PointerEvent<HTMLElement>) {
		const gesture = drag.current;
		if (!gesture || gesture.id !== event.pointerId) return;
		drag.current = null;
		if (gesture.origin === undefined) return;
		if (event.type === "pointerup") {
			const width = event.currentTarget.getBoundingClientRect().width;
			const velocity = gesture.velocity.read(event.timeStamp);
			const distance = gesture.x - event.clientX;
			const projected = distance + projectMomentum(velocity, 0.99);
			const threshold = Math.min(64, Math.max(32, width * 0.12));
			if (Math.abs(projected) >= threshold) {
				move(projected > 0 ? 1 : -1, velocity / gesture.distance);
				return;
			}
		}
		spring.current?.animate(selected.current, { response });
	}

	function onKeyDown(event: KeyboardEvent<HTMLElement>) {
		if (
			!active ||
			count < 1 ||
			event.defaultPrevented ||
			event.altKey ||
			event.ctrlKey ||
			event.metaKey ||
			(event.key !== "ArrowLeft" && event.key !== "ArrowRight")
		)
			return;
		event.preventDefault();
		move(event.key === "ArrowRight" ? 1 : -1);
	}

	return {
		index,
		move,
		swipe: {
			"data-ranking-reveal": "",
			ref,
			onKeyDown,
			onLostPointerCapture(event: PointerEvent<HTMLElement>) {
				if (event.target === event.currentTarget) endDrag(event);
			},
			onPointerCancel: endDrag,
			onPointerDown,
			onPointerMove,
			onPointerUp: endDrag,
		},
	};
}
