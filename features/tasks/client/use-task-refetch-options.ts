"use client";

import { useMutationState, useQueryClient } from "@tanstack/react-query";
import { useWorkspacePolling } from "@/features/collab/client/use-workspace-polling";
import { TASK_WRITE_KEY, taskAwareRefetchOptions } from "./write-state";

export function useTaskRefetchOptions(workspaceId?: string) {
	return useTaskAwareRefetchOptions(useWorkspacePolling(workspaceId));
}

export function useTaskAwareRefetchOptions(pollInterval: () => number | false) {
	const queryClient = useQueryClient();
	// QueryObserver recalculates its polling timer on render, not on mutation
	// events. Subscribe so a write also pauses timers on otherwise unchanged pages.
	useMutationState({
		filters: { mutationKey: TASK_WRITE_KEY, status: "pending" },
		select: (mutation) => mutation.mutationId,
	});
	return taskAwareRefetchOptions(queryClient, pollInterval);
}
