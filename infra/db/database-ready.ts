import { createInitializer } from "@beignet/core/providers";
import type { Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";

const readiness = new WeakMap<Client, () => Promise<void>>();

/**
 * Make sure the database is usable before the first query runs.
 *
 * Auth and the server share one attempt per client. After failure the next
 * request retries. Next.js collects page data in parallel workers that
 * can all reach this at once, so on a local file database the busy timeout
 * makes concurrent SQLite access wait instead of failing with SQLITE_BUSY.
 * Remote libsql runs over HTTP with no file locking and rejects that PRAGMA,
 * so it is only applied locally.
 */
export function ensureDatabaseReady(client: Client): Promise<void> {
	let ready = readiness.get(client);
	if (!ready) {
		ready = createInitializer(() => prepare(client));
		readiness.set(client, ready);
	}
	return ready();
}

async function prepare(client: Client): Promise<void> {
	const isLocalFile = client.protocol === "file";
	if (isLocalFile) {
		await client.execute("PRAGMA busy_timeout = 5000");
		// Two processes share the file (the Next app and the collaboration
		// worker). WAL lets readers and the writer proceed concurrently instead
		// of blocking each other on every commit; NORMAL sync skips the per-commit
		// fsync, which is durable against application crashes in WAL mode. Turso
		// already runs WAL server-side and rejects these PRAGMAs over the remote
		// protocol, so they stay local-only like busy_timeout.
		await client.execute("PRAGMA journal_mode = WAL");
		await client.execute("PRAGMA synchronous = NORMAL");
	}
	await client.execute("PRAGMA foreign_keys = ON");

	// Never mutate a production or remote database's schema on boot; an
	// unmigrated one fails loudly with the command to run.
	if (!isLocalFile || process.env.NODE_ENV === "production") {
		const tables = await client.execute(
			"SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'user' LIMIT 1",
		);
		if (tables.rows.length === 0) {
			throw new Error(
				"Database has no tables yet. Run `beignet db migrate` against this database before starting the app.",
			);
		}
		return;
	}

	await migrate(drizzle(client), { migrationsFolder: "drizzle" });
}
