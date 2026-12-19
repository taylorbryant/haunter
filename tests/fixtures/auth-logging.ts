import assert from "node:assert/strict";
import { serializeSignedCookie } from "better-call";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";
import { GET as getSession } from "@/app/api/auth/[...all]/route";
import { databaseClient } from "@/infra/db/client";
import { getAuth } from "@/lib/better-auth";

await migrate(drizzle(databaseClient), { migrationsFolder: "drizzle" });
const context = await (await getAuth()).$context;
const token = "do-not-log-session-token";
const cookie = await serializeSignedCookie(
	context.authCookies.sessionToken.name,
	token,
	context.secret,
);
const request = (path: string) =>
	new Request(`http://localhost:3000/api/${path}`, {
		headers: { cookie, "x-forwarded-for": "127.0.0.1" },
	});

// Exercise Better Auth's actual cookie verification and error logger. Only
// replace the failing storage call, in this isolated in-memory process.
const lookups: string[] = [];
context.internalAdapter.findSession = async (value) => {
	lookups.push(value);
	const reset = Object.assign(new Error("do-not-log-host"), {
		code: "ECONNRESET",
	});
	throw new DrizzleQueryError(
		"select * from do-not-log-table where token = ?",
		[value],
		new TypeError("do-not-log-endpoint", { cause: reset }),
	);
};

// A direct auth request can arrive before any Beignet server exists.
const direct = await getSession(request("auth/get-session"));
assert.equal(direct.status, 500);
assert.doesNotMatch(await direct.text(), /do-not-log/);
const api = await import("@/app/api/[[...path]]/route");
const { getServer } = await import("@/server");
const server = await getServer();
try {
	const notifications = await api.GET(request("notifications"));
	assert.equal(notifications.status, 500);
	assert.doesNotMatch(await notifications.text(), /do-not-log/);
	assert.deepEqual(lookups, [token, token]);
} finally {
	await server.stop();
}
