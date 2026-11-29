import { expect, test } from "bun:test";
import {
	CARET_REPORT_DELAY_MS,
	CONTEXT_REPORT_DELAY_MS,
	contextRoute,
	LiveContextTracker,
} from "../client/tracker";
import {
	type CanvasSelection,
	type PublishContextInput,
	PublishContextInputSchema,
} from "../schemas";
import { pageSelectionFixture, textEditingFixture } from "./helpers";

const pageId = crypto.randomUUID(),
	canvasId = crypto.randomUUID();
const route = { workspaceId: "workspace", pageId, canvasId: null };
const selection: CanvasSelection = {
	canvasId,
	canvasPageId: "page:one",
	selectedShapeIds: ["shape:a", "shape:b"],
	selectionCount: 2,
	textEditing: textEditingFixture,
};
function fixture(
	deliver: (input: PublishContextInput) => Promise<boolean> = async () => true,
) {
	let now = 1000;
	const calls: PublishContextInput[] = [];
	const tracker = new LiveContextTracker(
		"user",
		async (input) => {
			calls.push(PublishContextInputSchema.parse(input));
			return deliver(input);
		},
		() => now,
	);
	return {
		tracker,
		calls,
		advance: (ms: number) => {
			now += ms;
		},
	};
}

test("Home and Tasks send no reports on mount, presence changes or heartbeat", async () => {
	const { tracker, calls } = fixture();
	for (const path of ["home", "tasks"]) {
		tracker.navigate(contextRoute(`/w/workspace/${path}`));
		tracker.presence(true, true);
		tracker.heartbeat();
		await tracker.flush();
		tracker.presence(false, false);
		tracker.withdraw();
		await tracker.flush();
	}
	// Leaving before the first page report was sent needs no clear either.
	tracker.navigate(route);
	tracker.navigate(contextRoute("/w/workspace/home"));
	await tracker.flush();
	expect(calls).toHaveLength(0);
});

test("switching workspaces retries an unacknowledged clear through the active workspace", async () => {
	const { tracker, calls } = fixture(async (report) => {
		if (report.view) throw new Error("Lost response");
		return calls.length === 4;
	});
	tracker.navigate(route);
	await tracker.flush();
	tracker.navigate(null);
	await tracker.flush();
	tracker.navigate(contextRoute("/w/other-workspace/home"));
	await tracker.flush();
	tracker.heartbeat("other-workspace");
	await tracker.flush();
	tracker.heartbeat("other-workspace");
	await tracker.flush();
	expect(
		calls.map(({ workspaceId, view }) => [workspaceId, view?.pageId ?? null]),
	).toEqual([
		["workspace", pageId],
		["workspace", null],
		["other-workspace", null],
		["other-workspace", null],
	]);
	expect(calls[3].sequence).toBeGreaterThan(calls[2].sequence);
});

test("an acknowledged clear in the new workspace also silences the previous workspace", async () => {
	const { tracker, calls } = fixture();
	tracker.navigate(route);
	await tracker.flush();
	tracker.navigate({
		...route,
		workspaceId: "other-workspace",
		pageId: crypto.randomUUID(),
	});
	await tracker.flush();
	tracker.navigate(contextRoute("/w/other-workspace/home"));
	await tracker.flush();
	expect(calls).toHaveLength(3);
	expect(calls[2]).toMatchObject({
		workspaceId: "other-workspace",
		view: null,
	});

	tracker.navigate(contextRoute("/w/workspace/tasks"));
	await tracker.flush();
	tracker.heartbeat();
	await tracker.flush();
	expect(calls).toHaveLength(3);
});

test("a clear in flight suppresses duplicate withdrawals and preserves a newly opened document", async () => {
	const ack = Promise.withResolvers<boolean>();
	const { tracker, calls } = fixture(async (report) =>
		report.view ? true : ack.promise,
	);
	tracker.navigate(route);
	await tracker.flush();
	tracker.navigate(contextRoute("/w/workspace/tasks"));
	const clearing = tracker.flush();
	tracker.heartbeat();
	ack.resolve(true);
	await clearing;
	await tracker.flush();
	expect(calls).toHaveLength(2);

	const next = { ...route, pageId: crypto.randomUUID() };
	tracker.navigate(next);
	await tracker.flush();
	tracker.heartbeat();
	await tracker.flush();
	expect(calls.slice(2).map((report) => report.view?.pageId)).toEqual([
		next.pageId,
		next.pageId,
	]);
});

