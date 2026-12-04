import { type CSSProperties, Fragment, useId } from "react";
import type { WrappedRarity } from "@/lib/wrapped/rarity";
import "./wrapped-rarity-scene.css";

const stars = [
	[59, 126, 1.6],
	[87, 67, 1.1],
	[104, 286, 1.2],
	[126, 99, 2],
	[139, 336, 1.6],
	[169, 148, 1.3],
	[184, 61, 1.5],
	[200, 307, 1.1],
	[232, 100, 1],
	[254, 330, 1.4],
	[315, 59, 1.3],
	[344, 324, 1.2],
	[367, 97, 1.8],
	[390, 283, 1.4],
	[417, 359, 1.4],
	[435, 111, 1.2],
	[452, 258, 2],
	[477, 61, 1.6],
	[489, 300, 1.1],
	[520, 214, 1.4],
];

const starbursts = [
	[105, 201, 8],
	[485, 137, 7],
	[327, 351, 6],
];

const skyStars = Array.from({ length: 68 }, (_, index) => {
	const x = (index * 137 + (index % 7) * 29) % 997;
	const y = (index * 227 + (index % 5) * 43) % 983;
	return {
		id: index,
		glitter: index % 4 === 1,
		style: {
			left: `${(x + 2) / 10}%`,
			top: `${(y + 6) / 10}%`,
			"--sky-star-size": `${1 + (index % 5) * 0.45}px`,
			"--sky-star-opacity": 0.21 + (index % 4) * 0.09,
			"--sky-star-delay": `${-((index * 631) % 8200)}ms`,
		} as CSSProperties,
	};
});

export function WrappedRaritySky() {
	return (
		<div aria-hidden="true" className="wrapped-rarity-sky">
			<svg
				aria-hidden="true"
				className="wrapped-rarity-sky-traces"
				fill="none"
				preserveAspectRatio="none"
				viewBox="0 0 1000 660"
			>
				<path
					d="M553-35Q827 89 1070 63M458-34Q775 131 1070 95M435-34Q740 153 1070 119M-80 521Q224 663 585 624M-80 554Q182 683 578 654"
					stroke="currentColor"
					vectorEffect="non-scaling-stroke"
				/>
			</svg>
			{skyStars.map(({ id, glitter, style }) => (
				<span
					className="wrapped-rarity-sky-star"
					data-glitter={glitter || undefined}
					key={id}
					style={style}
				/>
			))}
		</div>
	);
}

function StarField() {
	return (
		<g className="wrapped-rarity-stars" fill="currentColor">
			{stars.map(([x, y, r]) => (
				<circle cx={x} cy={y} key={x} opacity={r > 1.5 ? 0.65 : 0.34} r={r} />
			))}
			{starbursts.map(([x, y, size]) => (
				<path
					d="M0-1Q0 0 1 0 0 0 0 1 0 0-1 0 0 0 0-1Z"
					key={x}
					opacity=".73"
					transform={`translate(${x} ${y}) scale(${size})`}
				/>
			))}
		</g>
	);
}

function Sunrise({ id }: { id: string }) {
	return (
		<>
			<defs>
				<clipPath id={`${id}-sky`}>
					<path d="M0 0h560v260H0z" />
				</clipPath>
				<linearGradient id={`${id}-sun`} x2="0" y2="1">
					<stop stopColor="#fff5c9" />
					<stop offset="1" stopColor="#ff925f" />
				</linearGradient>
				<radialGradient id={`${id}-light`}>
					<stop stopColor="#ff9352" stopOpacity=".56" />
					<stop offset="1" stopColor="#ff9352" stopOpacity="0" />
				</radialGradient>
			</defs>
			<ellipse
				className="wrapped-rarity-sun-glow"
				cx="280"
				cy="250"
				fill={`url(#${id}-light)`}
				rx="255"
				ry="134"
			/>
			<g clipPath={`url(#${id}-sky)`}>
				<StarField />
				<g className="wrapped-rarity-sunrise">
					<g className="wrapped-rarity-sun-halo" fill="none" stroke="#ffd19e">
						<circle cx="280" cy="212" opacity=".42" r="115" />
						<circle cx="280" cy="212" opacity=".23" r="140" />
						<circle cx="280" cy="212" opacity=".13" r="169" />
					</g>
					<circle cx="280" cy="212" fill={`url(#${id}-sun)`} r="91" />
					<path
						d="M193 235h174m-171 9h168m-164 9h160"
						opacity=".28"
						stroke="#753349"
					/>
				</g>
			</g>
			<g fill="none" strokeLinecap="round">
				<path d="M28 260h504" opacity=".78" stroke="#ffd19e" />
				<g className="wrapped-rarity-reflection">
					<path
						d="M73 272h414m-380 15h346M148 309h264m-216 29h168"
						opacity=".36"
						stroke="#ffaf85"
					/>
					<g
						className="wrapped-rarity-reflection-glints"
						opacity=".8"
						stroke="#ffd19e"
					>
						<path d="M241 272h78" />
						<path d="M219 287h122" />
						<path d="M188 309h184" />
						<path d="M265 338h30" />
					</g>
					<path
						d="M97 319h38m300 0h39M51 280h33m392 0h33"
						opacity=".24"
						stroke="currentColor"
					/>
				</g>
			</g>
		</>
	);
}

