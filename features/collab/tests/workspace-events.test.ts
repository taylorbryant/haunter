import { describe, expect, it } from "bun:test";
import { createRecordingBestEffortWork } from "@beignet/core/testing";
import type { AppContext } from "@/app-context";
import { WorkspaceFavoritesEventSchema } from "../schemas";
import {
	scheduleWorkspaceFavoritesEvent,
	scheduleWorkspaceTaskEvent,
} from "../server/workspace-events";
import {
	createWorkspaceCanvasEvent,
	createWorkspaceFavoritesEvent,
	createWorkspacePageEvent,
	createWorkspaceTaskEvent,
	isWorkspaceCanvasEvent,
	isWorkspaceEvent,
	isWorkspacePageEvent,
	isWorkspaceTaskEvent,
	workspaceEventAffectedPageIds,
	workspaceEventRemovesPage,
} from "../workspace-events";

describe("workspace events", () => {
	it("logs failed broadcasts without exposing transport errors or user data", async () => {
		const { bestEffortWork, flush } = createRecordingBestEffortWork();
		const warnings: unknown[] = [];
		const ctx = {
			ports: {
				bestEffortWork,
				broadcast: {
					async publish() {
						throw Object.assign(new Error("private transport address"), {
							code: "ECONNRESET",
						});
					},
				},
				logger: {
					warn(_message: string, metadata: unknown) {
						warnings.push(metadata);
					},
				},
			},
		} as unknown as AppContext;
		const workspaceId = "workspace_1";
		scheduleWorkspaceTaskEvent(ctx, { workspaceId, taskId: "task_1" });
		scheduleWorkspaceFavoritesEvent(ctx, {
			workspaceId,
			userId: "user_1",
			resourceType: "page",
		});
		await flush();

		const error = { name: "Error", code: "ECONNRESET" };
		expect(warnings).toEqual([
			{ workspaceId, type: "task.changed", error },
			{ workspaceId, error },
		]);
	});

	it("keeps personal favorite hints separate from the legacy workspace schema", () => {
		const event = createWorkspaceFavoritesEvent({
			workspaceId: "workspace_1",
			userId: "user_1",
			resourceType: "page",
		});
		expect(WorkspaceFavoritesEventSchema.safeParse(event).success).toBe(true);
		expect(isWorkspaceEvent(event)).toBe(false);
	});

	it("creates versioned, workspace-scoped page invalidation hints", () => {
		const event = createWorkspacePageEvent({
			type: "page.moved",
			workspaceId: "workspace_1",
			pageId: "page_1",
			occurredAt: "2026-08-02T12:00:00.000Z",
		});

		expect(event).toEqual({
			schemaVersion: 1,
			type: "page.moved",
			workspaceId: "workspace_1",
			pageId: "page_1",
			occurredAt: "2026-08-02T12:00:00.000Z",
		});
		expect(isWorkspacePageEvent(event)).toBe(true);
	});

	it("deduplicates subtree pages and identifies removed routes", () => {
		const event = createWorkspacePageEvent({
			type: "page.trashed",
			workspaceId: "workspace_1",
			pageId: "root",
			affectedPageIds: ["child", "root", "child"],
		});

		expect(workspaceEventAffectedPageIds(event)).toEqual(["root", "child"]);
		expect(workspaceEventRemovesPage(event, "child")).toBe(true);
		expect(workspaceEventRemovesPage(event, "other")).toBe(false);
	});

	it("creates task and canvas invalidation hints", () => {
		const task = createWorkspaceTaskEvent({
			workspaceId: "workspace_1",
			taskId: "task_1",
		});
		const canvas = createWorkspaceCanvasEvent({
			workspaceId: "workspace_1",
			canvasId: "canvas_1",
			pageId: "page_1",
		});

		expect(isWorkspaceTaskEvent(task)).toBe(true);
		expect(isWorkspaceCanvasEvent(canvas)).toBe(true);
		expect(
			isWorkspaceCanvasEvent(
				createWorkspaceCanvasEvent({
					workspaceId: "workspace_1",
					canvasId: "canvas_standalone",
					pageId: null,
				}),
			),
		).toBe(true);
		expect(isWorkspaceEvent(task)).toBe(true);
		expect(isWorkspaceEvent(canvas)).toBe(true);
	});

	it("rejects malformed and future-version payloads", () => {
		expect(isWorkspaceEvent(null)).toBe(false);
		expect(
			isWorkspaceEvent({
				schemaVersion: 2,
				type: "page.moved",
				workspaceId: "workspace_1",
				pageId: "page_1",
				occurredAt: "2026-08-02T12:00:00.000Z",
			}),
		).toBe(false);
		expect(
			isWorkspacePageEvent({
				schemaVersion: 1,
				type: "page.trashed",
				workspaceId: "workspace_1",
				pageId: "page_1",
				affectedPageIds: ["page_1", 42],
				occurredAt: "2026-08-02T12:00:00.000Z",
			}),
		).toBe(false);
	});
});
