"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { protectedRefetchInterval } from "@/client/session-recovery";
import { useCurrentUser } from "@/components/app-session-provider";
import { workspacePollingStore } from "./workspace-polling";

const disconnected = () => false;
const liveRefetchInterval = () => protectedRefetchInterval() && 5 * 60_000;

export function useInboxPolling() {
	const store = workspacePollingStore(useQueryClient());
	const userId = useCurrentUser()?.id;
	const ready = useSyncExternalStore(
		store.subscribe,
		() => store.inboxReady(userId),
		disconnected,
	);
	return ready ? liveRefetchInterval : protectedRefetchInterval;
}

// Navigation combines workspace changes with the user's personal favorites.
export function useWorkspacePolling(workspaceId?: string, favorites = false) {
	const store = workspacePollingStore(useQueryClient());
	const userId = useCurrentUser()?.id;
	const ready = useSyncExternalStore(
		store.subscribe,
		() => store.ready(userId, workspaceId, favorites),
		disconnected,
	);
	return ready ? liveRefetchInterval : protectedRefetchInterval;
}