test("a failed clear stops retrying once the previous view can no longer be visible", async () => {
	const { tracker, calls, advance } = fixture(async (report) => {
		if (!report.view) throw new Error("Offline");
		return true;
	});
	tracker.navigate(route);
	await tracker.flush();
	tracker.heartbeat("other-workspace");
	await tracker.flush();
	expect(calls).toHaveLength(1);
	tracker.navigate(contextRoute("/w/workspace/home"));
	await tracker.flush();
	advance(15_000);
	tracker.heartbeat();
	await tracker.flush();
	expect(calls).toHaveLength(3);
	advance(5 * 60_000);
	tracker.heartbeat();
	await tracker.flush();
	expect(calls).toHaveLength(3);
});

test("page context retains capture age on blur and is mutually exclusive with canvas context", async () => {
	const { tracker, calls, advance } = fixture();
	tracker.navigate(route);
	tracker.page("workspace", pageId, pageSelectionFixture, false);
	await tracker.flush();
	expect(calls.at(-1)?.view?.pageSelection).toBeNull();
	tracker.page("workspace", pageId, pageSelectionFixture, true);
	await tracker.flush();
	advance(8000);
	tracker.presence(false, false);
	tracker.heartbeat();
	await tracker.flush();
	expect(calls.at(-1)).toMatchObject({
		contextAgeMs: 8000,
		view: { pageSelection: pageSelectionFixture, canvas: null },
	});
	tracker.canvas("workspace", pageId, selection, true);
	tracker.page("workspace", pageId, pageSelectionFixture, false);
	tracker.clearPage(pageId);
	await tracker.flush();
	expect(calls.at(-1)?.view).toEqual({
		pageId,
		canvas: selection,
		pageSelection: null,
	});
	tracker.page("workspace", pageId, pageSelectionFixture, true);
	tracker.canvas("workspace", pageId, selection, false);
	tracker.clearCanvas(canvasId);
	await tracker.flush();
	expect(calls.at(-1)?.view).toEqual({
		pageId,
		canvas: null,
		pageSelection: pageSelectionFixture,
	});
});

test("clearing, navigation and withdrawal prevent passive page reports from restoring context", async () => {
	const { tracker, calls } = fixture();
	tracker.navigate(route);
	tracker.page("workspace", pageId, pageSelectionFixture, true);
	tracker.clearPage();
	tracker.page("workspace", pageId, pageSelectionFixture, false);
	await tracker.flush();
	expect(calls.at(-1)?.view?.pageSelection).toBeNull();
	tracker.page("workspace", pageId, pageSelectionFixture, true);
	tracker.withdraw();
	tracker.page("workspace", pageId, pageSelectionFixture, false);
	await tracker.flush();
	expect(calls.at(-1)?.view).toBeNull();
	const nextPage = crypto.randomUUID();
	tracker.navigate({ ...route, pageId: nextPage });
	tracker.page("workspace", pageId, pageSelectionFixture, true);
	tracker.page("other-workspace", nextPage, pageSelectionFixture, true);
	tracker.page("workspace", nextPage, pageSelectionFixture, false);
	await tracker.flush();
	expect(calls.at(-1)?.view).toEqual({
		pageId: nextPage,
		canvas: null,
		pageSelection: null,
	});
	tracker.page("workspace", nextPage, pageSelectionFixture, true);
	tracker.clearPage(pageId);
	await tracker.flush();
	expect(calls.at(-1)?.view?.pageSelection).toEqual(pageSelectionFixture);
});

test("keeps the captured selection across blur and heartbeat without making it look newly selected", async () => {
	const { tracker, calls, advance } = fixture();
	tracker.navigate(route);
	tracker.presence(true, true);
	tracker.canvas("workspace", pageId, selection, true);
	await tracker.flush();
	advance(12_000);
	tracker.presence(false, false);
	tracker.heartbeat();
	await tracker.flush();
	expect(calls.at(-1)).toMatchObject({
		view: { pageId, canvas: selection },
		contextAgeMs: 12_000,
		reportedAt: 13_000,
		visible: false,
		focused: false,
	});
	expect(calls.at(-1)!.sequence).toBeGreaterThan(calls[0].sequence);
});

