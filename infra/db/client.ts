import "@beignet/core/server-only";
import { createClient } from "@libsql/client";
import { env } from "@/lib/env";
import { createDatabaseFetchSession } from "./fetch-session";

const session = createDatabaseFetchSession(env.SQLITE_DB_URL);

export const databaseClient = createClient({
	url: env.SQLITE_DB_URL,
	authToken: env.SQLITE_DB_AUTH_TOKEN,
	fetch: session?.fetch,
});

let closePromise: Promise<void> | undefined;

export function closeDatabaseClient(): Promise<void> {
	closePromise ??= Promise.resolve()
		.then(() => databaseClient.close())
		.finally(() => session?.close());
	return closePromise;
}
