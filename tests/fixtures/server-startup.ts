import assert from "node:assert/strict";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { GET as getSession } from "@/app/api/auth/[...all]/route";
import { databaseClient } from "@/infra/db/client";
import { ensureDatabaseReady } from "@/infra/db/database-ready";
import { register } from "@/instrumentation";
import { getAuth } from "@/lib/better-auth";

// Vercel's Bun runtime rejected the performance entry lookup after providers
// had started. The loader must still return and memoize the ready server.
Object.defineProperty(performance, "getEntriesByName", {
	value() {
		throw new TypeError(
			"Can only call Performance.getEntriesByName on instances of Performance",
		);
	},
});
register();
const api = await import("@/app/api/[[...path]]/route");
const { runtimeClock } = await import("@/server/startup-origin");
const registration = runtimeClock().nextRegisterAtMs;
register();
assert.equal(runtimeClock().nextRegisterAtMs, registration);
const { GET: devtools } = await import("@/app/api/devtools/[[...path]]/route");
const { getServer } = await import("@/server");

const session = () =>
	getSession(
		new Request("http://localhost:3000/api/auth/get-session", {
			headers: { "x-forwarded-for": "127.0.0.1" },
		}),
	);
const tools = () => devtools(new Request("http://localhost:3000/api/devtools"));

// A production database must wait for explicit migration. Neither importing
// routes nor a failed request should prevent recovery in the same process.
const unmigrated = /beignet db migrate/;
const first = ensureDatabaseReady(databaseClient);
assert.equal(ensureDatabaseReady(databaseClient), first);
await assert.rejects(first, unmigrated);
await assert.rejects(session(), unmigrated);
await assert.rejects(tools(), unmigrated);

await migrate(drizzle(databaseClient), { migrationsFolder: "drizzle" });
const notifications = () =>
	new Request("http://localhost:3000/api/notifications", {
		headers: { "x-vercel-id": "do-not-log", cookie: "secret=do-not-log" },
	});
const concurrent = await Promise.all(
	Array.from({ length: 5 }, () => api.GET(notifications())),
);
const [server, response, hidden] = await Promise.all([
	getServer(),
	session(),
	tools(),
]);
try {
	assert(concurrent.every((res) => res.status === 401));
	const options = await api.OPTIONS(
		new Request(notifications(), { method: "OPTIONS" }),
	);
	assert.equal(options.status, 405);
	assert.equal(response.status, 200);
	assert.equal(await response.json(), null);
	assert.equal(hidden.status, 404);
	assert.equal(await getServer(), server);
	assert.equal(await getAuth(), await getAuth());
	// Unrelated API requests must not construct either editor or load the
	// canvas catalogue, even after providers and authentication initialize.
	for (const path of [
		"@/infra/documents/codec",
		"@/features/canvases/lib/document",
		"@/features/canvases/lib/library",
	]) {
		assert(!require.cache[require.resolve(path)], `Startup loaded ${path}`);
	}
	assert.equal(
		await server.ports.auth.getSession(new Request("http://localhost:3000/")),
		null,
	);
	// A different client must still check its own schema.
	const empty = createClient({ url: "file::memory:" });
	try {
		await assert.rejects(ensureDatabaseReady(empty), unmigrated);
	} finally {
		empty.close();
	}
} finally {
	await server.stop();
}

// Some hosts also reject the native timeOrigin getter. Keep relative timings.
Object.defineProperty(performance, "timeOrigin", {
	get() {
		throw new TypeError("Invalid Performance receiver");
	},
});
assert.equal(runtimeClock().timeOriginMs, undefined);
assert.equal(runtimeClock().nextRegisterAtMs, registration);