function Conjunction({ id }: { id: string }) {
	const glint = (
		<ellipse
			className="wrapped-rarity-orbit-glint"
			cx="280"
			cy="210"
			fill="none"
			opacity=".85"
			pathLength="100"
			rx="245"
			ry="63"
			stroke="currentColor"
			strokeDasharray="5 95"
			strokeLinecap="round"
			strokeWidth="1.8"
		/>
	);
	return (
		<>
			<defs>
				<radialGradient cx=".29" cy=".29" id={`${id}-globe`} r=".72">
					<stop stopColor="#dbfff0" />
					<stop offset=".48" stopColor="#77d7d9" />
					<stop offset="1" stopColor="#20517a" />
				</radialGradient>
				<radialGradient id={`${id}-halo`}>
					<stop stopColor="#7ce7d7" stopOpacity=".26" />
					<stop offset="1" stopColor="#7ce7d7" stopOpacity="0" />
				</radialGradient>
				<linearGradient id={`${id}-outer`} x2=".8" y2="1">
					<stop stopColor="#eadbff" />
					<stop offset="1" stopColor="#7463b0" />
				</linearGradient>
				<clipPath id={`${id}-surface`}>
					<circle cx="280" cy="210" r="88" />
				</clipPath>
				<clipPath id={`${id}-orbit-front`}>
					<rect height="210" width="560" y="210" />
				</clipPath>
			</defs>
			<circle cx="280" cy="210" fill={`url(#${id}-halo)`} r="200" />
			<StarField />
			<g transform="rotate(-24 280 210)">
				<g fill="none" stroke="currentColor">
					<ellipse cx="280" cy="210" opacity=".35" rx="245" ry="63" />
					<ellipse cx="280" cy="210" opacity=".24" rx="210" ry="107" />
					<path d="M29 210h502" opacity=".33" strokeDasharray="2 7" />
				</g>
				{glint}
				<circle cx="280" cy="210" fill={`url(#${id}-globe)`} r="88" />
				<g clipPath={`url(#${id}-surface)`} fill="none" stroke="#e4fffa">
					<g className="wrapped-rarity-planet-bands">
						<path
							d="M160 163q124 69 242 4m-242 16q122 77 242 12m-242 24q122 61 242 8"
							opacity=".23"
							strokeWidth="7"
						/>
						<path
							d="M160 244q122 59 242 2m-242 21q122 47 242 3"
							opacity=".24"
						/>
						<path
							d="M277 222q8-11 27-9c21 1 27 9 10 14-16 5-35 3-37-5Z"
							fill="#d6fff5"
							opacity=".31"
						/>
					</g>
				</g>
				<path
					d="M35 210a245 63 0 0 0 490 0"
					fill="none"
					opacity=".66"
					stroke="currentColor"
				/>
				{/* The front glint fills only the part of its path the globe occludes. */}
				<g clipPath={`url(#${id}-surface)`}>
					<g clipPath={`url(#${id}-orbit-front)`}>{glint}</g>
				</g>
				<g className="wrapped-rarity-planet-near">
					<circle cx="117" cy="210" fill={`url(#${id}-outer)`} r="35" />
					<path
						d="M83 213q36 12 68-7"
						fill="none"
						opacity=".62"
						stroke="#f4e3ff"
					/>
				</g>
				<g className="wrapped-rarity-planet-far">
					<circle cx="444" cy="210" fill="#edb793" r="23" />
					<path
						d="M423 215q23 7 42-7"
						fill="none"
						opacity=".7"
						stroke="#ffe8c7"
					/>
				</g>
			</g>
		</>
	);
}

