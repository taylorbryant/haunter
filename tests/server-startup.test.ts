import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

async function runFixture(name: "server-startup" | "auth-logging") {
	// Isolate the real server singletons and production environment from other tests.
	const child = Bun.spawn(
		[
			process.execPath,
			"--no-env-file",
			fileURLToPath(new URL(`./fixtures/${name}.ts`, import.meta.url)),
		],
		{
			env: {
				NODE_ENV: "production",
				NEXT_RUNTIME: "nodejs",
				VERCEL_ENV: "production",
				SQLITE_DB_URL: "file::memory:",
				NEXT_PUBLIC_COLLABORATION_URL: "ws://localhost:1234",
				BETTER_AUTH_SECRET: "server-startup-test-secret-for-isolated-process",
				RESEND_API_KEY: "re_test",
				RESEND_FROM: "Haunter <onboarding@resend.dev>",
			},
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const [exitCode, stdout, stderr] = await Promise.all([
		child.exited,
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
	]);
	expect(exitCode, stderr).toBe(0);
	return { stdout, stderr };
}

const entries = (log: string, message: string) =>
	log
		.split("\n")
		.filter((line) => line.startsWith("{"))
		.map((line) => JSON.parse(line))
		.filter((entry) => entry.msg === message);

test("signed session lookup failures log the connection code without SQL or credentials", async () => {
	const { stdout, stderr } = await runFixture("auth-logging");
	const failures = entries(stderr, "Better Auth INTERNAL_SERVER_ERROR");
	const queries = failures.filter(
		({ error }) => error.name === "DatabaseError",
	);
	expect(queries).toHaveLength(2);
	for (const entry of queries) {
		expect(entry.error.cause.cause.code).toBe("ECONNRESET");
	}
	expect(stdout + stderr).not.toMatch(/do-not-log|Failed query:|params:/);
});

test("auth, Devtools and server recover after database migration and log startup once", async () => {
	const { stdout, stderr } = await runFixture("server-startup");
	const starts = entries(stdout, "server.startup");
	expect(starts).toHaveLength(1);
	expect(starts[0].loaderAttempt).toBe(2);
	const requests = entries(stdout, "server.first-request");
	expect(requests).toHaveLength(1);
	expect(requests[0]).toMatchObject({ route: "api", status: 401 });
	expect(stdout).not.toContain("do-not-log");
	const clock = requests[0].timeline;
	const startup = starts[0].timeline;
	expect(clock.timeOriginMs).toBeGreaterThan(0);
	for (const field of [
		"timeOriginMs",
		"nextRegisterAtMs",
		"firstImportAtMs",
		"loaderStartAtMs",
		"serverReadyAtMs",
	]) {
		expect(clock[field]).toBe(startup[field]);
	}
	const steps = [
		clock.nextRegisterAtMs,
		clock.firstImportAtMs,
		startup.serverModuleAtMs,
		clock.routeModuleAtMs,
		clock.handlerAtMs,
		clock.loaderStartAtMs,
		clock.serverReadyAtMs,
		clock.contextStartAtMs,
		clock.authImportAtMs,
		clock.authImportedAtMs,
		clock.authReadyAtMs,
		clock.sessionResolvedAtMs,
		clock.membershipResolvedAtMs,
		clock.handlerEndAtMs,
	];
	expect(steps.every(Number.isFinite)).toBe(true);
	expect(steps).toEqual([...steps].sort((a, b) => a - b));
	expect(starts[0].providerTimings).toContainEqual(
		expect.objectContaining({
			providerName: "app-database",
			action: "start",
			durationMs: expect.any(Number),
		}),
	);
	expect(entries(stderr, "server.startup.failed")).toEqual([
		{
			msg: "server.startup.failed",
			providerName: "app-database",
			action: "start",
			failedAt: "start",
			durationMs: expect.any(Number),
		},
	]);
});
