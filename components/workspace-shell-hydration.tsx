"use client";

import { type DehydratedState, HydrationBoundary } from "@tanstack/react-query";
import { type ReactNode, use } from "react";

export function WorkspaceShellHydration({
	state,
	children,
}: {
	state?: Promise<DehydratedState>;
	children: ReactNode;
}) {
	if (!state) return children;
	return <HydrationBoundary state={use(state)}>{children}</HydrationBoundary>;
}
