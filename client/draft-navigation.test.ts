import { afterEach, beforeEach, expect, test } from "bun:test";
import { setImmediate as settle } from "node:timers/promises";
import { cleanup, renderHook } from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { createElement } from "react";
import { installTestDom, uninstallTestDom } from "@/tests/setup-dom";
import { installDraftLifecycle } from "./draft-lifecycle";
import { draftRegistry } from "./draft-registry";
import {
	navigateWithDrafts,
	useDraftSafeRouter,
} from "./use-draft-safe-router";

function navigationFixture() {
	installTestDom();
	const visits: string[] = [];
	const writes: PromiseWithResolvers<void>[] = [];
	let durable = false;
	const userId = "navigation-test";
	const unregister = draftRegistry.register({
		identity: {
			key: "draft",
			userId,
			workspaceId: "workspace",
			resourceId: "page",
			resourceType: "page",
		},
		getSnapshot: () => ({
			value: "Latest text",
			serverValue: "Older text",
			serverVersion: "v1",
			error: null,
			validationError: null,
			status: durable ? "paused" : "saving-local",
			dirty: true,
			locallySaved: durable,
		}),
		subscribe: () => () => {},
		pause() {},
		resume() {},
		flushServer: async () => false,
		flushLocal: async () => {
			const write = Promise.withResolvers<void>();
			writes.push(write);
			await write.promise;
			durable = true;
		},
	});
	const uninstall = installDraftLifecycle(userId);
	function link(name: string) {
		const anchor = document.createElement("a");
		anchor.href = `/w/workspace/p/${name}`;
		document.body.append(anchor);
		anchor.addEventListener("click", (event) => {
			event.preventDefault();
			visits.push(name);
		});
		return anchor;
	}
	return {
		writes,
		visits,
		link,
		uninstall,
		setDurable(value: boolean) {
			durable = value;
		},
		command: (name: string) => navigateWithDrafts(() => visits.push(name)),
		async cleanup() {
			unregister();
			uninstall();
			for (const write of writes) write.resolve();
			await settle();
			await uninstallTestDom();
		},
	};
}

let f: ReturnType<typeof navigationFixture>;
beforeEach(() => {
	f = navigationFixture();
});
afterEach(() => {
	cleanup();
	return f.cleanup();
});

function renderRouter() {
	const router = {
		bfcacheId: "navigation-test",
		push: (url: string) => f.visits.push(url),
		refresh: () => f.visits.push("refresh"),
		replace() {},
		prefetch() {},
		back() {},
		forward() {},
	};
	return renderHook(useDraftSafeRouter, {
		wrapper: ({ children }) =>
			createElement(AppRouterContext.Provider, { value: router }, children),
	}).result.current;
}

test("push then refresh dispatches both in order once the local draft saves", async () => {
	const router = renderRouter();
	router.push("/");
	router.refresh();
	expect(f.visits).toEqual([]);
	for (const write of f.writes) write.resolve();
	await settle();
	expect(f.visits).toEqual(["/", "refresh"]);
	expect(f.writes).toHaveLength(1);
});

test("push then refresh runs immediately when drafts are already saved", () => {
	f.setDurable(true);
	const router = renderRouter();
	router.push("/");
	router.refresh();
	expect(f.visits).toEqual(["/", "refresh"]);
	expect(f.writes).toHaveLength(0);
});

test("a failed local save drops the push and its refresh", async () => {
	const router = renderRouter();
	router.push("/");
	router.refresh();
	for (const write of f.writes) write.reject(new Error("quota"));
	await settle();
	expect(f.visits).toEqual([]);
	expect(draftRegistry.hasVolatileChanges()).toBe(true);
	router.push("/retry");
	f.writes.at(-1)?.resolve();
	await settle();
	expect(f.visits).toEqual(["/retry"]);
});

test("a newer destination retires the previous push and its refresh", async () => {
	const router = renderRouter();
	router.push("/first");
	router.refresh();
	router.push("/latest");
	for (const write of f.writes) write.resolve();
	await settle();
	expect(f.visits).toEqual(["/latest"]);
});