const meteorPalettes = {
	gold: { heat: "#ffdbb0", edge: "#ffae96", trail: "#d7a8ff" },
	rose: { heat: "#ffe1f2", edge: "#f7a8d7", trail: "#cda4f8" },
	ice: { heat: "#e0f6ff", edge: "#9bc8ef", trail: "#a5baff" },
};

const meteors = [
	{ x: 127, y: 156, scale: 0.78, delay: -1.88, palette: "rose" },
	{ x: 251, y: 238, scale: 1.42, delay: -0.17, palette: "gold" },
	{ x: 391, y: 226, scale: 0.84, delay: -3.66, palette: "ice" },
	{ x: 112, y: 292, scale: 0.74, delay: -1.08, palette: "gold" },
	{ x: 302, y: 322, scale: 0.96, delay: -2.86, palette: "ice" },
] as const;

const meteorSparks = [
	{ angle: -36, distance: 33, length: 3, color: "#e5bdff" },
	{ angle: -14, distance: 52, length: 5, color: "#fff1bd" },
	{ angle: 17, distance: 43, length: 4, color: "#ffd39c" },
	{ angle: 46, distance: 28, length: 3, color: "#fff1bd" },
	{ angle: 156, distance: 23, length: 2.5, color: "#e5bdff" },
];

function MeteorShower({ id }: { id: string }) {
	return (
		<>
			<defs>
				{Object.entries(meteorPalettes).map(
					([palette, { heat, edge, trail }]) => (
						<Fragment key={palette}>
							<linearGradient id={`${id}-${palette}-trail`}>
								<stop stopColor={heat} stopOpacity=".94" />
								<stop offset=".29" stopColor={trail} stopOpacity=".58" />
								<stop offset="1" stopColor={trail} stopOpacity="0" />
							</linearGradient>
							<radialGradient id={`${id}-${palette}-glow`}>
								<stop stopColor={heat} stopOpacity=".91" />
								<stop offset=".36" stopColor={trail} stopOpacity=".51" />
								<stop offset="1" stopColor={trail} stopOpacity="0" />
							</radialGradient>
							<radialGradient
								cx=".34"
								cy=".4"
								id={`${id}-${palette}-core`}
								r=".66"
							>
								<stop stopColor="#fffdf3" />
								<stop offset=".4" stopColor={heat} />
								<stop offset="1" stopColor={edge} />
							</radialGradient>
						</Fragment>
					),
				)}
				<radialGradient id={`${id}-mist`}>
					<stop stopColor="#ac77ef" stopOpacity=".32" />
					<stop offset="1" stopColor="#ac77ef" stopOpacity="0" />
				</radialGradient>
			</defs>
			<ellipse
				cx="278"
				cy="209"
				fill={`url(#${id}-mist)`}
				rx="280"
				ry="114"
				transform="rotate(-33 278 209)"
			/>
			<StarField />
			<g fill="none" opacity=".22" stroke="currentColor">
				<path
					d="M35 323 415 62m-87 254L526 180M47 186 212 73"
					strokeDasharray="1 9"
				/>
				<path d="M122 324h12m-6-6v12m308-236h12m-6-6v12" />
			</g>
			{meteors.map(({ x, y, scale, delay, palette }) => (
				<g key={x} transform={`translate(${x} ${y}) rotate(-35)`}>
					<g
						className="wrapped-rarity-meteor"
						style={
							{
								"--meteor-delay": `${delay}s`,
								"--meteor-scale": scale,
							} as CSSProperties
						}
					>
						<g className="wrapped-rarity-meteor-tail">
							<path
								d="M3-6C27-6 59-2 115 0C59 2 27 6 3 6Z"
								fill={`url(#${id}-${palette}-trail)`}
							/>
							<path
								d="M13-7Q48-8 80-3M20 6Q43 8 73 3"
								fill="none"
								opacity=".58"
								stroke={`url(#${id}-${palette}-trail)`}
							/>
						</g>
						<g className="wrapped-rarity-meteor-core">
							<ellipse fill={`url(#${id}-${palette}-glow)`} rx="24" ry="17" />
							<path
								d="M-12 0C-12-5-7-8-2-8Q3-8 11 0Q3 8-2 8C-7 8-12 5-12 0Z"
								fill={`url(#${id}-${palette}-core)`}
							/>
							<ellipse cx="-5" cy="-2" fill="#fffefa" rx="4" ry="2.1" />
						</g>
						<g className="wrapped-rarity-meteor-burnout">
							<g className="wrapped-rarity-meteor-flare">
								<ellipse fill={`url(#${id}-${palette}-glow)`} rx="40" ry="26" />
								<path
									d="M-19 0Q0-2 0-11Q0-2 19 0Q0 2 0 11Q0 2-19 0Z"
									fill={meteorPalettes[palette].heat}
								/>
							</g>
							{meteorSparks.map(({ angle, distance, length, color }) => (
								<g key={angle} transform={`rotate(${angle})`}>
									<ellipse
										className="wrapped-rarity-meteor-spark"
										fill={color}
										rx={length}
										ry="1.25"
										style={
											{
												"--meteor-spark-flight": `${distance}px`,
											} as CSSProperties
										}
									/>
								</g>
							))}
						</g>
					</g>
				</g>
			))}
		</>
	);
}