test("a queued report keeps its original timestamp while a new heartbeat gets a fresh one", async () => {
	const { tracker, calls, advance } = fixture();
	tracker.navigate(route);
	advance(130_000);
	await tracker.flush();
	expect(calls[0]).toMatchObject({ reportedAt: 1000, contextAgeMs: 130_000 });
	tracker.heartbeat();
	await tracker.flush();
	expect(calls[1]).toMatchObject({
		reportedAt: 131_000,
		contextAgeMs: 130_000,
	});
});

test("switching canvases ignores background updates and cleanup from the old canvas", async () => {
	const { tracker, calls } = fixture();
	const other = { ...selection, canvasId: crypto.randomUUID() };
	tracker.navigate(route);
	tracker.canvas("workspace", pageId, selection, true);
	tracker.canvas("workspace", pageId, other, true);
	tracker.canvas("workspace", pageId, selection, false);
	tracker.clearCanvas(canvasId);
	await tracker.flush();
	expect(calls.at(-1)?.view?.canvas?.canvasId).toBe(other.canvasId);
	tracker.clearCanvas();
	await tracker.flush();
	expect(calls.at(-1)?.view).toEqual({
		pageId,
		canvas: null,
		pageSelection: null,
	});
});

test("navigation clears selection and refuses callbacks from an old page or workspace", async () => {
	const { tracker, calls } = fixture();
	tracker.navigate(route);
	tracker.canvas("workspace", pageId, selection, true);
	const nextId = crypto.randomUUID();
	tracker.navigate({ ...route, pageId: nextId });
	tracker.canvas("workspace", pageId, selection, true);
	tracker.canvas("other-workspace", nextId, selection, true);
	await tracker.flush();
	expect(calls.at(-1)?.view).toEqual({
		pageId: nextId,
		canvas: null,
		pageSelection: null,
	});
	tracker.navigate(null);
	await tracker.flush();
	expect(calls.at(-1)?.view).toBeNull();
});

test("standalone context accepts initial reports, but clearing and withdrawal reject passive updates", async () => {
	const { tracker, calls, advance } = fixture();
	const standalone = { workspaceId: "workspace", pageId: null, canvasId };
	tracker.navigate(standalone);
	tracker.canvas("workspace", null, selection, false);
	await tracker.flush();
	expect(calls.at(-1)?.view?.canvas).toEqual(selection);
	tracker.clearCanvas();
	await tracker.flush();
	const cleared = structuredClone(calls.at(-1)!.view);
	advance(5000);
	tracker.canvas("workspace", null, selection, false);
	tracker.navigate(standalone);
	tracker.heartbeat();
	await tracker.flush();
	expect(calls.at(-1)?.view).toEqual(cleared);
	expect(calls.at(-1)?.contextAgeMs).toBe(5000);
	tracker.canvas("workspace", null, selection, true);
	await tracker.flush();
	expect(calls.at(-1)?.view?.canvas).toEqual(selection);
	tracker.withdraw();
	tracker.canvas("workspace", null, selection, false);
	await tracker.flush();
	expect(calls.at(-1)?.view).toBeNull();
	tracker.navigate(null);
	tracker.navigate(standalone);
	tracker.canvas("workspace", null, selection, false);
	await tracker.flush();
	expect(calls.at(-1)?.view?.canvas).toEqual(selection);
});

test("standalone canvases have an internal canvas page, and oversized selections are explicit", async () => {
	const { tracker, calls } = fixture();
	tracker.navigate({ workspaceId: "workspace", pageId: null, canvasId });
	tracker.canvas(
		"workspace",
		null,
		{
			...selection,
			canvasPageId: "page:two",
			selectedShapeIds: Array.from({ length: 101 }, (_, i) => "shape:" + i),
			selectionCount: 101,
		},
		true,
	);
	await tracker.flush();
	expect(calls.at(-1)?.view?.canvas?.canvasPageId).toBe("page:two");
	expect(calls.at(-1)?.view?.canvas?.selectedShapeIds).toHaveLength(100);
	expect(calls.at(-1)?.view?.canvas?.selectionCount).toBe(101);
});

test("coalesces changes while a request is pending and recovers after a failed request", async () => {
	let release!: () => void;
	const barrier = new Promise<void>((resolve) => {
		release = resolve;
	});
	const calls: PublishContextInput[] = [];
	const tracker = new LiveContextTracker("user", async (input) => {
		calls.push(input);
		if (calls.length === 1) {
			await barrier;
			throw new Error("offline");
		}
		return true;
	});
	tracker.navigate(route);
	const flight = tracker.flush();
	tracker.canvas("workspace", pageId, selection, true);
	tracker.navigate({ ...route, pageId: crypto.randomUUID() });
	release();
	await flight;
	await tracker.flush();
	expect(calls).toHaveLength(2);
	expect(calls[1].view?.canvas).toBeNull();
	expect(calls[1].sequence).toBeGreaterThan(calls[0].sequence);
});

