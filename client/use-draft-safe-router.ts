"use client";

import { useRouter } from "next/navigation";
import { useContext, useMemo } from "react";
import {
	navigateWithDrafts,
	refreshWithDrafts,
} from "./draft-navigation-machine";
import { getBrowserSessionRecovery } from "./session-recovery";
import { WorkspaceNavigationContext } from "./workspace-navigation";

export { navigateWithDrafts };

/** Cover command-driven navigation as well as the anchor lifecycle guard. */
export function useDraftSafeRouter() {
	const router = useRouter();
	const embedded = useContext(WorkspaceNavigationContext);
	return useMemo(
		() => ({
			...router,
			prefetch: (...args: Parameters<typeof router.prefetch>) => {
				if (!embedded) router.prefetch(...args);
			},
			push: (...args: Parameters<typeof router.push>) => {
				if (embedded) {
					void embedded.navigate(args[0]);
					return;
				}
				void navigateWithDrafts(() => router.push(...args));
			},
			replace: (...args: Parameters<typeof router.replace>) => {
				if (embedded) {
					void embedded.navigate(args[0]);
					return;
				}
				void navigateWithDrafts(() => router.replace(...args));
			},
			back: () => {
				void navigateWithDrafts(() => router.back());
			},
			forward: () => {
				void navigateWithDrafts(() => router.forward());
			},
			refresh: () => {
				if (getBrowserSessionRecovery()?.getSnapshot().blocked) return;
				void refreshWithDrafts(() => router.refresh());
			},
		}),
		[router, embedded],
	);
}
