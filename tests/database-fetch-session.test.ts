import { expect, test } from "bun:test";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import { createClient } from "@libsql/client";
import { createDatabaseFetchSession } from "@/infra/db/fetch-session";

test("local databases and WebSocket clients keep their default transport", () => {
	expect(createDatabaseFetchSession("file::memory:")).toBeUndefined();
	expect(createDatabaseFetchSession("wss://localhost")).toBeUndefined();
});

test("libSQL reuses burst connections, retires idle ones and never replays a failed POST", async () => {
	const sockets: Socket[] = [];
	const server = createServer(async (request, response) => {
		for await (const _ of request) {
			/* consume the pipeline body */
		}
		sockets.push(request.socket);
		if (sockets.length >= 4) {
			request.socket.destroy();
			return;
		}
		response.setHeader("Content-Type", "application/json");
		response.end(
			JSON.stringify({
				baton: null,
				results: [
					{
						type: "ok",
						response: {
							type: "execute",
							result: {
								cols: [],
								rows: [],
								affected_row_count: 0,
								last_insert_rowid: null,
							},
						},
					},
					{ type: "ok", response: { type: "close" } },
				],
			}),
		);
	});
	server.keepAliveTimeout = 60_000;
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		const address = server.address();
		if (!address || typeof address === "string")
			throw new Error("Missing server address");
		const url = `http://127.0.0.1:${address.port}`;
		const session = createDatabaseFetchSession(url);
		if (!session) throw new Error("Missing database fetch session");
		const client = createClient({ url, fetch: session.fetch });
		try {
			await client.execute("select 1");
			await client.execute("select 1");
			expect(sockets[1]).toBe(sockets[0]);
			// Bun's native timer can round the 10s timeout up by two 4s ticks.
			// The server accepts idle sockets for a full minute.
			await Bun.sleep(20_000);
			await client.execute("select 1");
			expect(sockets[2]).not.toBe(sockets[0]);
			await expect(
				client.execute("insert into items values (1)"),
			).rejects.toThrow();
			expect(sockets).toHaveLength(4);
		} finally {
			client.close();
			session.close();
		}
	} finally {
		server.closeAllConnections();
		server.close();
	}
}, 30_000);