test("standalone refreshes share a pending save and run once", async () => {
	const router = renderRouter();
	router.refresh();
	router.refresh();
	expect(f.visits).toEqual([]);
	expect(f.writes).toHaveLength(1);
	f.writes[0].resolve();
	await settle();
	expect(f.visits).toEqual(["refresh"]);
});

test("a pending link cannot overtake a newer router destination when their saves finish in reverse", async () => {
	f.link("A").click();
	const latest = f.command("B");
	expect(f.visits).toEqual([]);
	f.writes[1].resolve();
	expect(await latest).toBe(true);
	f.writes[0].resolve();
	await settle();
	expect(f.visits).toEqual(["B"]);
});

test("a newer link supersedes a pending command and replays exactly once", async () => {
	const first = f.command("A");
	f.link("B").click();
	expect(await first).toBe(false);
	f.writes[0].resolve();
	await settle();
	expect(f.visits).toEqual([]);
	f.writes[1].resolve();
	await settle();
	expect(f.visits).toEqual(["B"]);
	expect(f.writes).toHaveLength(2);
});

test("a failed latest save leaves the page in place, even after an older save succeeds", async () => {
	const first = f.command("A");
	const latest = f.command("B");
	f.writes[1].reject(new Error("quota"));
	expect(await latest).toBe(false);
	expect(await first).toBe(false);
	expect(draftRegistry.hasVolatileChanges()).toBe(true);
	f.writes[0].resolve();
	await settle();
	expect(f.visits).toEqual([]);
});

test("command navigation waits for the local commit and can retry after storage failure", async () => {
	const failed = f.command("A");
	expect(f.visits).toEqual([]);
	f.writes[0].reject(new Error("quota"));
	expect(await failed).toBe(false);
	const retry = f.command("A");
	expect(f.visits).toEqual([]);
	f.writes[1].resolve();
	expect(await retry).toBe(true);
	expect(f.visits).toEqual(["A"]);
});

test("a clean link uses the original click and retires an older command", async () => {
	const first = f.command("A");
	f.setDurable(true);
	f.link("B").click();
	expect(f.visits).toEqual(["B"]);
	expect(f.writes).toHaveLength(1);
	expect(await first).toBe(false);
	f.writes[0].resolve();
	await settle();
	expect(f.visits).toEqual(["B"]);
});

test("a clean router command supersedes a saving link and can invoke a guarded router synchronously", async () => {
	f.link("A").click();
	f.setDurable(true);
	const latest = navigateWithDrafts(() => {
		void f.command("B");
	});
	expect(f.visits).toEqual(["B"]);
	expect(await latest).toBe(true);
	f.writes[0].resolve();
	await settle();
	expect(f.visits).toEqual(["B"]);
});

test("a router exception rejects its caller and leaves the guard usable", async () => {
	const failure = new Error("Router unavailable");
	const request = navigateWithDrafts(() => {
		throw failure;
	});
	f.writes[0].resolve();
	await expect(request).rejects.toThrow("Router unavailable");
	expect(await f.command("B")).toBe(true);
	expect(f.visits).toEqual(["B"]);
});

test("a new-tab click leaves the pending same-tab navigation alone", async () => {
	const first = f.command("A");
	const other = f.link("other tab");
	other.target = "_blank";
	other.click();
	f.writes[0].resolve();
	expect(await first).toBe(true);
	expect(f.visits).toEqual(["other tab", "A"]);
});

test.each(["removed", "repurposed"])(
	"a %s link is not replayed after its draft saves",
	async (change) => {
		const original = f.link("A");
		original.click();
		if (change === "removed") original.remove();
		else original.href = "/w/workspace/p/B";
		f.writes[0].resolve();
		await settle();
		expect(f.visits).toEqual([]);
	},
);

test.each(["unmount", "pagehide"])(
	"%s retires pending navigation and still flushes drafts",
	async (event) => {
		const first = f.command("A");
		renderRouter().refresh();
		if (event === "unmount") f.uninstall();
		else window.dispatchEvent(new Event("pagehide"));
		expect(await first).toBe(false);
		expect(f.writes).toHaveLength(2);
		for (const write of f.writes) write.resolve();
		await settle();
		expect(f.visits).toEqual([]);
	},
);
