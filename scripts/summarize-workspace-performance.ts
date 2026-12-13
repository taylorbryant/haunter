import { createInterface } from "node:readline";
import {
	WorkspaceSampleSchema,
	type WorkspaceSample,
} from "@/features/performance/schemas";

// Accept local Pino lines and the message envelope from vercel logs --json.
export function readSample(line: string): WorkspaceSample | undefined {
	try {
		const row = JSON.parse(line);
		const event =
			typeof row.message === "string" ? JSON.parse(row.message) : row;
		if (event.msg !== "workspace.performance") return;
		return WorkspaceSampleSchema.safeParse(event.sample).data;
	} catch {
		// Build output and unrelated log messages can be plain text.
		return;
	}
}

export function summarize(samples: WorkspaceSample[], bySize = false) {
	const groups = new Map<string, WorkspaceSample[]>();
	for (const sample of samples) {
		const key = [sample.entry, sample.viewport];
		const label =
			bySize && sample.entry === "page"
				? [...key, sample.blocks ?? "unknown"].join("/")
				: key.join("/");
		const rows = groups.get(label) ?? [];
		rows.push(sample);
		groups.set(label, rows);
	}
	return Array.from(groups, ([group, rows]) => {
		const p75 = (
			key: "ttfbMs" | "lcpMs" | "inpMs" | "cls" | "editableMs" | "canvasMs",
		) => {
			const values = rows
				.map((row) => row[key])
				.filter((v) => v !== undefined)
				.sort((a, b) => a - b);
			return {
				n: values.length,
				p75: values.length ? values[Math.ceil(values.length * 0.75) - 1] : null,
			};
		};
		return {
			group,
			samples: rows.length,
			ttfbMs: p75("ttfbMs"),
			lcpMs: p75("lcpMs"),
			inpMs: p75("inpMs"),
			cls: p75("cls"),
			editableMs: p75("editableMs"),
			canvasMs: p75("canvasMs"),
		};
	});
}

if (import.meta.main) {
	const samples = [];
	for await (const line of createInterface({ input: process.stdin })) {
		const sample = readSample(line);
		if (sample) samples.push(sample);
	}
	console.log(
		JSON.stringify(
			summarize(samples, process.argv.includes("--by-size")),
			null,
			2,
		),
	);
}