function Eclipse({ id }: { id: string }) {
	return (
		<>
			<defs>
				<radialGradient id={`${id}-corona`}>
					<stop offset=".4" stopColor="#fff1cd" />
					<stop offset=".57" stopColor="#ffd0a2" stopOpacity=".5" />
					<stop offset=".78" stopColor="#d695ff" stopOpacity=".18" />
					<stop offset="1" stopColor="#d695ff" stopOpacity="0" />
				</radialGradient>
				<radialGradient cx=".32" cy=".24" id={`${id}-moon`} r=".84">
					<stop stopColor="#262339" />
					<stop offset="1" stopColor="#0d0a18" />
				</radialGradient>
			</defs>
			<StarField />
			<g fill="none" stroke="currentColor">
				<g className="wrapped-rarity-eclipse-orbit">
					<ellipse
						cx="280"
						cy="207"
						opacity=".32"
						rx="195"
						ry="99"
						transform="rotate(-22 280 207)"
					/>
				</g>
				<circle cx="280" cy="207" opacity=".24" r="142" strokeDasharray="1 6" />
			</g>
			<g className="wrapped-rarity-corona">
				<circle cx="280" cy="207" fill={`url(#${id}-corona)`} r="183" />
				<g fill="none" stroke="#ffdabe" strokeLinecap="round">
					{Array.from({ length: 28 }, (_, ray) => {
						const angle = ray * (360 / 28);
						return (
							<path
								d={`M280 122Q${275 + (ray % 5)} 103 ${272 + (ray % 7) * 2} ${100 - (ray % 5) * 6}`}
								key={angle}
								opacity={0.12 + (ray % 4) * 0.08}
								transform={`rotate(${angle} 280 207)`}
							/>
						);
					})}
				</g>
			</g>
			<circle cx="280" cy="207" fill="#ffddaa" r="83" />
			<circle
				className="wrapped-rarity-moon"
				cx="280"
				cy="207"
				fill={`url(#${id}-moon)`}
				r="81.5"
			/>
			<g className="wrapped-rarity-eclipse-star" fill="#fff1d2">
				<circle cx="225" cy="268" opacity=".54" r="6" />
				<path d="M225 249q0 19 16 19-16 0-16 19 0-19-16-19 16 0 16-19Z" />
			</g>
		</>
	);
}

const scenes = {
	sunrise: Sunrise,
	conjunction: Conjunction,
	meteors: MeteorShower,
	eclipse: Eclipse,
};

export function WrappedRarityScene({
	scene,
}: {
	scene: WrappedRarity["scene"];
}) {
	const id = useId();
	const Scene = scenes[scene];
	return (
		<svg
			aria-hidden="true"
			className="wrapped-rarity-scene"
			viewBox="0 0 560 420"
		>
			<Scene id={id} />
		</svg>
	);
}
