import { createWorkspaceSearchRepository } from "@/infra/search/workspace-search-repository";
import { createEmbeddedEditorSessionRepository } from "@/infra/agents/embedded-editor-session-repository";
import { createDrizzleEmbeddedAppearanceRepository } from "@/infra/agents/drizzle-embedded-appearance-repository";
import type { DrizzleSqliteDatabase } from "@beignet/provider-db-drizzle/sqlite";
import { createEmbeddedTaskProjectionPort } from "@/features/tasks/lib/task-integration-ports";
import { createDrizzleAdminUserRepository } from "@/infra/admin/drizzle-admin-user-repository";
import { createDrizzleAgentAdminRepository } from "@/infra/agents/drizzle-agent-admin-repository";
import { createDrizzleMcpConnectionRepository } from "@/infra/agents/drizzle-mcp-connection-repository";
import { createDrizzleMcpOAuthClientRepository } from "@/infra/agents/drizzle-mcp-oauth-client-repository";
import { createDrizzleCanvasNavigationRepository } from "@/infra/canvases/drizzle-canvas-navigation-repository";
import { createDrizzleCanvasRepository } from "@/infra/canvases/drizzle-canvas-repository";
import { createDrizzleChangelogStateRepository } from "@/infra/changelog/drizzle-changelog-state-repository";
import { createDrizzleMemberRepository } from "@/infra/members/drizzle-member-repository";
import { createDrizzleNotificationRepository } from "@/infra/notifications/drizzle-notification-repository";
import { createDrizzlePageLinkRepository } from "@/infra/pages/drizzle-page-link-repository";
import { createDrizzlePageNavigationRepository } from "@/infra/pages/drizzle-page-navigation-repository";
import { createDrizzlePageRepository } from "@/infra/pages/drizzle-page-repository";
import { createDrizzlePageVersionRepository } from "@/infra/pages/drizzle-page-version-repository";
import { createDrizzleShareRepository } from "@/infra/shares/drizzle-share-repository";
import { createDrizzleTaskRepository } from "@/infra/tasks/drizzle-task-repository";
import type { AppTransactionPorts } from "@/ports";
import type * as schema from "./schema";
import { createDrizzleDocumentRepository } from "@/infra/documents/drizzle-document-repository";
import { createCollaborativeTaskSourceDocuments } from "@/infra/documents/task-source-documents";

export function createRepositories(
	db: DrizzleSqliteDatabase<typeof schema>,
	changedInboxes?: Set<string>,
): Omit<AppTransactionPorts, "idempotency"> {
	const members = createDrizzleMemberRepository(db);
	const notificationInbox = createDrizzleNotificationRepository(
		db,
		changedInboxes,
	);
	const pages = createDrizzlePageRepository(db, changedInboxes);
	const tasks = createDrizzleTaskRepository(db);
	const documents = createDrizzleDocumentRepository(db);
	const pageTaskProjection = createEmbeddedTaskProjectionPort({
		members,
		notificationInbox,
		tasks,
	});
	return {
		workspaceSearch: createWorkspaceSearchRepository(db),
		documents,
		adminUsers: createDrizzleAdminUserRepository(db),
		agents: createDrizzleAgentAdminRepository(db),
		mcpConnections: createDrizzleMcpConnectionRepository(db),
		embeddedAppearance: createDrizzleEmbeddedAppearanceRepository(db),
		embeddedEditorSessions: createEmbeddedEditorSessionRepository(db),
		mcpOAuthClients: createDrizzleMcpOAuthClientRepository(db),
		canvasNavigation: createDrizzleCanvasNavigationRepository(db),
		canvases: createDrizzleCanvasRepository(db),
		changelogState: createDrizzleChangelogStateRepository(db),
		members,
		notificationInbox,
		pageLinks: createDrizzlePageLinkRepository(db),
		pageNavigation: createDrizzlePageNavigationRepository(db),
		pages,
		pageVersions: createDrizzlePageVersionRepository(db),
		shares: createDrizzleShareRepository(db),
		pageTaskProjection,
		tasks,
		taskSourceDocuments: createCollaborativeTaskSourceDocuments(documents),
	};
}
