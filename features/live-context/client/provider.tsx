"use client";

import { usePathname } from "next/navigation";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useState,
} from "react";
import { apiClient } from "@/client";
import { getBrowserSessionRecovery } from "@/client/session-recovery";
import { useProtectedRequestsEnabled } from "@/components/session-recovery-provider";
import { publishLiveContext } from "../contracts";
import { isPageContextTarget } from "./page-target";
import { contextRoute, LiveContextTracker } from "./tracker";

const LiveContext = createContext<LiveContextTracker | null>(null);
export const useLiveContext = () => useContext(LiveContext);

export function LiveContextProvider({
	userId,
	activeWorkspaceId,
	children,
}: {
	userId: string;
	activeWorkspaceId: string | null;
	children: ReactNode;
}) {
	const pathname = usePathname();
	const requestsEnabled = useProtectedRequestsEnabled();
	const [tracker] = useState(
		() =>
			new LiveContextTracker(userId, async (body) => {
				const recovery = getBrowserSessionRecovery();
				if (
					!recovery ||
					recovery.userId !== userId ||
					recovery.getSnapshot().blocked
				)
					return false;
				const result = await apiClient
					.endpoint(publishLiveContext)
					.call({ body, signal: AbortSignal.timeout(5_000) });
				return result.accepted;
			}),
	);
	const route = contextRoute(pathname);
	const enabled = requestsEnabled && route?.workspaceId === activeWorkspaceId;

	useEffect(() => {
		tracker.navigate(enabled ? contextRoute(pathname) : null);
		if (!enabled) void tracker.flush();
	}, [tracker, pathname, enabled]);

	useEffect(() => {
		if (!requestsEnabled || !activeWorkspaceId) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let deadline = 0;
		tracker.onChange = (delayMs) => {
			const nextDeadline = Date.now() + delayMs;
			// Continuous typing must not postpone a report indefinitely. A range
			// selection or ownership change can bring an existing deadline forward.
			if (timer && deadline <= nextDeadline) return;
			if (timer) clearTimeout(timer);
			deadline = nextDeadline;
			timer = setTimeout(() => {
				timer = undefined;
				void tracker.flush();
			}, delayMs);
		};
		const presence = () =>
			tracker.presence(
				document.visibilityState === "visible",
				document.hasFocus(),
			);
		const interact = (event: Event) => {
			// Browser blur/visibility changes retain the last meaningful selection.
			// The innermost editor owns context: embedded canvases take precedence
			// over the surrounding page. Titles, dialogs and controls clear both.
			if (!(event.target instanceof Element)) return;
			const canvas = event.target.closest("[data-live-context-canvas]");
			if (!canvas) tracker.clearCanvas();
			if (canvas || !isPageContextTarget(event.target)) tracker.clearPage();
		};
		const hide = () => {
			tracker.withdraw();
			void tracker.flush();
		};
		const show = () => {
			tracker.navigate(null);
			tracker.navigate(enabled ? contextRoute(pathname) : null);
			presence();
			void tracker.flush();
		};
		presence();
		// Defer the first report until parent authentication effects are installed.
		tracker.heartbeat(activeWorkspaceId);
		const interval = setInterval(() => {
			presence();
			tracker.heartbeat(activeWorkspaceId);
			void tracker.flush();
		}, 15_000);
		window.addEventListener("focus", presence);
		window.addEventListener("blur", presence);
		window.addEventListener("pagehide", hide);
		window.addEventListener("pageshow", show);
		document.addEventListener("visibilitychange", presence);
		document.addEventListener("pointerdown", interact, true);
		document.addEventListener("focusin", interact, true);
		return () => {
			tracker.onChange = undefined;
			if (timer) clearTimeout(timer);
			clearInterval(interval);
			window.removeEventListener("focus", presence);
			window.removeEventListener("blur", presence);
			window.removeEventListener("pagehide", hide);
			window.removeEventListener("pageshow", show);
			document.removeEventListener("visibilitychange", presence);
			document.removeEventListener("pointerdown", interact, true);
			document.removeEventListener("focusin", interact, true);
		};
	}, [tracker, enabled, pathname, requestsEnabled, activeWorkspaceId]);

	return (
		<LiveContext.Provider value={enabled ? tracker : null}>
			{children}
		</LiveContext.Provider>
	);
}
