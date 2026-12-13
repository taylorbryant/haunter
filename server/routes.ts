import "@beignet/core/server-only";
import { contractsFromRoutes, defineRoutes } from "@beignet/core/server";
import type { AppContext } from "@/app-context";
import { searchRoutes } from "@/features/search/routes";
import { adminRoutes } from "@/features/admin/routes";
import { agentRoutes, embeddedEditorRoutes } from "@/features/agents/routes";
import { canvasRoutes } from "@/features/canvases/routes";
import { changelogRoutes } from "@/features/changelog/routes";
import { notificationRoutes } from "@/features/notifications/routes";
import { pageRoutes } from "@/features/pages/routes";
import { performanceRoutes } from "@/features/performance/routes";
import { documentRoutes } from "@/features/documents/routes";
import { shareRoutes } from "@/features/shares/routes";
import { taskRoutes } from "@/features/tasks/routes";
import { workspaceRoutes } from "@/features/workspaces/routes";
import { liveContextRoutes } from "../features/live-context/routes";

import { memberRoutes } from "@/features/members/routes";

export const routes = defineRoutes<AppContext>([
	searchRoutes,
	adminRoutes,
	memberRoutes,
	agentRoutes,
	embeddedEditorRoutes,
	workspaceRoutes,
	changelogRoutes,
	pageRoutes,
	performanceRoutes,
	documentRoutes,
	shareRoutes,
	taskRoutes,
	notificationRoutes,
	canvasRoutes,
	liveContextRoutes,
]);
export const contracts = contractsFromRoutes(routes);
