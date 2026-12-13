import { expect, test } from "bun:test";
import { addVital, sampleRate, workspaceEntry } from "../client/sample";
import { type WorkspaceSample, WorkspaceSampleSchema } from "../schemas";

const base: WorkspaceSample = { entry: "page", viewport: "wide", ttfbMs: 100 };

test("sampling is production-only by default and invalid overrides disable it", () => {
	expect(sampleRate(undefined, true)).toBe(0.1);
	expect(sampleRate(undefined, false)).toBe(0);
	expect(sampleRate("1", false)).toBe(1);
	expect(sampleRate("0.05", true)).toBe(0.05);
	for (const value of ["", "-1", "0", "2", "NaN", "invalid"])
		expect(sampleRate(value, true)).toBe(0);
});

test("labels drop resource identities and exclude public and embedded views", () => {
	expect(workspaceEntry("/w/a/p/secret")).toBe("page");
	expect(workspaceEntry("/w/b/c/private/")).toBe("canvas");
	for (const route of ["canvases", "trash", "tasks", "home"] as const)
		expect(workspaceEntry(`/w/private/${route}`)).toBe(route);
	for (const path of [
		"/",
		"/share/abc",
		"/embed/w/a/p/b",
		"/w/a/p/b/x",
		"/w/a/other",
	])
		expect(workspaceEntry(path)).toBeNull();
});

test("only supported finite vitals are recorded, including a genuine zero CLS", () => {
	const sample = { ...base };
	addVital(sample, { name: "LCP", value: 321.9 });
	addVital(sample, {
		name: "LCP",
		value: 96,
		navigationType: "soft-navigation",
	});
	addVital(sample, { name: "CLS", value: 0 });
	addVital(sample, { name: "TTFB", value: 10 });
	for (const value of [-1, Number.NaN, Number.POSITIVE_INFINITY, 120001])
		addVital(sample, { name: "INP", value });
	expect(sample).toEqual({ ...base, lcpMs: 322, cls: 0 });
	addVital(sample, { name: "CLS", value: 0.01234 });
	addVital(sample, { name: "INP", value: 48.1 });
	expect(sample).toEqual({ ...base, lcpMs: 322, cls: 0.0123, inpMs: 48 });
});

test("log ingestion rejects unknown fields, arbitrary strings and invalid measurements", () => {
	expect(
		WorkspaceSampleSchema.safeParse({
			...base,
			editableMs: 0,
			blocks: "1000plus",
		}).success,
	).toBe(true);
	for (const fields of [
		{ path: "/w/private" },
		{ userId: "private" },
		{ entry: "user content" },
		{ blocks: 1337 },
		{ viewport: "custom" },
		{ inpMs: 1.2 },
		{ ttfbMs: -1 },
		{ editableMs: 120001 },
		{ cls: Number.NaN },
		{ lcpMs: Number.POSITIVE_INFINITY },
	])
		expect(
			WorkspaceSampleSchema.safeParse({ ...base, ...fields }).success,
		).toBe(false);
});
