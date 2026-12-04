import { ArrowLeft, Play } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Button, buttonVariants } from "@/components/ui/button";
import { WrappedExperience } from "@/components/wrapped/wrapped-story";
import { wrappedPreviewSnapshot } from "@/lib/wrapped/preview-fixture";
import { WRAPPED_RARITY_TIERS, type WrappedRarity } from "@/lib/wrapped/rarity";
import { WRAPPED_SECTIONS } from "@/lib/wrapped/sections";
import type { WrappedChapter } from "@/lib/wrapped/story";

const chapters = [
	{ id: "opening", title: "Opening" },
	...WRAPPED_SECTIONS,
	{ id: "finale", title: "Finale" },
] as const;

const selectClass =
	"h-10 w-full rounded-lg border border-input bg-card px-3 text-sm text-foreground outline-ring focus-visible:outline-2";
const snapshot = wrappedPreviewSnapshot("eclipse");

function RarityPicker({
	id,
	scene,
	onChange,
	className,
}: {
	id?: string;
	scene: WrappedRarity["scene"];
	onChange: (scene: WrappedRarity["scene"]) => void;
	className: string;
}) {
	return (
		<select
			aria-label="Taste rarity scene"
			className={className}
			id={id}
			onChange={(event) =>
				onChange(event.currentTarget.value as WrappedRarity["scene"])
			}
			value={scene}
		>
			{WRAPPED_RARITY_TIERS.map(({ event, scene }) => (
				<option key={scene} value={scene}>
					{event}
				</option>
			))}
		</select>
	);
}

export default function WrappedPreviewPage() {
	const [chapter, setChapter] = useState<WrappedChapter["id"]>("opening");
	const [scene, setScene] = useState<WrappedRarity["scene"]>("eclipse");
	const [open, setOpen] = useState(false);
	const rarity = useMemo(
		() => wrappedPreviewSnapshot(scene).insights.rarity,
		[scene],
	);

	return (
		<div className="mx-auto flex max-w-3xl flex-col items-start gap-6 px-5 pt-8 sm:px-8">
			<Link
				className={buttonVariants({ variant: "ghost", size: "sm" })}
				to="/settings/wrapped"
			>
				<ArrowLeft data-icon="inline-start" /> Your Wraps
			</Link>
			<header className="space-y-2">
				<h1 className="text-3xl font-bold tracking-tight">Wrapped preview</h1>
				<p className="text-sm text-muted-foreground">
					Preview the story with sample data. Autoplay starts paused.
				</p>
			</header>
			<form
				className="grid w-full max-w-xl gap-4 sm:grid-cols-2"
				onSubmit={(event) => {
					event.preventDefault();
					setOpen(true);
				}}
			>
				<label className="grid gap-1.5 text-sm font-medium">
					Start at
					<select
						className={selectClass}
						onChange={(event) =>
							setChapter(event.currentTarget.value as WrappedChapter["id"])
						}
						value={chapter}
					>
						{chapters.map(({ id, title }) => (
							<option key={id} value={id}>
								{title}
							</option>
						))}
					</select>
				</label>
				<label
					className="grid gap-1.5 text-sm font-medium"
					htmlFor="wrapped-preview-rarity"
				>
					Taste rarity
					<RarityPicker
						className={selectClass}
						id="wrapped-preview-rarity"
						onChange={setScene}
						scene={scene}
					/>
				</label>
				<Button className="w-fit sm:col-span-2" type="submit">
					<Play data-icon="inline-start" /> Open preview
				</Button>
			</form>
			{open && (
				<WrappedExperience
					onClose={() => setOpen(false)}
					preview={{
						chapter,
						rarity,
						controls: (
							<RarityPicker
								className="pointer-events-auto h-9 max-w-[min(50vw,14rem)] rounded-md border border-current/25 bg-background px-2 text-xs font-medium text-foreground outline-ring focus-visible:outline-2"
								onChange={setScene}
								scene={scene}
							/>
						),
					}}
					snapshot={snapshot}
					username="Sample listener"
				/>
			)}
		</div>
	);
}
