import type { WorkspaceSample } from "../schemas";

export function sampleRate(value: string | undefined, production: boolean) {
	if (value === undefined) return production ? 0.1 : 0;
	const rate = Number(value);
	return rate > 0 && rate <= 1 ? rate : 0;
}

export function workspaceEntry(path: string): WorkspaceSample["entry"] | null {
	const match =
		/^\/w\/[^/]+\/(home|tasks|canvases|trash|p\/[^/]+|c\/[^/]+)\/?$/.exec(path);
	if (!match) return null;
	const route = match[1];
	if (route.startsWith("p/")) return "page";
	if (route.startsWith("c/")) return "canvas";
	if (
		route === "home" ||
		route === "tasks" ||
		route === "canvases" ||
		route === "trash"
	)
		return route;
	return null;
}

export function addVital(
	sample: WorkspaceSample,
	metric: { name: string; value: number; navigationType?: string },
) {
	// Next can also report subsequent client navigations to this callback.
	if (metric.navigationType === "soft-navigation") return;
	const { name, value } = metric;
	if (!Number.isFinite(value) || value < 0) return;
	if (name === "CLS" && value <= 100)
		sample.cls = Math.round(value * 10_000) / 10_000;
	if (value > 120_000) return;
	if (name === "LCP") sample.lcpMs = Math.round(value);
	if (name === "INP") sample.inpMs = Math.round(value);
}
