import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode, StrictMode } from "react";
import { installTestDom, uninstallTestDom } from "@/tests/setup-dom";

let activeId = "original";
let blocked = false;
let epoch = 0;
const refresh = mock(() => {});
const setActive = mock(
	async (_input: {
		organizationId: string;
	}): Promise<{ error: null | { message: string } }> => ({ error: null }),
);
const reportError = mock(() => {});
await mock.module("@/client/use-draft-safe-router", () => ({
	useDraftSafeRouter: () => ({ refresh }),
}));
await mock.module("@/components/session-recovery-provider", () => ({
	useProtectedRequestsEnabled: () => !blocked,
}));
await mock.module("@/components/app-session-provider", () => ({
	useAppSession: () => ({ user: { id: "user" }, activeWorkspaceId: activeId }),
}));
await mock.module("@/client/auth-client", () => ({
	authClient: { organization: { setActive } },
}));
await mock.module("@/client/error-feedback", () => ({
	authErrorMessage: (error: { message: string }) => error.message,
	reportUserError: reportError,
}));
await mock.module("@/client/session-recovery", () => ({
	getBrowserSessionRecovery: () => ({
		get epoch() {
			return epoch;
		},
		getSnapshot: () => ({ blocked }),
	}),
}));
let useWorkspaceRouteSync: typeof import("../client/use-workspace-route-sync").useWorkspaceRouteSync;
beforeAll(async () => {
	installTestDom();
	({ useWorkspaceRouteSync } =
		await import("../client/use-workspace-route-sync"));
});
afterEach(() => {
	cleanup();
	setActive.mockClear();
	refresh.mockClear();
	reportError.mockClear();
	activeId = "original";
	blocked = false;
	epoch = 0;
});
afterAll(uninstallTestDom);

const strict = ({ children }: { children: ReactNode }) => (
	<StrictMode>{children}</StrictMode>
);

test("activation runs once and content stays gated until the refreshed session agrees", async () => {
	const response = Promise.withResolvers<{ error: null }>();
	setActive.mockImplementation(() => response.promise);
	const view = renderHook(
		() => useWorkspaceRouteSync("destination", { syncActive: true }),
		{ wrapper: strict },
	);
	await waitFor(() => expect(setActive).toHaveBeenCalledTimes(1));
	expect(view.result.current.synced).toBe(false);
	expect(refresh).not.toHaveBeenCalled();
	await act(async () => response.resolve({ error: null }));
	await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
	expect(view.result.current.synced).toBe(false);
	activeId = "destination";
	view.rerender();
	expect(view.result.current.synced).toBe(true);
	expect(setActive).toHaveBeenCalledTimes(1);
});

test("failed activation stops until an explicit retry", async () => {
	setActive.mockImplementation(async () => ({
		error: { message: "Workspace unavailable" },
	}));
	const view = renderHook(() =>
		useWorkspaceRouteSync("destination", { syncActive: true }),
	);
	await waitFor(() =>
		expect(view.result.current.error).toBe("Workspace unavailable"),
	);
	view.rerender();
	await act(async () => {});
	expect(setActive).toHaveBeenCalledTimes(1);
	expect(refresh).not.toHaveBeenCalled();
	setActive.mockImplementation(async () => ({ error: null }));
	act(() => view.result.current.retry());
	await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
	expect(setActive).toHaveBeenCalledTimes(2);
	expect(view.result.current.error).toBeNull();
});

test("an activation from an obsolete session cannot refresh or unlock the destination", async () => {
	const response = Promise.withResolvers<{ error: null }>();
	setActive.mockImplementation(() => response.promise);
	const view = renderHook(() =>
		useWorkspaceRouteSync("destination", { syncActive: true }),
	);
	await waitFor(() => expect(setActive).toHaveBeenCalledTimes(1));
	epoch++;
	blocked = true;
	await act(async () => response.resolve({ error: null }));
	expect(refresh).not.toHaveBeenCalled();
	expect(view.result.current.synced).toBe(false);
});

test.each(["success", "failure"])(
	"a retired workspace activation cannot publish its late %s",
	async (outcome) => {
		const first = Promise.withResolvers<{
			error: null | { message: string };
		}>();
		const second = Promise.withResolvers<{ error: null }>();
		setActive.mockImplementation(({ organizationId }) =>
			organizationId === "A" ? first.promise : second.promise,
		);
		const mount = (id: string) =>
			renderHook(() => useWorkspaceRouteSync(id, { syncActive: true }));
		const old = mount("A");
		await waitFor(() => expect(setActive).toHaveBeenCalledTimes(1));
		old.unmount();
		const current = mount("B");
		await act(async () => {});
		expect(setActive).toHaveBeenCalledTimes(1);
		await act(async () =>
			first.resolve({
				error: outcome === "success" ? null : { message: "A failed" },
			}),
		);
		await waitFor(() => expect(setActive).toHaveBeenCalledTimes(2));
		expect(refresh).not.toHaveBeenCalled();
		expect(reportError).not.toHaveBeenCalled();
		await act(async () => second.resolve({ error: null }));
		expect(refresh).toHaveBeenCalledTimes(1);
		expect(current.result.current.synced).toBe(false);
		activeId = "B";
		current.rerender();
		expect(current.result.current.synced).toBe(true);
	},
);

test("recovery retires a queued workspace write and the route can activate after recovery", async () => {
	const first = Promise.withResolvers<{ error: null }>();
	setActive.mockImplementation(() => first.promise);
	const view = renderHook(
		({ id }) => useWorkspaceRouteSync(id, { syncActive: true }),
		{ initialProps: { id: "A" } },
	);
	await waitFor(() => expect(setActive).toHaveBeenCalledTimes(1));
	view.rerender({ id: "B" });
	epoch++;
	blocked = true;
	await act(async () => first.resolve({ error: null }));
	expect(setActive.mock.calls.map(([input]) => input.organizationId)).toEqual([
		"A",
	]);
	expect(refresh).not.toHaveBeenCalled();
	expect(view.result.current.synced).toBe(false);
	view.rerender({ id: "B" });
	blocked = false;
	view.rerender({ id: "B" });
	await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
	expect(setActive.mock.calls.map(([input]) => input.organizationId)).toEqual([
		"A",
		"B",
	]);
});

test("returning to the cached workspace waits for the newer server write and skips an obsolete queued route", async () => {
	const first = Promise.withResolvers<{ error: null }>();
	const last = Promise.withResolvers<{ error: null }>();
	setActive.mockImplementation(({ organizationId }) =>
		organizationId === "A" ? first.promise : last.promise,
	);
	const view = renderHook(
		({ id }) => useWorkspaceRouteSync(id, { syncActive: true }),
		{ initialProps: { id: "A" } },
	);
	await waitFor(() => expect(setActive).toHaveBeenCalledTimes(1));
	view.rerender({ id: "B" });
	view.rerender({ id: "original" });
	const header = renderHook(() => useWorkspaceRouteSync("original"));
	expect(view.result.current.synced).toBe(false);
	expect(header.result.current.synced).toBe(false);
	await act(async () => first.resolve({ error: null }));
	expect(setActive.mock.calls.map(([input]) => input.organizationId)).toEqual([
		"A",
		"original",
	]);
	expect(view.result.current.synced).toBe(false);
	await act(async () => last.resolve({ error: null }));
	expect(refresh).toHaveBeenCalledTimes(1);
	expect(view.result.current.synced).toBe(true);
	expect(header.result.current.synced).toBe(true);
});
