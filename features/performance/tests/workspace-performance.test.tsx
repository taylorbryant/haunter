import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { installTestDom, uninstallTestDom } from "@/tests/setup-dom";
import { watchContent } from "../client/watch-content";
import type { WorkspaceSample } from "../schemas";

beforeEach(installTestDom);
afterEach(async () => {
	cleanup();
	mock.restore();
	await uninstallTestDom();
});

test("an editor visible before the collector loads keeps its original readiness time and block count", async () => {
	window.history.replaceState(null, "", "/w/team/p/page");
	spyOn(performance, "getEntriesByType").mockReturnValue([
		{
			name: window.location.href,
			responseStart: 50,
		} as PerformanceNavigationTiming,
	]);
	const clock = spyOn(performance, "now").mockReturnValue(250);
	const editor = document.createElement("div");
	editor.className = "bn-editor";
	editor.setAttribute("contenteditable", "true");
	editor.innerHTML = '<div class="bn-block-outer"></div>';
	show(editor);
	document.body.append(editor);

	const chunk = Promise.withResolvers<void>();
	const ready = mock(() => {});
	const registration = mock.module("next/web-vitals", async () => {
		await chunk.promise;
		return { useReportWebVitals: ready };
	});
	const sent: WorkspaceSample[] = [];
	spyOn(globalThis, "fetch").mockImplementation((async (input, options) => {
		sent.push((await new Request(input, options).json()) as WorkspaceSample);
		return Response.json({ recorded: true });
	}) as typeof fetch);
	const rate = process.env.NEXT_PUBLIC_PERFORMANCE_SAMPLE_RATE;
	process.env.NEXT_PUBLIC_PERFORMANCE_SAMPLE_RATE = "1";
	try {
		const { WorkspacePerformance } =
			await import("../components/workspace-performance");
		render(<WorkspacePerformance />);
		await twoFrames();
		expect(ready).not.toHaveBeenCalled();
		clock.mockReturnValue(2500);
		editor.innerHTML = '<div class="bn-block-outer"></div>'.repeat(100);
		await act(async () => {
			chunk.resolve();
			await registration;
		});
		await waitFor(() => expect(ready).toHaveBeenCalled());
		await twoFrames();
		Object.defineProperty(document, "visibilityState", {
			value: "hidden",
			configurable: true,
		});
		document.dispatchEvent(new Event("visibilitychange"));
		document.dispatchEvent(new Event("visibilitychange"));
		await waitFor(() => expect(sent).toHaveLength(1));
		expect(sent[0]).toMatchObject({ editableMs: 250, blocks: "under100" });
	} finally {
		chunk.resolve();
		if (rate === undefined)
			delete process.env.NEXT_PUBLIC_PERFORMANCE_SAMPLE_RATE;
		else process.env.NEXT_PUBLIC_PERFORMANCE_SAMPLE_RATE = rate;
	}
});

test("a canvas that mounts later updates the pending sample only once", async () => {
	window.history.replaceState(null, "", "/w/team/c/canvas");
	const sample: WorkspaceSample = {
		entry: "canvas",
		viewport: "wide",
		ttfbMs: 50,
	};
	const clock = spyOn(performance, "now").mockReturnValue(100);
	const stop = watchContent(sample);
	try {
		await twoFrames();
		expect(sample.canvasMs).toBeUndefined();
		clock.mockReturnValue(700);
		const canvas = document.createElement("div");
		canvas.className = "tl-canvas";
		show(canvas);
		document.body.append(canvas);
		await waitFor(() => expect(sample.canvasMs).toBe(700));
		clock.mockReturnValue(1500);
		canvas.append(document.createElement("div"));
		await twoFrames();
		expect(sample.canvasMs).toBe(700);
	} finally {
		stop?.();
	}
});

function show(element: HTMLElement) {
	const rect = new DOMRect(0, 0, 300, 200);
	spyOn(element, "getClientRects").mockReturnValue(
		Object.assign([rect], {
			item: (index: number) => (index === 0 ? rect : null),
		}),
	);
}

function twoFrames() {
	return new Promise<void>((resolve) =>
		requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
	);
}