test("tabs have distinct identities and route parsing distinguishes pages, canvases and other screens", () => {
	expect(fixture().tracker.sessionId).not.toBe(fixture().tracker.sessionId);
	expect(contextRoute("/w/workspace/p/" + pageId)).toEqual(route);
	expect(contextRoute("/w/workspace/c/" + canvasId)).toEqual({
		workspaceId: "workspace",
		pageId: null,
		canvasId,
	});
	expect(contextRoute("/w/workspace/home")).toEqual({
		workspaceId: "workspace",
		pageId: null,
		canvasId: null,
	});
	expect(contextRoute("/share/something")).toBeNull();
});

const caret = (position: number) => ({
	activeBlockId: "paragraph",
	selectedBlockIds: [],
	selectionCount: 0,
	selection: {
		coordinateSystem: "prosemirror" as const,
		kind: "text" as const,
		anchor: position,
		head: position,
		from: position,
		to: position,
		selectedText: "",
		truncated: false,
	},
});

test("coalesced caret reports retain exact latest offsets and capture age", async () => {
	const { tracker, calls, advance } = fixture();
	const delays: number[] = [];
	tracker.onChange = (delay) => delays.push(delay);
	tracker.navigate(route);
	tracker.page("workspace", pageId, caret(1), true);
	await tracker.flush();
	for (let position = 2; position <= 20; position++) {
		advance(40);
		tracker.page("workspace", pageId, caret(position), false);
		expect(delays.at(-1)).toBe(CARET_REPORT_DELAY_MS);
	}
	advance(200);
	await tracker.flush();
	expect(calls).toHaveLength(2);
	expect(calls.at(-1)).toMatchObject({
		contextAgeMs: 200,
		view: { pageSelection: caret(20) },
	});
});

test("ranges, block changes, activation and clearing preempt a queued caret report", async () => {
	const { tracker } = fixture();
	const delays: number[] = [];
	tracker.onChange = (delay) => delays.push(delay);
	tracker.navigate(route);
	tracker.page("workspace", pageId, caret(1), true);
	await tracker.flush();
	for (const interrupt of [
		() => tracker.page("workspace", pageId, pageSelectionFixture, false),
		() =>
			tracker.page(
				"workspace",
				pageId,
				{ ...caret(3), activeBlockId: "other" },
				false,
			),
		() => tracker.page("workspace", pageId, caret(2), true),
		() => tracker.clearPage(),
		() => tracker.withdraw(),
	]) {
		tracker.page("workspace", pageId, caret(1), true);
		await tracker.flush();
		tracker.page("workspace", pageId, caret(2), false);
		expect(delays.at(-1)).toBe(CARET_REPORT_DELAY_MS);
		interrupt();
		expect(delays.at(-1)).toBe(CONTEXT_REPORT_DELAY_MS);
		await tracker.flush();
	}
	tracker.page("workspace", pageId, pageSelectionFixture, true);
	await tracker.flush();
	tracker.page("workspace", pageId, caret(3), false);
	expect(delays.at(-1)).toBe(CONTEXT_REPORT_DELAY_MS);
});

test("an in-flight report retains the priority of the next queued selection", async () => {
	const gate = Promise.withResolvers<void>();
	const delays: number[] = [];
	const calls: PublishContextInput[] = [];
	const tracker = new LiveContextTracker("user", async (input) => {
		calls.push(input);
		await gate.promise;
		return true;
	});
	tracker.onChange = (delay) => delays.push(delay);
	tracker.navigate(route);
	tracker.page("workspace", pageId, caret(1), true);
	const first = tracker.flush();
	tracker.page("workspace", pageId, caret(2), false);
	expect(delays.at(-1)).toBe(CARET_REPORT_DELAY_MS);
	tracker.page("workspace", pageId, pageSelectionFixture, false);
	gate.resolve();
	await first;
	expect(delays.at(-1)).toBe(CONTEXT_REPORT_DELAY_MS);
	await tracker.flush();
	expect(calls).toHaveLength(2);
	expect(calls[1].view?.pageSelection).toEqual(pageSelectionFixture);
});
