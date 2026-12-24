"use client";
import { notifyManager, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { getCanvasMetadataQueryOptions, isCanvasUnavailable } from "./queries";
import type { CanvasListItem } from "../schemas";

// The route owns metadata fetches. The persistent header may hydrate either
// before or after its child route has populated the query cache.
export function useCachedCanvas(
	canvasId: string | null,
	workspaceId: string | null,
) {
	const client = useQueryClient();
	const key = useMemo(
		() => (canvasId ? getCanvasMetadataQueryOptions(canvasId).queryKey : null),
		[canvasId],
	);
	const subscribe = useCallback(
		(notify: () => void) =>
			canvasId
				? client.getQueryCache().subscribe(notifyManager.batchCalls(notify))
				: () => {},
		[client, canvasId],
	);
	return useSyncExternalStore(
		subscribe,
		() => {
			if (!key || !workspaceId) return undefined;
			const state = client.getQueryState<CanvasListItem>(key);
			return state?.data?.workspaceId === workspaceId &&
				!isCanvasUnavailable(state.error)
				? state.data
				: undefined;
		},
		() => undefined,
	);
}
