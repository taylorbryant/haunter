"use client";

import { authClient } from "@/client/auth-client";

export type WorkspaceSummary = {
	id: string;
	name: string;
	logo: string | null;
};

/**
 * Better Auth owns the organization list and refetches it after workspace
 * changes. A server-rendered list stands in until that first fetch resolves,
 * so the switcher never shows a loading state on a cold load.
 */
export function useWorkspaces(initialWorkspaces?: readonly WorkspaceSummary[]) {
	const query = authClient.useListOrganizations();
	const workspaces: WorkspaceSummary[] =
		query.data?.map((workspace) => ({
			id: workspace.id,
			name: workspace.name,
			logo: workspace.logo ?? null,
		})) ??
		initialWorkspaces?.map((workspace) => ({ ...workspace })) ??
		[];

	return {
		...query,
		workspaces,
	};
}
