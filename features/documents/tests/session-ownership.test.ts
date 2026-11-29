import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	jest,
	spyOn,
	test,
} from "bun:test";
import { setImmediate as settle } from "node:timers/promises";
import Dexie from "dexie";
import { IDBKeyRange, indexedDB } from "fake-indexeddb";
import { acquirePageDocument, PageDocumentSession } from "../client/session";

const minute = 60_000;
const originalDb = { ...Dexie.dependencies };

beforeAll(() => {
	Object.assign(Dexie.dependencies, { indexedDB, IDBKeyRange });
});
afterAll(() => {
	Object.assign(Dexie.dependencies, originalDb);
});
beforeEach(() => {
	jest.useFakeTimers();
	spyOn(PageDocumentSession.prototype, "start").mockResolvedValue(undefined);
});
afterEach(() => {
	jest.restoreAllMocks();
	jest.clearAllTimers();
	jest.useRealTimers();
});

function page() {
	return {
		pageId: crypto.randomUUID(),
		workspaceId: "workspace",
		userId: "user",
		url: "ws://localhost",
	};
}

async function advance(ms: number) {
	jest.advanceTimersByTime(ms);
	await settle();
}

test("reopening and leaving during a flush gives the page a fresh retention window", async () => {
	const options = page();
	const first = acquirePageDocument(options);
	const pending = Promise.withResolvers<void>();
	const flush = spyOn(first.session, "flushLocal").mockReturnValueOnce(
		pending.promise,
	);
	first.release();
	await advance(minute);
	expect(flush).toHaveBeenCalledTimes(1);

	const reopened = acquirePageDocument(options);
	expect(reopened.session).toBe(first.session);
	reopened.release();
	pending.resolve();
	await advance(minute - 1);
	const active = acquirePageDocument(options);
	await advance(1);
	const other = acquirePageDocument(options);
	expect(other.session).toBe(active.session);
	expect(active.session).toBe(first.session);
	active.release();
	other.release();
	await advance(minute);
	expect(first.session.doc.isDestroyed).toBe(true);
});

test("only the last owner starts retention, including when a handle releases twice", async () => {
	const options = page();
	const first = acquirePageDocument(options);
	const { userId, workspaceId, pageId, url } = options;
	const second = acquirePageDocument({ userId, workspaceId, pageId, url });
	expect(second.session).toBe(first.session);
	const flush = spyOn(first.session, "flushLocal");
	first.release();
	first.release();
	await advance(minute);
	expect(flush).not.toHaveBeenCalled();
	second.release();
	await advance(minute - 1);
	expect(flush).not.toHaveBeenCalled();
	await advance(1);
	expect(flush).toHaveBeenCalledTimes(1);
	expect(first.session.doc.isDestroyed).toBe(true);
});

test("a failed local flush retains the document and retries after another minute", async () => {
	const owner = acquirePageDocument(page());
	const flush = spyOn(owner.session, "flushLocal").mockRejectedValueOnce(
		new Error("Storage unavailable"),
	);
	owner.release();
	await advance(minute);
	expect(flush).toHaveBeenCalledTimes(1);
	expect(owner.session.doc.isDestroyed).toBe(false);
	await advance(minute - 1);
	expect(flush).toHaveBeenCalledTimes(1);
	await advance(1);
	expect(flush).toHaveBeenCalledTimes(2);
	expect(owner.session.doc.isDestroyed).toBe(true);
});

test("a successful local flush keeps the session alive while a generation check is pending", async () => {
	const grant = Promise.withResolvers<{ token: string; generation: number }>();
	const session = new PageDocumentSession(page(), () => grant.promise);
	const evict = jest.fn();
	const ownership = session.startOwnership(evict);
	const checking = session.refreshGeneration();
	ownership.send({ type: "RELEASE" });
	await advance(minute);
	expect(evict).not.toHaveBeenCalled();
	expect(session.doc.isDestroyed).toBe(false);
	grant.reject(new Error("Offline"));
	await checking;
	await advance(minute);
	expect(evict).toHaveBeenCalledTimes(1);
	expect(session.doc.isDestroyed).toBe(true);
});

test("an editor opening from a teardown callback acquires the replacement session", async () => {
	const options = page();
	const first = acquirePageDocument(options);
	const reopened =
		Promise.withResolvers<ReturnType<typeof acquirePageDocument>>();
	first.session.doc.once("destroy", () =>
		reopened.resolve(acquirePageDocument(options)),
	);
	first.release();
	await advance(minute);
	const active = await reopened.promise;
	const second = acquirePageDocument(options);
	expect(active.session).not.toBe(first.session);
	expect(second.session).toBe(active.session);
	expect(active.session.doc.isDestroyed).toBe(false);
	active.release();
	second.release();
	await advance(minute);
});
