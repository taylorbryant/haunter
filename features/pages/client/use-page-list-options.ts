"use client";

import { useWorkspacePolling } from "@/features/collab/client/use-workspace-polling";
import {
	getPageNavigationQueryOptions,
	listPagesQueryOptions,
} from "./queries";

export function usePageListOptions(workspaceId: string) {
	return {
		...listPagesQueryOptions(workspaceId),
		refetchInterval: useWorkspacePolling(workspaceId),
	};
}

export function usePageNavigationOptions(workspaceId: string) {
	return {
		...getPageNavigationQueryOptions(workspaceId),
		refetchInterval: useWorkspacePolling(workspaceId, true),
	};
}
