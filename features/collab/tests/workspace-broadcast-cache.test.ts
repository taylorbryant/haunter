import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	jest,
	mock,
	spyOn,
} from "bun:test";
import {
	environmentManager,
	isServer,
	MutationObserver,
	QueryClient,
	QueryClientProvider,
	QueryObserver,
	useQuery,
} from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import * as session from "@/components/app-session-provider";
import { canvasAgentActivityKey } from "@/features/agents/client/canvas-activity-cache";
import {
	type CachedPageAgentActivity,
	pageAgentActivityKey,
} from "@/features/agents/client/page-activity-cache";
import { canvasActivity } from "@/features/agents/tests/canvas-activity-fixture";
import { activity } from "@/features/agents/tests/page-activity-fixture";
import {
	getCanvasMetadataQueryOptions,
	getCanvasNavigationQueryOptions,
	getCanvasQueryOptions,
	listCanvasesQueryOptions,
} from "@/features/canvases/client/queries";
import { listNotificationsQueryOptions } from "@/features/notifications/client/queries";
import {
	getPageNavigationQueryOptions,
	getPageQueryOptions,
	listPagesQueryOptions,
	listPageVersionsQueryOptions,
} from "@/features/pages/client/queries";
import {
	usePageListOptions,
	usePageNavigationOptions,
} from "@/features/pages/client/use-page-list-options";
import { listTasksQueryOptions } from "@/features/tasks/client/queries";
import {
	useTaskAwareRefetchOptions,
	useTaskRefetchOptions,
} from "@/features/tasks/client/use-task-refetch-options";
import { TASK_WRITE_KEY } from "@/features/tasks/client/write-state";
import { installTestDom, uninstallTestDom } from "@/tests/setup-dom";
import {
	inboxChanges,
	workspaceCanvasActivity,
	workspaceFavorites,
} from "../channels";
import { subscribeToWorkspaceChanges } from "../client/broadcasts";
import type { WorkspaceEventClock } from "../client/event-clock";
import { createWorkspaceRefreshGate } from "../client/refresh-gate";
import { useInboxPolling } from "../client/use-workspace-polling";
import { workspacePollingStore } from "../client/workspace-polling";
import {
	createWorkspaceCanvasEvent,
	createWorkspaceFavoritesEvent,
	createWorkspacePageEvent,
	createWorkspaceTaskEvent,
} from "../workspace-events";
import { controlledBroadcastClient, deferred, until } from "./helpers";

const cleanups: Array<() => void> = [];
afterEach(() => {
	for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function fixture(inbox = false) {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: Infinity } },
	});
	cleanups.push(() => queryClient.clear());
	const writeTask = async (taskId: string, request: () => Promise<void>) => {
		const observer = new MutationObserver(queryClient, {
			mutationKey: [...TASK_WRITE_KEY, "user_1", "workspace_1", taskId],
			meta: {
				taskWrite: {
					userId: "user_1",
					workspaceId: "workspace_1",
					taskId,
					pageId: null,
				},
			},
			mutationFn: request,
		});
		try {
			await observer.mutate();
		} finally {
			observer.reset();
		}
	};
	const broadcast = controlledBroadcastClient();
	const removed: string[] = [];
	let currentPageId = "open_page";
	let clock: WorkspaceEventClock | null = {
		serverTime: Date.parse(activity().occurredAt),
		receivedAt: performance.now(),
	};
	const unsubscribe = subscribeToWorkspaceChanges({
		client: broadcast.client,
		inbox,
		queryClient,
		userId: "user_1",
		workspaceId: "workspace_1",
		getClock: () => clock,
		getCurrentPageId: () => currentPageId,
		onPageRemoved: (pageId) => {
			removed.push(pageId);
		},
		refreshGate: createWorkspaceRefreshGate(queryClient),
	});
	cleanups.push(unsubscribe);
	return {
		...broadcast,
		queryClient,
		writeTask,
		removed,
		unsubscribe,
		setClock(value: WorkspaceEventClock | null) {
			clock = value;
		},
		navigate(pageId: string) {
			currentPageId = pageId;
		},
	};
}

