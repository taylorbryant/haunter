import { afterEach, expect, spyOn, test } from "bun:test";
import { firstRequestMarker, timeFirstRequest } from "@/server/first-request";

const original = {
	VERCEL_ENV: process.env.VERCEL_ENV,
	NEXT_PHASE: process.env.NEXT_PHASE,
};

afterEach(() => {
	for (const [key, value] of Object.entries(original)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

test("preview and build workers leave handlers unobserved", async () => {
	using log = spyOn(console, "info").mockImplementation(() => {});
	const handler = async () => new Response(null);
	process.env.VERCEL_ENV = "preview";
	await timeFirstRequest("api", handler)();
	process.env.VERCEL_ENV = "production";
	process.env.NEXT_PHASE = "phase-production-build";
	await timeFirstRequest("api", handler)();
	expect(log).not.toHaveBeenCalled();
});

test("overlapping first requests keep separate marks and return open streams immediately", async () => {
	process.env.VERCEL_ENV = "production";
	using log = spyOn(console, "info").mockImplementation(() => {});
	const stream = new Response(new ReadableStream());
	const gate = Promise.withResolvers<void>();
	const broadcast = timeFirstRequest("broadcasts", async () => {
		await gate.promise;
		firstRequestMarker()?.("sessionResolvedAtMs");
		return stream;
	});
	const files = timeFirstRequest("files", async () => {
		firstRequestMarker()?.("authImportedAtMs");
		return new Response(null, { status: 404 });
	});
	const pending = broadcast();
	await files();
	gate.resolve();
	expect(await pending).toBe(stream);
	expect(stream.bodyUsed).toBe(false);
	expect(stream.body?.locked).toBe(false);
	await stream.body?.cancel();

	const events = log.mock.calls.map(([line]) => JSON.parse(line));
	expect(events.map((event) => event.route)).toEqual(["files", "broadcasts"]);
	expect(events[0].timeline.authImportedAtMs).toBeNumber();
	expect(events[0].timeline.sessionResolvedAtMs).toBeUndefined();
	expect(events[1].timeline.sessionResolvedAtMs).toBeNumber();
	expect(events[1].timeline.authImportedAtMs).toBeUndefined();
});

test("the first request keeps its error even if logging fails", async () => {
	process.env.VERCEL_ENV = "production";
	using log = spyOn(console, "info").mockImplementation(() => {
		throw new Error("log failure");
	});
	const error = new Error("private request details");
	const handle = timeFirstRequest("api", async () => {
		throw error;
	});
	await expect(handle()).rejects.toBe(error);
	expect(JSON.parse(log.mock.calls[0][0]).threw).toBe(true);
	expect(log.mock.calls[0][0]).not.toContain(error.message);
});
