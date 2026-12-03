import type { Count } from "@/lib/wrapped/recap";

export const whole = new Intl.NumberFormat(undefined);
export const decimal = new Intl.NumberFormat(undefined, {
	maximumFractionDigits: 1,
});
const percentage = new Intl.NumberFormat(undefined, {
	style: "percent",
	maximumFractionDigits: 1,
});

export function percent(part: number, total: number) {
	return percentage.format(total ? part / total : 0);
}

export function formatDay(day: string) {
	return new Date(`${day}T12:00:00`).toLocaleDateString(undefined, {
		dateStyle: "medium",
	});
}

export function formatPeriod(value: string) {
	if (value.length === 4) return value;
	if (value.length === 7)
		return new Date(`${value}-15T12:00:00`).toLocaleDateString(undefined, {
			month: "short",
			year: "numeric",
		});
	return formatDay(value);
}

export function Chart({
	title,
	rows,
	label = "Plays",
	format = whole.format,
	timeline = false,
}: {
	title: string;
	rows: Count[];
	label?: string;
	format?: (count: number) => string;
	timeline?: boolean;
}) {
	if (!rows.length) return null;
	const max = Math.max(1, ...rows.map(({ count }) => count));
	return (
		<div className="min-w-0">
			<h3 className="mb-3 text-sm font-semibold">{title}</h3>
			{timeline ? (
				<div aria-hidden="true">
					<div className="flex h-24 items-end gap-px border-b border-border sm:gap-1">
						{rows.map(({ label: point, count }) => (
							<div
								className="min-w-0 flex-1 rounded-t-sm bg-primary"
								key={point}
								style={{ height: `${(count / max) * 100}%` }}
								title={`${point} · ${format(count)}`}
							/>
						))}
					</div>
					<div className="mt-1 flex justify-between gap-2 text-xs text-muted-foreground">
						<span>{rows[0].label}</span>
						{rows.length > 1 && <span>{rows.at(-1)?.label}</span>}
					</div>
				</div>
			) : (
				<ul aria-hidden="true" className="flex flex-col gap-3">
					{rows.map(({ label: point, count }) => (
						<li key={point}>
							<div className="flex items-baseline justify-between gap-3 text-sm">
								<span>{point}</span>
								<span className="shrink-0 tabular-nums">{format(count)}</span>
							</div>
							<div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
								<div
									className="h-full rounded-full bg-primary"
									style={{ width: `${(count / max) * 100}%` }}
								/>
							</div>
						</li>
					))}
				</ul>
			)}
			<details className="mt-3 text-sm">
				<summary className="w-fit cursor-pointer rounded text-muted-foreground outline-ring focus-visible:outline-2">
					{title} data table
				</summary>
				<table className="mt-2 w-full text-left">
					<caption className="sr-only">{title}</caption>
					<thead>
						<tr>
							<th scope="col">{title}</th>
							<th className="text-right" scope="col">
								{label}
							</th>
						</tr>
					</thead>
					<tbody>
						{rows.map(({ label: point, count }) => (
							<tr className="border-t border-border" key={point}>
								<th className="py-1 font-normal" scope="row">
									{point}
								</th>
								<td className="text-right tabular-nums">{format(count)}</td>
							</tr>
						))}
					</tbody>
				</table>
			</details>
		</div>
	);
}