describe("workspace broadcast cache", () => {
	it("uses only ready channels for this user and workspace to slow polling", () => {
		const f = fixture();
		const store = workspacePollingStore(f.queryClient);
		const ready = (favorites = false) =>
			store.ready("user_1", "workspace_1", favorites);

		f.status("connected", workspaceCanvasActivity.name);
		expect(ready()).toBe(false);
		f.status("connected");
		expect(ready()).toBe(true);
		expect(ready(true)).toBe(false);
		f.status("connected", workspaceFavorites.name);
		expect(ready(true)).toBe(true);
		expect(store.ready("other_user", "workspace_1", false)).toBe(false);
		expect(store.ready("user_1", "other_workspace", false)).toBe(false);

		f.status("blocked", workspaceFavorites.name);
		expect(ready()).toBe(true);
		expect(ready(true)).toBe(false);
		f.status("reconnecting");
		expect(ready()).toBe(false);
		f.status("connected");
		f.unsubscribe();
		expect(ready()).toBe(false);
	});

	it.each(["page", "canvas"] as const)(
		"refreshes %s favorites immediately only for the acting user and workspace",
		async (resourceType) => {
			const f = fixture();
			const navigation =
				resourceType === "page"
					? getPageNavigationQueryOptions
					: getCanvasNavigationQueryOptions;
			const otherNavigation =
				resourceType === "page"
					? getCanvasNavigationQueryOptions
					: getPageNavigationQueryOptions;
			const key = navigation("workspace_1").queryKey;
			const untouched = [
				navigation("workspace_2").queryKey,
				otherNavigation("workspace_1").queryKey,
				getPageQueryOptions("open_page").queryKey,
			];
			for (const other of untouched) f.queryClient.setQueryData(other, {});
			let fetches = 0;
			const observer = new QueryObserver(f.queryClient, {
				queryKey: key,
				initialData: { favorites: [] as string[] },
				queryFn: async () => {
					fetches++;
					return { favorites: ["new_favorite"] };
				},
			});
			cleanups.push(observer.subscribe(() => {}));
			const event = createWorkspaceFavoritesEvent({
				workspaceId: "workspace_1",
				userId: "user_1",
				resourceType,
			});
			await f.favoritesEvent({ ...event, userId: "user_2" });
			await f.favoritesEvent({ ...event, workspaceId: "workspace_2" });
			expect(fetches).toBe(0);
			await f.favoritesEvent(event);
			await until(
				() => observer.getCurrentResult().data?.favorites.length === 1,
			);
			expect(fetches).toBe(1);
			for (const other of untouched)
				expect(f.queryClient.getQueryState(other)?.isInvalidated).toBe(false);
		},
	);

	it("coalesces favorite hints and reconnects behind optimistic writes and drops queued hints on teardown", async () => {
		const f = fixture();
		const key = getPageNavigationQueryOptions("workspace_1").queryKey;
		const canvasKey = getCanvasNavigationQueryOptions("workspace_1").queryKey;
		f.queryClient.setQueryData(canvasKey, {});
		let fetches = 0;
		const observer = new QueryObserver(f.queryClient, {
			queryKey: key,
			initialData: { favorites: [] },
			queryFn: async () => {
				fetches++;
				return { favorites: [] };
			},
		});
		cleanups.push(observer.subscribe(() => {}));
		const event = createWorkspaceFavoritesEvent({
			workspaceId: "workspace_1",
			userId: "user_1",
			resourceType: "page",
		});
		for (const close of [false, true]) {
			const pending = deferred();
			const mutation = f.queryClient
				.getMutationCache()
				.build(f.queryClient, { mutationFn: () => pending.promise });
			const write = mutation.execute(undefined);
			await f.favoritesEvent(event);
			await f.favoritesEvent(event);
			await f.sync(workspaceFavorites.name);
			expect(fetches).toBe(close ? 1 : 0);
			if (close) f.unsubscribe();
			pending.resolve();
			await write;
			if (!close) await until(() => fetches === 1);
			expect(fetches).toBe(1);
		}
		expect(f.queryClient.getQueryState(canvasKey)?.isInvalidated).toBe(true);
	});

	it("refreshes open page history after content changes and reconciles missed changes on reconnect", async () => {
		const f = fixture();
		const key = listPageVersionsQueryOptions("open_page").queryKey;
		const otherKey = listPageVersionsQueryOptions("other_page").queryKey;
		f.queryClient.setQueryData(otherKey, {});
		let fetches = 0;
		const observer = new QueryObserver(f.queryClient, {
			queryKey: key,
			initialData: { items: ["original"] },
			queryFn: async () => {
				fetches++;
				return { items: ["original", "recovery"] };
			},
		});
		cleanups.push(observer.subscribe(() => {}));
		await f.event(
			createWorkspacePageEvent({
				workspaceId: "workspace_1",
				pageId: "open_page",
				type: "page.renamed",
			}),
		);
		await f.event(
			createWorkspacePageEvent({
				workspaceId: "workspace_2",
				pageId: "open_page",
				type: "page.contentChanged",
			}),
		);
		expect(fetches).toBe(0);
		await f.event(
			createWorkspacePageEvent({
				workspaceId: "workspace_1",
				pageId: "open_page",
				type: "page.contentChanged",
			}),
		);
		await until(() => observer.getCurrentResult().data?.items.length === 2);
		expect(fetches).toBe(1);
		expect(f.queryClient.getQueryState(otherKey)?.isInvalidated).toBe(false);
		await f.sync();
		await until(() => fetches === 2);
		expect(f.queryClient.getQueryState(otherKey)?.isInvalidated).toBe(true);
	});

	it("routes canvas activity without content invalidation and clears it on disconnect, renewal, and teardown", async () => {
		const f = fixture();
		const event = canvasActivity({ workspaceId: "workspace_1" });
		const key = canvasAgentActivityKey("user_1", "workspace_1");
		const otherKey = canvasAgentActivityKey("user_2", "workspace_1");
		const canvasKey = getCanvasQueryOptions(event.canvasId).queryKey;
		f.queryClient.setQueryData(canvasKey, {});
		f.queryClient.setQueryData(otherKey, [event]);
		await f.canvasEvent({ ...event, workspaceId: "workspace_2" });
		expect(f.queryClient.getQueryData<unknown[]>(key)).toBeUndefined();
		for (const status of ["reconnecting", "blocked", "closed"] as const) {
			await f.canvasEvent(event);
			expect(f.queryClient.getQueryData<unknown[]>(key)).toMatchObject([
				{ phase: "active" },
			]);
			await f.canvasEvent({
				...event,
				phase: "completed",
				changedShapeIds: ["shape:a"],
			});
			expect(f.queryClient.getQueryData<unknown[]>(key)).toMatchObject([
				{ phase: "completed", changedShapeIds: ["shape:a"] },
			]);
			expect(f.queryClient.getQueryState(canvasKey)?.isInvalidated).toBe(false);
			f.status(status, workspaceCanvasActivity.name);
			expect(f.queryClient.getQueryData<unknown[]>(key)).toEqual([]);
		}
		await f.canvasEvent(event);
		await f.sync();
		// Readiness belongs to each channel; workspace reconciliation must not
		// erase activity received on the independently ready canvas channel.
		expect(f.queryClient.getQueryData<unknown[]>(key)).toHaveLength(1);
		await f.sync(workspaceCanvasActivity.name);
		expect(f.queryClient.getQueryData<unknown[]>(key)).toEqual([]);
		await f.canvasEvent(event);
		f.unsubscribe();
		await f.canvasEvent(event);
		expect(f.queryClient.getQueryData<unknown[]>(key)).toEqual([]);
		expect(f.queryClient.getQueryData<unknown[]>(otherKey)).toEqual([event]);
	});

	it("receives presence immediately during a pending write without invalidating content", async () => {
		const f = fixture();
		const keys = [
			listPagesQueryOptions("workspace_1").queryKey,
			listTasksQueryOptions("workspace_1", "open").queryKey,
			listNotificationsQueryOptions().queryKey,
		];
		for (const key of keys) f.queryClient.setQueryData(key, {});
		const pending = deferred();
		const write = f.writeTask("task_1", () => pending.promise);
		const event = activity({ workspaceId: "workspace_1" });
		const presence = pageAgentActivityKey("user_1", "workspace_1");
		try {
			await f.event(event);
			expect(f.queryClient.getQueryData(presence)).toMatchObject([
				{ phase: "active" },
			]);
			await f.event({ ...event, phase: "completed" });
			expect(f.queryClient.getQueryData(presence)).toMatchObject([
				{ phase: "completed" },
			]);
			for (const key of keys)
				expect(f.queryClient.getQueryState(key)?.isInvalidated).toBe(false);
		} finally {
			pending.resolve();
			await write;
		}
		for (const key of keys)
			expect(f.queryClient.getQueryState(key)?.isInvalidated).toBe(false);
	});

	it("clears scoped presence on disconnect, renewal, and teardown", async () => {
		const f = fixture();
		const event = activity({ workspaceId: "workspace_1" });
		const key = pageAgentActivityKey("user_1", "workspace_1");
		const otherKeys = [
			pageAgentActivityKey("user_2", "workspace_1"),
			pageAgentActivityKey("user_1", "workspace_2"),
		];
		for (const other of otherKeys) f.queryClient.setQueryData(other, [event]);
		await f.event(activity({ workspaceId: "workspace_2" }));
		expect(f.queryClient.getQueryData(key)).toBeUndefined();
		for (const status of ["reconnecting", "blocked", "closed"] as const) {
			await f.event(event);
			expect(
				f.queryClient.getQueryData<CachedPageAgentActivity[]>(key),
			).toHaveLength(1);
			f.status(status);
			expect(
				f.queryClient.getQueryData<CachedPageAgentActivity[]>(key),
			).toEqual([]);
		}
		await f.event(event);
		await f.sync();
		expect(f.queryClient.getQueryData<CachedPageAgentActivity[]>(key)).toEqual(
			[],
		);
		await f.event(event);
		f.unsubscribe();
		await f.event(event);
		expect(f.queryClient.getQueryData<CachedPageAgentActivity[]>(key)).toEqual(
			[],
		);
		for (const other of otherKeys)
			expect(
				f.queryClient.getQueryData<ReturnType<typeof activity>[]>(other),
			).toEqual([event]);
	});

	it("ignores uncalibrated presence while continuing ordinary workspace updates", async () => {
		const f = fixture();
		f.setClock(null);
		await f.event(activity({ workspaceId: "workspace_1" }));
		await f.canvasEvent(canvasActivity({ workspaceId: "workspace_1" }));
		expect(
			f.queryClient.getQueryData(
				canvasAgentActivityKey("user_1", "workspace_1"),
			),
		).toBeUndefined();
		expect(
			f.queryClient.getQueryData(pageAgentActivityKey("user_1", "workspace_1")),
		).toBeUndefined();
		const key = listTasksQueryOptions("workspace_1", "open").queryKey;
		f.queryClient.setQueryData(key, { items: [] });
		await f.event(
			createWorkspaceTaskEvent({
				workspaceId: "workspace_1",
				taskId: "task_1",
			}),
		);
		expect(f.queryClient.getQueryState(key)?.isInvalidated).toBe(true);
	});

	it("coalesces hints and renewal behind pending optimistic mutations", async () => {
		const f = fixture();
		const key = listPagesQueryOptions("workspace_1").queryKey;
		let fetches = 0;
		const observer = new QueryObserver(f.queryClient, {
			queryKey: key,
			initialData: { items: [] },
			queryFn: async () => {
				fetches++;
				return { items: [{ id: "open_page" }] };
			},
		});
		cleanups.push(observer.subscribe(() => {}));
		const pending = deferred();
		const mutation = f.queryClient
			.getMutationCache()
			.build(f.queryClient, { mutationFn: () => pending.promise });
		const write = mutation.execute(undefined);
		await f.sync();
		await f.event(
			createWorkspacePageEvent({
				workspaceId: "workspace_1",
				pageId: "open_page",
				type: "page.renamed",
			}),
		);
		await f.event(
			createWorkspacePageEvent({
				workspaceId: "workspace_1",
				pageId: "open_page",
				type: "page.iconChanged",
			}),
		);
		expect(fetches).toBe(0);
		expect(f.queryClient.getQueryState(key)?.isInvalidated).toBe(false);
		expect(f.removed).toEqual([]);
		pending.resolve();
		await write;
		await until(() => fetches === 1);
		expect(f.removed).toEqual([]);
	});

	it("waits for task writes but allows unrelated page refreshes", async () => {
		const f = fixture(true);
		const inbox = listNotificationsQueryOptions().queryKey;
		f.queryClient.setQueryData(inbox, {
			items: [],
			unreadCount: 0,
			nextCursor: null,
		});
		const tasks = listTasksQueryOptions("workspace_1", "open").queryKey;
		const pages = listPagesQueryOptions("workspace_1").queryKey;
		f.queryClient.setQueryData(tasks, { items: [], hasMore: false });
		f.queryClient.setQueryData(pages, { items: [] });
		const pending = deferred();
		const write = f.writeTask("task_1", () => pending.promise);
		await f.sync();
		await f.inboxEvent();
		expect(f.queryClient.getQueryState(inbox)?.isInvalidated).toBe(false);
		expect(f.queryClient.getQueryState(tasks)?.isInvalidated).toBe(false);
		expect(f.queryClient.getQueryState(pages)?.isInvalidated).toBe(true);
		pending.resolve();
		await write;
		await until(
			() => f.queryClient.getQueryState(tasks)?.isInvalidated === true,
		);
		expect(f.queryClient.getQueryState(inbox)?.isInvalidated).toBe(true);
	});

	it("drops queued work on workspace/session cleanup", async () => {
		const f = fixture();
		const key = listTasksQueryOptions("workspace_1", "open").queryKey;
		f.queryClient.setQueryData(key, { items: [], hasMore: false });
		const pending = deferred();
		const write = f.writeTask("task_1", () => pending.promise);
		await f.event(
			createWorkspaceTaskEvent({
				workspaceId: "workspace_1",
				taskId: "task_1",
			}),
		);
		f.unsubscribe();
		pending.resolve();
		await write;
		expect(f.queryClient.getQueryState(key)?.isInvalidated).toBe(false);
	});

	it("invalidates affected details and scoped lists, including inactive queries", async () => {
		const f = fixture();
		const keys = {
			page: getPageQueryOptions("root").queryKey,
			child: getPageQueryOptions("child").queryKey,
			tasks: listTasksQueryOptions("workspace_1", "open").queryKey,
			notifications: listNotificationsQueryOptions().queryKey,
			canvas: getCanvasQueryOptions("canvas_1").queryKey,
			canvasMetadata: getCanvasMetadataQueryOptions("canvas_1").queryKey,
			canvases: listCanvasesQueryOptions("workspace_1").queryKey,
			other: listCanvasesQueryOptions("workspace_2").queryKey,
		};
		for (const key of Object.values(keys)) f.queryClient.setQueryData(key, {});
		await f.event(
			createWorkspacePageEvent({
				workspaceId: "workspace_1",
				pageId: "root",
				affectedPageIds: ["root", "child"],
				type: "page.trashed",
			}),
		);
		await f.event(
			createWorkspaceCanvasEvent({
				workspaceId: "workspace_1",
				canvasId: "canvas_1",
				pageId: null,
			}),
		);
		for (const [name, key] of Object.entries(keys))
			expect(f.queryClient.getQueryState(key)?.isInvalidated).toBe(
				name !== "other",
			);
	});

	it("ignores hints for a different workspace and navigates for a deleted ancestor", async () => {
		const f = fixture();
		await f.event(
			createWorkspacePageEvent({
				workspaceId: "workspace_2",
				pageId: "open_page",
				type: "page.trashed",
			}),
		);
		expect(f.removed).toEqual([]);
		await f.event(
			createWorkspacePageEvent({
				workspaceId: "workspace_1",
				pageId: "ancestor",
				affectedPageIds: ["ancestor", "open_page"],
				type: "page.trashed",
			}),
		);
		expect(f.removed).toEqual(["open_page"]);
	});

	it("does not mistake a fetch begun before reconnect for an authoritative deletion", async () => {
		const f = fixture();
		const key = listPagesQueryOptions("workspace_1").queryKey;
		const oldResponse = deferred<{ items: { id: string }[] }>();
		const freshResponse = deferred<{ items: { id: string }[] }>();
		let fetches = 0;
		const observer = new QueryObserver(f.queryClient, {
			queryKey: key,
			initialData: { items: [] },
			queryFn: () =>
				++fetches === 1 ? oldResponse.promise : freshResponse.promise,
		});
		cleanups.push(observer.subscribe(() => {}));
		const oldFetch = observer.refetch();
		await f.sync();
		await f.sync();
		expect(fetches).toBe(1);
		oldResponse.resolve({ items: [] });
		await oldFetch;
		await until(() => fetches === 2);
		expect(f.removed).toEqual([]);
		freshResponse.resolve({ items: [{ id: "open_page" }] });
		await until(() => f.queryClient.getQueryState(key)?.fetchStatus === "idle");
		expect(f.removed).toEqual([]);
		expect(fetches).toBe(2);
	});

	it("checks a missed deletion only after the post-reconnect fetch succeeds", async () => {
		const f = fixture();
		const key = listPagesQueryOptions("workspace_1").queryKey;
		const response = deferred<{ items: { id: string }[] }>();
		const observer = new QueryObserver(f.queryClient, {
			queryKey: key,
			initialData: { items: [{ id: "open_page" }] },
			queryFn: () => response.promise,
		});
		cleanups.push(observer.subscribe(() => {}));
		await f.sync();
		f.queryClient.setQueryData(key, { items: [] });
		expect(f.removed).toEqual([]);
		response.resolve({ items: [] });
		await until(() => f.removed.length === 1);
		expect(f.removed).toEqual(["open_page"]);
	});

	it("does not navigate after an unsuccessful reconciliation", async () => {
		const f = fixture();
		const key = listPagesQueryOptions("workspace_1").queryKey;
		const observer = new QueryObserver(f.queryClient, {
			queryKey: key,
			initialData: { items: [] },
			queryFn: async () => {
				throw new Error("offline");
			},
		});
		cleanups.push(observer.subscribe(() => {}));
		await f.sync();
		await until(() => f.queryClient.getQueryState(key)?.status === "error");
		expect(f.removed).toEqual([]);
	});

	it("does not apply a reconnect deletion check to a newly opened page", async () => {
		const f = fixture();
		const key = listPagesQueryOptions("workspace_1").queryKey;
		const response = deferred<{ items: { id: string }[] }>();
		const observer = new QueryObserver(f.queryClient, {
			queryKey: key,
			initialData: { items: [{ id: "open_page" }] },
			queryFn: () => response.promise,
		});
		cleanups.push(observer.subscribe(() => {}));
		await f.sync();
		f.navigate("new_page");
		response.resolve({ items: [] });
		await until(() => f.queryClient.getQueryState(key)?.fetchStatus === "idle");
		expect(f.removed).toEqual([]);
	});
});

