"use client";

import { useWorkspacePolling } from "@/features/collab/client/use-workspace-polling";
import {
	getCanvasNavigationQueryOptions,
	listCanvasesQueryOptions,
} from "./queries";

export function useCanvasListOptions(workspaceId: string) {
	return {
		...listCanvasesQueryOptions(workspaceId),
		refetchInterval: useWorkspacePolling(workspaceId),
	};
}

export function useCanvasNavigationOptions(workspaceId: string) {
	return {
		...getCanvasNavigationQueryOptions(workspaceId),
		refetchInterval: useWorkspacePolling(workspaceId, true),
	};
}
