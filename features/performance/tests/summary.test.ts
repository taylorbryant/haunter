import { expect, test } from "bun:test";
import {
	readSample,
	summarize,
} from "@/scripts/summarize-workspace-performance";
import type { WorkspaceSample } from "../schemas";

const page: WorkspaceSample = { entry: "page", viewport: "narrow", ttfbMs: 80 };

test("summary reads only validated samples from local or wrapped log lines", () => {
	const line = JSON.stringify({ msg: "workspace.performance", sample: page });
	expect(readSample(line)).toEqual(page);
	expect(
		readSample(JSON.stringify({ message: line, requestId: "omitted" })),
	).toEqual(page);
	expect(readSample("Log output")).toBeUndefined();
	expect(
		readSample(line.replace("workspace.performance", "other")),
	).toBeUndefined();
	expect(readSample(line.replace("narrow", "unknown"))).toBeUndefined();
});

test("p75 uses only observed values and separates route, width and optional size", () => {
	const samples: WorkspaceSample[] = [
		{ ...page, inpMs: 80, blocks: "1000plus" },
		{ ...page, inpMs: 30, blocks: "1000plus" },
		{ ...page, inpMs: 60, blocks: "under100" },
		{ ...page, inpMs: 20, blocks: "under100" },
		{ ...page, cls: 0 },
		{ ...page, viewport: "wide" },
		{ ...page, entry: "tasks" },
	];
	const rows = summarize(samples);
	expect(rows).toHaveLength(3);
	expect(rows[0].samples).toBe(5);
	expect(rows[0].inpMs).toEqual({ n: 4, p75: 60 });
	expect(rows[0].cls).toEqual({ n: 1, p75: 0 });
	expect(rows[0].lcpMs).toEqual({ n: 0, p75: null });
	expect(summarize(samples, true).map((row) => row.group)).toEqual([
		"page/narrow/1000plus",
		"page/narrow/under100",
		"page/narrow/unknown",
		"page/wide/unknown",
		"tasks/narrow",
	]);
});