describe("mounted workspace polling", () => {
	beforeEach(() => {
		installTestDom();
		jest.useFakeTimers();
		// Query was imported before Happy DOM installed window.
		environmentManager.setIsServer(() => false);
		const user = spyOn(session, "useCurrentUser").mockReturnValue({
			id: "user_1",
			name: "Tester",
			email: "tester@example.com",
			image: null,
		});
		cleanups.push(() => user.mockRestore());
	});

	afterEach(async () => {
		cleanup();
		environmentManager.setIsServer(() => isServer);
		jest.useRealTimers();
		await uninstallTestDom();
	});

	function wrapper(client: QueryClient) {
		return ({ children }: { children: ReactNode }) =>
			createElement(QueryClientProvider, { client }, children);
	}

	async function advance(ms: number) {
		await act(async () => {
			jest.advanceTimersByTime(ms);
		});
	}

	it("slows the badge only for its own live inbox, refreshes on hints and catches up once per reconnect", async () => {
		const f = fixture(true);
		const store = workspacePollingStore(f.queryClient);
		const data = { items: [], unreadCount: 0, nextCursor: null };
		const read = mock(() => data);
		renderHook(
			() =>
				useQuery({
					...listNotificationsQueryOptions(1),
					...useTaskAwareRefetchOptions(useInboxPolling()),
					initialData: data,
					queryFn: read,
				}),
			{ wrapper: wrapper(f.queryClient) },
		);
		act(() => f.status("connected"));
		await advance(30_000);
		expect(read).toHaveBeenCalledTimes(1);
		act(() => f.status("connected", inboxChanges.name));
		expect(store.inboxReady("user_2")).toBe(false);
		await advance(299_999);
		expect(read).toHaveBeenCalledTimes(1);
		await advance(1);
		expect(read).toHaveBeenCalledTimes(2);
		await act(async () => {
			await f.inboxEvent();
		});
		expect(read).toHaveBeenCalledTimes(3);
		act(() => f.status("reconnecting", inboxChanges.name));
		await advance(30_000);
		expect(read).toHaveBeenCalledTimes(4);
		await act(async () => {
			f.status("connected", inboxChanges.name);
			await f.sync();
			await f.sync(inboxChanges.name);
		});
		expect(read).toHaveBeenCalledTimes(5);
		act(f.unsubscribe);
		expect(store.inboxReady("user_1")).toBe(false);
		await advance(30_000);
		expect(read).toHaveBeenCalledTimes(6);
	});

	it("reschedules mounted page and navigation queries as their channels change", async () => {
		const f = fixture();
		const provider = { wrapper: wrapper(f.queryClient) };
		const pages = mock(() => ({ items: [] }));
		const navigation = mock(() => ({ favorites: [], recents: [] }));
		renderHook(
			() =>
				useQuery({
					...usePageListOptions("workspace_1"),
					initialData: { items: [] },
					queryFn: pages,
				}),
			provider,
		);
		renderHook(
			() =>
				useQuery({
					...usePageNavigationOptions("workspace_1"),
					initialData: { favorites: [], recents: [] },
					queryFn: navigation,
				}),
			provider,
		);
		const fetches = () => [
			pages.mock.calls.length,
			navigation.mock.calls.length,
		];

		await advance(29_999);
		expect(fetches()).toEqual([0, 0]);
		await advance(1);
		expect(fetches()).toEqual([1, 1]);

		act(() => {
			f.status("connected");
			f.status("connected", workspaceFavorites.name);
		});
		await advance(299_999);
		expect(fetches()).toEqual([1, 1]);
		await advance(1);
		expect(fetches()).toEqual([2, 2]);

		act(() => f.status("blocked", workspaceFavorites.name));
		await advance(30_000);
		expect(fetches()).toEqual([2, 3]);
		act(() => f.status("reconnecting"));
		await advance(30_000);
		expect(fetches()).toEqual([3, 4]);

		act(() => {
			f.status("connected");
			f.status("connected", workspaceFavorites.name);
		});
		await advance(30_000);
		expect(fetches()).toEqual([3, 4]);
		act(f.unsubscribe);
		await advance(30_000);
		expect(fetches()).toEqual([4, 5]);
	});

	it("pauses the mounted task poll through a disconnect while a write is pending", async () => {
		const f = fixture();
		const tasks = mock(() => ({ items: [], hasMore: false }));
		renderHook(
			() =>
				useQuery({
					...listTasksQueryOptions("workspace_1", "open"),
					...useTaskRefetchOptions("workspace_1"),
					initialData: { items: [], hasMore: false },
					queryFn: tasks,
				}),
			{ wrapper: wrapper(f.queryClient) },
		);
		act(() => f.status("connected"));
		await advance(299_999);
		expect(tasks).toHaveBeenCalledTimes(0);
		await advance(1);
		expect(tasks).toHaveBeenCalledTimes(1);

		const response = deferred();
		const write = f.writeTask("task_1", () => response.promise);
		await advance(0); // Deliver the mutation-cache notification.
		await advance(300_000);
		expect(tasks).toHaveBeenCalledTimes(1);
		act(() => f.status("reconnecting"));
		await advance(30_000);
		expect(tasks).toHaveBeenCalledTimes(1);

		response.resolve();
		await write;
		await advance(0);
		await advance(29_999);
		expect(tasks).toHaveBeenCalledTimes(1);
		await advance(1);
		expect(tasks).toHaveBeenCalledTimes(2);
	});
});
