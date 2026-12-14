import type { QueryFilters } from "@tanstack/react-query";
import { rq } from "@/client";
import { isPageAgentActivity } from "@/features/agents/page-activity";
import {
	getCanvas,
	getCanvasMetadata,
	getCanvasNavigation,
	listCanvases,
} from "@/features/canvases/contracts";
import { listNotifications } from "@/features/notifications/contracts";
import {
	getPage,
	getPageMetadata,
	getPageNavigation,
	listBacklinks,
	listPages,
	listPageVersions,
	listTrash,
	searchPages,
} from "@/features/pages/contracts";
import { searchWorkspace } from "@/features/search/contracts";
import { listTasks } from "@/features/tasks/contracts";
import {
	isWorkspaceCanvasEvent,
	isWorkspaceTaskEvent,
	type WorkspaceEvent,
	type WorkspaceFavoritesEvent,
	workspaceEventAffectedPageIds,
} from "../workspace-events";

function taskQueries(workspaceId: string): QueryFilters[] {
	return [
		rq(searchWorkspace).filter({ path: { workspaceId } }),
		rq(listTasks).filter({ path: { workspaceId } }),
	];
}
function pageQueries(workspaceId: string): QueryFilters[] {
	return [
		rq(searchWorkspace).filter({ path: { workspaceId } }),
		rq(listPages).filter({ path: { workspaceId } }),
		rq(getPageNavigation).filter({ path: { workspaceId } }),
		rq(listTrash).filter({ path: { workspaceId } }),
		// Search and incoming links may include pages from other workspaces.
		rq(searchPages).filter(),
		rq(listBacklinks).filter(),
		...taskQueries(workspaceId),
	];
}
function canvasQueries(workspaceId: string): QueryFilters[] {
	return [
		rq(searchWorkspace).filter({ path: { workspaceId } }),
		rq(listCanvases).filter({ path: { workspaceId } }),
		rq(getCanvasNavigation).filter({ path: { workspaceId } }),
	];
}

export function workspaceFavoritesQueries(workspaceId: string): QueryFilters[] {
	return [
		rq(getPageNavigation).filter({ path: { workspaceId } }),
		rq(getCanvasNavigation).filter({ path: { workspaceId } }),
	];
}

export function workspaceFavoritesEventQueries(
	workspaceId: string,
	userId: string,
	event: WorkspaceFavoritesEvent,
): QueryFilters[] {
	if (event.workspaceId !== workspaceId || event.userId !== userId) return [];
	return event.resourceType === "page"
		? [rq(getPageNavigation).filter({ path: { workspaceId } })]
		: [rq(getCanvasNavigation).filter({ path: { workspaceId } })];
}
export function workspaceReconciliationQueries(
	workspaceId: string,
): QueryFilters[] {
	return [
		...pageQueries(workspaceId),
		...canvasQueries(workspaceId),
		rq(getPage).filter(),
		rq(getPageMetadata).filter(),
		rq(getCanvas).filter(),
		rq(getCanvasMetadata).filter(),
		rq(listPageVersions).filter(),
	];
}
export function workspaceEventQueries(
	workspaceId: string,
	event: WorkspaceEvent,
): QueryFilters[] {
	if (event.workspaceId !== workspaceId) return [];
	if (isPageAgentActivity(event)) return [];
	// Page and task edits can change action availability. On reconnect the
	// account channel reconciles the inbox once, independently of this one.
	if (isWorkspaceTaskEvent(event))
		return [...taskQueries(workspaceId), rq(listNotifications).filter()];
	if (isWorkspaceCanvasEvent(event))
		return [
			...canvasQueries(workspaceId),
			rq(getCanvas).filter({ path: { id: event.canvasId } }),
			rq(getCanvasMetadata).filter({ path: { id: event.canvasId } }),
		];
	return [
		...pageQueries(workspaceId),
		rq(listNotifications).filter(),
		...workspaceEventAffectedPageIds(event).flatMap((id) => [
			rq(getPage).filter({ path: { id } }),
			rq(getPageMetadata).filter({ path: { id } }),
			...(event.type === "page.contentChanged"
				? [rq(listPageVersions).filter({ path: { id } })]
				: []),
		]),
	];
}
