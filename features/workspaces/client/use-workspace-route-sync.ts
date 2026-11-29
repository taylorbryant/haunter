"use client";

import {
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useReducer,
	useSyncExternalStore,
} from "react";
import { authClient } from "@/client/auth-client";
import { authErrorMessage, reportUserError } from "@/client/error-feedback";
import { getBrowserSessionRecovery } from "@/client/session-recovery";
import { useDraftSafeRouter as useRouter } from "@/client/use-draft-safe-router";
import { useAppSession } from "@/components/app-session-provider";
import { useProtectedRequestsEnabled } from "@/components/session-recovery-provider";

type RouteAttempt = { userId: string; workspaceId: string; retryCount: number };

type Activation = { target: RouteAttempt } & (
	| { phase: "writing" | "awaitingSession" }
	| { phase: "failed"; message: string }
);

// setActive writes the session and its cookie. Order route writes across layout
// remounts, and keep cached session values gated until the latest write agrees.
let writes = Promise.resolve();
let activation: Activation | null = null;
const listeners = new Set<() => void>();
function publish(next: Activation | null) {
	activation = next;
	for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => listeners.delete(listener);
}
const getActivation = () => activation;
const serverActivation = () => null;

export function useWorkspaceRouteSync(
	workspaceId: string | null,
	options: { syncActive?: boolean } = {},
) {
	const router = useRouter();
	const requestsEnabled = useProtectedRequestsEnabled();
	const session = useAppSession();
	const userId = session?.user?.id;
	const activeId = session?.activeWorkspaceId ?? null;
	const snapshot = useSyncExternalStore(
		subscribe,
		getActivation,
		serverActivation,
	);
	const current = snapshot?.target.userId === userId ? snapshot : null;
	const synced =
		workspaceId !== null &&
		workspaceId === activeId &&
		(!current ||
			(current.target.workspaceId === workspaceId &&
				current.phase === "awaitingSession"));
	const [retryCount, retry] = useReducer((count: number) => count + 1, 0);
	const syncActive = options.syncActive === true;
	const target = useMemo(
		() =>
			requestsEnabled && syncActive && workspaceId && userId
				? { workspaceId, userId, retryCount }
				: null,
		[requestsEnabled, syncActive, workspaceId, userId, retryCount],
	);
	const refresh = useEffectEvent(() => router.refresh());

	useLayoutEffect(() => {
		if (!target) return;
		if (synced) {
			if (
				activation?.target.userId === target.userId &&
				activation.target.workspaceId === target.workspaceId &&
				activation.phase === "awaitingSession"
			)
				publish(null);
			return;
		}
		let retired = false;
		const queuedEpoch = getBrowserSessionRecovery()?.epoch;
		const activate = async () => {
			const recovery = getBrowserSessionRecovery();
			const epoch = queuedEpoch ?? recovery?.epoch;
			const isCurrent = () =>
				!retired &&
				(!recovery ||
					(recovery.epoch === epoch && !recovery.getSnapshot().blocked));
			if (!isCurrent()) return;
			publish({ target, phase: "writing" });
			try {
				const result = await authClient.organization.setActive({
					organizationId: target.workspaceId,
				});
				if (result.error) throw result.error;
				if (!isCurrent()) return;
				publish({ target, phase: "awaitingSession" });
				refresh();
			} catch (error) {
				if (!isCurrent()) return;
				const message = authErrorMessage(
					error,
					"The workspace could not be opened.",
				);
				publish({ target, phase: "failed", message });
				reportUserError(message);
			}
		};
		writes = writes.then(activate, activate);
		return () => {
			retired = true;
		};
	}, [target, synced]);

	return {
		synced,
		error:
			current && current.target === target && current.phase === "failed"
				? current.message
				: null,
		retry,
	};
}
