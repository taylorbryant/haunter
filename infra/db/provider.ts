import "@beignet/core/server-only";
import { createProvider } from "@beignet/core/providers";
import {
	createDrizzleSqliteIdempotencyPort,
	createDrizzleSqliteUnitOfWork,
	type DbPort,
} from "@beignet/provider-db-drizzle/sqlite";
import { scheduleInboxChanges } from "@/features/collab/server/inbox-events";
import type { AppPorts } from "@/ports";
import { ensureDatabaseReady } from "./database-ready";
import { createRepositories } from "./repositories";
import type * as schema from "./schema";

type DatabasePorts = Pick<
	AppPorts,
	"broadcast" | "bestEffortWork" | "logger"
> & {
	db: DbPort<typeof schema>;
};

// Both HTTP requests and collaborative document saves write through this
// boundary. A rollback must discard every hint, even for a multi-task edit.
export function createAppUnitOfWork(
	db: DbPort<typeof schema>["drizzle"],
	onInboxChanges: (users: ReadonlySet<string>) => void,
): AppPorts["uow"] {
	return {
		async transaction(work) {
			const changedInboxes = new Set<string>();
			const result = await createDrizzleSqliteUnitOfWork({
				db,
				createTransactionPorts: (tx) => ({
					...createRepositories(tx, changedInboxes),
					idempotency: createDrizzleSqliteIdempotencyPort(tx),
				}),
			}).transaction(work);
			if (changedInboxes.size) onInboxChanges(changedInboxes);
			return result;
		},
	};
}

export const appDatabaseProvider = createProvider<DatabasePorts>()({
	name: "app-database",

	async setup({ ports }) {
		const dbPort = ports.db;
		if (!dbPort) {
			throw new Error(
				"appDatabaseProvider requires a db port. Register createDrizzleSqliteProvider({ schema }) before it.",
			);
		}

		const repositories = createRepositories(dbPort.drizzle);
		const idempotency = createDrizzleSqliteIdempotencyPort(dbPort.drizzle);

		const providedPorts: Pick<
			AppPorts,
			| "workspaceSearch"
			| "canvases"
			| "documents"
			| "changelogState"
			| "idempotency"
			| "members"
			| "mcpOAuthClients"
			| "embeddedEditorSessions"
			| "embeddedAppearance"
			| "notificationInbox"
			| "pageLinks"
			| "pages"
			| "pageVersions"
			| "pageTaskProjection"
			| "shares"
			| "tasks"
			| "taskSourceDocuments"
			| "uow"
		> = {
			...repositories,
			idempotency,
			uow: createAppUnitOfWork(dbPort.drizzle, (users) =>
				scheduleInboxChanges(ports, users),
			),
		};

		return {
			ports: providedPorts,
			async start() {
				await ensureDatabaseReady(dbPort.client);
			},
		};
	},
});
