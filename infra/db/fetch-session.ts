import "@beignet/core/server-only";

/** Keep burst reads on the same socket, but retire idle sockets before the
 * next 30-second poll. libSQL pipelines use POST even for reads, so replaying
 * a failed request here could repeat a committed write. */
export function createDatabaseFetchSession(url: string) {
	if (
		!/^(?:libsql|https?):\/\//i.test(url) ||
		typeof globalThis.Bun?.FetchSession !== "function"
	)
		return;
	return new Bun.FetchSession({ keepAlive: { idleTimeout: 10 } });
}
