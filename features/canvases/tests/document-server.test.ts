import { expect, test } from "bun:test";
import { TLSyncClient } from "@tldraw/sync-core";
import {
	atom,
	computed,
	createTLStore,
	defaultShapeUtils,
	defaultBindingUtils,
	type TLRecord,
	type TLPage,
} from "tldraw";
import { AuthenticatedCanvasSocket } from "../client/authenticated-socket";
import { documentFixture } from "@/features/documents/tests/helpers";
import { checkDocumentAccess } from "@/infra/documents/access";
import {
	CANVAS_PERSIST_INTERVAL_MS,
	createCanvasSyncServer,
} from "@/infra/canvases/sync-server";
import { createDocumentServer } from "@/infra/documents/hocuspocus";
import {
	listenDocumentServer,
	stopDocumentServer,
} from "@/infra/documents/bun-transport";
import { createDocumentSessionTokens } from "@/infra/documents/session-token";
import * as schema from "@/infra/db/schema";
import { projectCanvasRoom, canvasFingerprint } from "../lib/document";
import {
	CanvasEditOutputSchema,
	CanvasReadOutputSchema,
	RestoreCanvasVersionOutputSchema,
} from "../editing";
async function until(condition: () => boolean | Promise<boolean>) {
	const deadline = Date.now() + 8000;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error("Canvas sync timed out");
		await new Promise((r) => setTimeout(r, 20));
	}
}
async function harness(role = "owner") {
	const f = await documentFixture(role);
	const canvas = await f.database.repositories.canvases.create(f.scope, {
		userId: f.userId,
		pageId: null,
		title: "Test canvas",
	});
	const tokens = createDocumentSessionTokens(
		"canvas-test-secret-at-least-32-characters",
	);
	const grant = { ...f.grant, kind: "canvas" as const, pageId: canvas.id };
	const options = {
		verify: tokens.verify,
		authorize: async (g: Parameters<typeof checkDocumentAccess>[0]) => ({
			ctx: f.ctx,
			role: await checkDocumentAccess(g, f.database.db),
		}),
	};
	const pages = createDocumentServer({
		...options,
		origin: "http://localhost:3000",
	});
	let engine = createCanvasSyncServer(options);
	let transport = listenDocumentServer(pages, {
		canvases: engine,
		port: 0,
		hostname: "127.0.0.1",
		origin: "http://localhost:3000",
	});
	const cleanup: (() => void)[] = [];
	function client() {
		let online = true,
			loaded = false,
			readonly = false;
		const receipts: string[] = [];
		const socket = new AuthenticatedCanvasSocket(async () => {
			if (!online) throw new Error("offline");
			return `ws://127.0.0.1:${transport.port}/canvas/${canvas.id}?token=${tokens.issue(grant).token}`;
		});
		const store = createTLStore({
			shapeUtils: defaultShapeUtils,
			bindingUtils: defaultBindingUtils,
		});
		const sync = new TLSyncClient({
			store,
			socket,
			presence: atom<TLRecord | null>("presence", null),
			onLoad: () => {
				loaded = true;
			},
			onAfterConnect: (_client, details) => {
				readonly = details.isReadonly;
			},
			onSyncError: (reason) => {
				throw new Error(reason);
			},
			onCustomMessageReceived: (msg) => {
				if (msg && typeof msg === "object" && "fingerprint" in msg)
					receipts.push(String(msg.fingerprint));
			},
		});
		const result = {
			store,
			socket,
			sync,
			receipts,
			get loaded() {
				return loaded;
			},
			get readonly() {
				return readonly;
			},
			offline() {
				online = false;
				socket.restart();
			},
			online() {
				online = true;
				socket.restart();
			},
		};
		cleanup.push(() => {
			sync.close();
			socket.close();
		});
		return result;
	}
	return {
		...f,
		canvas,
		tokens,
		grant,
		engine,
		transport,
		client,
		async restart() {
			await engine.stop();
			await transport.stop(true);
			engine = createCanvasSyncServer(options);
			transport = listenDocumentServer(pages, {
				canvases: engine,
				port: 0,
				hostname: "127.0.0.1",
				origin: "http://localhost:3000",
			});
		},
		async stop() {
			for (const close of cleanup) close();
			await engine.stop();
			await stopDocumentServer(pages);
			await transport.stop(true);
			await f.database.close();
		},
	};
}
const pageId = "page:page" as TLPage["id"];
function rename(
	c: ReturnType<Awaited<ReturnType<typeof harness>>["client"]>,
	name: string,
) {
	c.store.put([{ ...c.store.get(pageId)!, name }]);
}

test("agent edits reach live clients, preserve offline additions, and survive a worker restart", async () => {
	const h = await harness();
	try {
		const a = h.client(),
			b = h.client();
		await until(() => a.loaded && b.loaded);
		const read = () =>
			h.engine
				.execute(h.ctx, { action: "read", canvasId: h.canvas.id })
				.then((v) => CanvasReadOutputSchema.parse(v));
		const first = CanvasEditOutputSchema.parse(
			await h.engine.execute(h.ctx, {
				action: "edit",
				canvasId: h.canvas.id,
				expectedRevision: (await read()).revision,
				operations: [
					{
						op: "create",
						ref: "api",
						type: "rectangle",
						x: 0,
						y: 0,
						text: "API",
					},
					{ op: "create", ref: "db", type: "rectangle", x: 400, y: 0 },
					{ op: "connect", ref: "arrow", fromId: "api", toId: "db" },
				],
			}),
		);
		const shapeId = first.createdShapes.api as TLRecord["id"];
		await until(() => !!a.store.get(shapeId) && !!b.store.get(shapeId));
		a.offline();
		const offlineId = "shape:offline" as TLRecord["id"];
		const original = a.store.get(shapeId)!;
		a.store.put([{ ...original, id: offlineId, x: 800 } as TLRecord]);
		await h.engine.execute(h.ctx, {
			action: "edit",
			canvasId: h.canvas.id,
			expectedRevision: (await read()).revision,
			operations: [{ op: "update", shapeId, text: "Gateway", x: 50 }],
		});
		a.online();
		await until(
			() =>
				!!b.store.get(offlineId) &&
				JSON.stringify(a.store.get(shapeId)).includes("Gateway"),
		);
		await h.engine.flush();
		expect(a.store.getStoreSnapshot()).toEqual(b.store.getStoreSnapshot());
		a.socket.close();
		b.socket.close();
		await h.restart();
		const reloaded = h.client();
		await until(() => reloaded.loaded);
		expect(reloaded.store.get(offlineId)).toBeDefined();
		expect(JSON.stringify(reloaded.store.get(shapeId))).toContain("Gateway");
	} finally {
		await h.stop();
	}
}, 20000);

test("browser updates arriving during an agent SQL commit apply after that batch without being lost", async () => {
	const h = await harness();
	const original = h.ctx.ports.uow.transaction;
	let release: () => void = () => {};
	try {
		const a = h.client();
		await until(() => a.loaded);
		const before = CanvasReadOutputSchema.parse(
			await h.engine.execute(h.ctx, { action: "read", canvasId: h.canvas.id }),
		);
		let entered = false;
		const blocked = new Promise<void>((resolve) => {
			release = resolve;
		});
		h.ctx.ports.uow.transaction = async (work) => {
			entered = true;
			await blocked;
			return original(work);
		};
		const edit = h.engine.execute(h.ctx, {
			action: "edit",
			canvasId: h.canvas.id,
			expectedRevision: before.revision,
			operations: [
				{ op: "create", ref: "node", type: "rectangle", x: 0, y: 0 },
			],
		});
		await until(() => entered);
		rename(a, "During agent commit");
		release();
		const result = CanvasEditOutputSchema.parse(await edit);
		await until(
			() => !!a.store.get(result.createdShapes.node as TLRecord["id"]),
		);
		await until(async () =>
			JSON.stringify(
				(await h.database.repositories.canvases.findById(h.scope, h.canvas.id))
					?.snapshot,
			).includes("During agent commit"),
		);
		expect(a.store.get(pageId)?.name).toBe("During agent commit");
	} finally {
		release();
		h.ctx.ports.uow.transaction = original;
		await h.stop();
	}
}, 15000);

test("first-party clients sync, retain offline edits, and acknowledge durable database projections", async () => {
	const h = await harness();
	try {
		const a = h.client(),
			b = h.client();
		await until(() => a.loaded && b.loaded);
		const status = computed(
			"test connection status",
			() => a.socket.connectionStatus,
		);
		expect(status.get()).toBe("online");
		a.offline();
		expect(status.get()).toBe("offline");
		rename(a, "Offline drawing");
		b.store.put([
			{
				...b.store.get("document:document" as TLRecord["id"])!,
				name: "Online document",
			} as TLRecord,
		]);
		a.online();
		await until(() => b.store.get(pageId)?.name === "Offline drawing");
		await until(async () =>
			a.receipts.includes(await canvasFingerprint(a.store.getStoreSnapshot())),
		);
		expect(a.store.getStoreSnapshot()).toEqual(b.store.getStoreSnapshot());
		const stored = await h.database.repositories.canvases.findSyncRoom(
			h.scope,
			h.canvas.id,
		);
		expect(projectCanvasRoom(JSON.parse(stored!.roomJson))).toEqual(
			a.store.getStoreSnapshot(),
		);
		expect(
			(await h.database.repositories.canvases.findById(h.scope, h.canvas.id))!
				.snapshot,
		).toEqual({ ...a.store.getStoreSnapshot() });
		a.socket.close();
		b.socket.close();
		await h.restart();
		const reloaded = h.client();
		await until(() => reloaded.loaded);
		expect(reloaded.store.get(pageId)?.name).toBe("Offline drawing");
	} finally {
		await h.stop();
	}
}, 20000);

test("read-only sessions reject edits and wrong-resource tokens", async () => {
	const h = await harness("viewer");
	try {
		const a = h.client();
		await until(() => a.loaded);
		expect(a.readonly).toBe(true);
		rename(a, "Forbidden edit");
		a.socket.sendMessage({ type: "ping" });
		await until(() => a.receipts.length > 1);
		expect(
			JSON.stringify(
				(await h.database.repositories.canvases.findById(h.scope, h.canvas.id))!
					.snapshot,
			),
		).not.toContain("Forbidden edit");
		const [payload, encodedSignature] = h.tokens
			.issue(h.grant)
			.token.split(".");
		const signature = Buffer.from(encodedSignature!, "base64url");
		// Changing the last base64url character can affect only unused padding bits.
		signature[0] = signature[0]! ^ 1;
		const tamperedToken = `${payload}.${signature.toString("base64url")}`;
		await expect(
			h.engine.prepare(
				new Request(
					`http://localhost/canvas/${h.canvas.id}?token=${tamperedToken}`,
				),
			),
		).rejects.toThrow();
		await expect(
			h.engine.prepare(
				new Request(
					`http://localhost/canvas/${h.canvas.id}?token=${h.tokens.issue({ ...h.grant, kind: "page" }).token}`,
				),
			),
		).rejects.toThrow();
	} finally {
		await h.stop();
	}
}, 15000);

test("canvas grants are resource-bound and revoke access for trashed parents, expired sessions and removed members", async () => {
	const f = await documentFixture();
	const canvas = await f.database.repositories.canvases.create(f.scope, {
		userId: f.userId,
		pageId: f.page.id,
		title: null,
	});
	const grant = { ...f.grant, kind: "canvas" as const, pageId: canvas.id };
	try {
		expect(await checkDocumentAccess(grant, f.database.db)).toBe("owner");
		await expect(
			checkDocumentAccess({ ...grant, workspaceId: "other" }, f.database.db),
		).rejects.toThrow();
		await expect(
			checkDocumentAccess({ ...grant, kind: "page" }, f.database.db),
		).rejects.toThrow();
		await f.database.repositories.pages.setDeletedByIds(
			f.scope,
			[f.page.id],
			new Date().toISOString(),
		);
		await expect(checkDocumentAccess(grant, f.database.db)).rejects.toThrow();
		await f.database.repositories.pages.setDeletedByIds(
			f.scope,
			[f.page.id],
			null,
		);
		await f.database.db.update(schema.member).set({ role: "viewer" });
		expect(await checkDocumentAccess(grant, f.database.db)).toBe("viewer");
		await f.database.db.update(schema.session).set({ expiresAt: new Date(0) });
		await expect(checkDocumentAccess(grant, f.database.db)).rejects.toThrow();
		await f.database.db
			.update(schema.session)
			.set({ expiresAt: new Date(Date.now() + 60000) });
		await f.database.db.delete(schema.member);
		await expect(checkDocumentAccess(grant, f.database.db)).rejects.toThrow();
	} finally {
		await f.database.close();
	}
});

test("snapshot recovery creates a separate native room", async () => {
	const h = await harness();
	try {
		const { importRecoveryUseCase } =
			await import("@/features/documents/use-cases/import-recovery");
		const before = (await h.database.repositories.canvases.findById(
			h.scope,
			h.canvas.id,
		))!.snapshot;
		const result = await importRecoveryUseCase.run({
			ctx: h.ctx,
			input: {
				workspaceId: h.workspaceId,
				filename: "drawing.json",
				file: JSON.stringify({
					format: "haunter-draft-recovery",
					version: 1,
					pages: [],
					canvases: [{ id: "old", snapshot: before }],
				}),
			},
		});
		expect(result.canvasIds[0]).not.toBe(h.canvas.id);
		const room = await h.database.repositories.canvases.findSyncRoom(
			h.scope,
			result.canvasIds[0]!,
		);
		expect(before).toEqual({
			...projectCanvasRoom(JSON.parse(room!.roomJson)),
		});
	} finally {
		await h.stop();
	}
});

test("database failures never acknowledge edits; reconnect persists the retained native queue", async () => {
	const h = await harness();
	const original = h.ctx.ports.uow.transaction;
	let fail = false;
	h.ctx.ports.uow.transaction = async (work) => {
		if (fail) throw new Error("Test storage failure");
		return original(work);
	};
	try {
		const a = h.client();
		await until(() => a.loaded);
		fail = true;
		rename(a, "Retained after storage failure");
		const expected = await canvasFingerprint(a.store.getStoreSnapshot());
		await until(() => a.socket.connectionStatus === "offline");
		expect(a.receipts).not.toContain(expected);
		expect(
			JSON.stringify(
				(await h.database.repositories.canvases.findById(h.scope, h.canvas.id))!
					.snapshot,
			),
		).not.toContain("Retained after storage failure");
		fail = false;
		a.socket.restart();
		await until(() => a.receipts.includes(expected));
		expect(
			JSON.stringify(
				(await h.database.repositories.canvases.findById(h.scope, h.canvas.id))!
					.snapshot,
			),
		).toContain("Retained after storage failure");
	} finally {
		fail = false;
		await h.stop();
	}
}, 20000);

test("deleting a dirty canvas releases its room without blocking shutdown or recreating it", async () => {
	const h = await harness();
	const original = h.ctx.ports.uow.transaction;
	let fail = true;
	h.ctx.ports.uow.transaction = async (work) => {
		if (fail) throw new Error("Storage unavailable");
		return original(work);
	};
	try {
		const a = h.client();
		await until(() => a.loaded);
		rename(a, "Deleted pending drawing");
		await until(() => a.socket.connectionStatus === "offline");
		await h.database.repositories.canvases.delete(h.scope, h.canvas.id);
		await h.engine.flush();
		expect(
			await h.database.repositories.canvases.findSyncRoom(h.scope, h.canvas.id),
		).toBeNull();
	} finally {
		fail = false;
		await h.stop();
	}
}, 15000);

test("canvas restoration syncs document replacement to two editors without restoring session state", async () => {
	const h = await harness();
	try {
		const a = h.client(),
			b = h.client();
		await until(() => a.loaded && b.loaded);
		const read = async () =>
			CanvasReadOutputSchema.parse(
				await h.engine.execute(h.ctx, {
					action: "read",
					canvasId: h.canvas.id,
				}),
			);
		const initial = CanvasEditOutputSchema.parse(
			await h.engine.execute(h.ctx, {
				action: "edit",
				canvasId: h.canvas.id,
				expectedRevision: (await read()).revision,
				operations: [
					{
						op: "create",
						ref: "api",
						type: "rectangle",
						x: 0,
						y: 0,
						text: "API",
					},
					{ op: "create", ref: "db", type: "rectangle", x: 400, y: 0 },
					{ op: "connect", ref: "arrow", fromId: "api", toId: "db" },
				],
			}),
		);
		const shapeId = initial.createdShapes.api as TLRecord["id"];
		await until(() => !!a.store.get(shapeId) && !!b.store.get(shapeId));
		const camera = a.store.schema.types.camera.create({
			id: "camera:page:page",
			x: 123,
			y: 456,
			z: 2,
		});
		const extraPage = a.store.schema.types.page.create({
			id: "page:second",
			name: "Second page",
			index: "a2",
		});
		a.store.put([
			camera,
			extraPage,
			{ ...a.store.get(shapeId)!, isLocked: true } as TLRecord,
		]);
		rename(a, "Saved drawing");
		await until(async () => {
			const current = await read();
			return (
				current.pages.length === 2 &&
				current.shapes.find((shape) => shape.id === shapeId)?.isLocked ===
					true &&
				current.pages.some((page) => page.name === "Saved drawing")
			);
		});
		await expect(
			h.engine.execute(h.ctx, {
				action: "restore",
				canvasId: h.canvas.id,
				historyVersionId: initial.historyVersionId,
				expectedRevision: initial.revision,
			}),
		).rejects.toMatchObject({ code: "CANVAS_REVISION_CONFLICT" });
		const savedDrawing = a.store.getStoreSnapshot();
		const beforeRoom = await h.ctx.ports.canvases.findSyncRoom(
			h.scope,
			h.canvas.id,
		);
		const cleared = RestoreCanvasVersionOutputSchema.parse(
			await h.engine.execute(h.ctx, {
				action: "restore",
				canvasId: h.canvas.id,
				historyVersionId: initial.historyVersionId,
				expectedRevision: (await read()).revision,
			}),
		);
		await until(
			() =>
				!a.store.get(shapeId) &&
				!b.store.get(shapeId) &&
				!a.store.get(extraPage.id) &&
				!b.store.get(extraPage.id),
		);
		expect(a.store.get(camera.id)).toEqual(camera);
		expect((await read()).bindings).toEqual([]);
		const restored = RestoreCanvasVersionOutputSchema.parse(
			await h.engine.execute(h.ctx, {
				action: "restore",
				canvasId: h.canvas.id,
				historyVersionId: cleared.historyVersionId,
				expectedRevision: cleared.revision,
			}),
		);
		await until(
			async () =>
				(await canvasFingerprint(a.store.getStoreSnapshot())) ===
					(await canvasFingerprint(savedDrawing)) &&
				(await canvasFingerprint(b.store.getStoreSnapshot())) ===
					(await canvasFingerprint(savedDrawing)),
		);
		expect(a.store.get(camera.id)).toEqual(camera);
		const afterRoom = await h.ctx.ports.canvases.findSyncRoom(
			h.scope,
			h.canvas.id,
		);
		expect(afterRoom!.revision).toBeGreaterThan(beforeRoom!.revision);
		expect(JSON.parse(afterRoom!.roomJson).documentClock).toBeGreaterThan(
			JSON.parse(beforeRoom!.roomJson).documentClock,
		);
		expect((await read()).revision).toBe(restored.revision);
		expect(
			await canvasFingerprint(
				projectCanvasRoom(JSON.parse(afterRoom!.roomJson)),
			),
		).toBe(await canvasFingerprint(savedDrawing));
		a.socket.close();
		b.socket.close();
		await h.restart();
		const reconnected = h.client();
		await until(() => reconnected.loaded);
		expect(await canvasFingerprint(reconnected.store.getStoreSnapshot())).toBe(
			await canvasFingerprint(savedDrawing),
		);
	} finally {
		await h.stop();
	}
});

test("a backed-up canvas socket stops reading until its queue drains while peers keep syncing", async () => {
	const h = await harness();
	const gate = Promise.withResolvers<void>();
	const frames = [1, 2, 3].map((id) => JSON.stringify({ type: "ping", id }));
	const received: string[] = [];
	const message = h.engine.message;
	h.engine.message = (connection, data) => {
		if (typeof data === "string" && frames.includes(data)) {
			received.push(data);
			// Simulate a slow check on one connection, before it enters the room.
			if (received.length === 1)
				connection.incoming = connection.incoming.then(() => gate.promise);
		}
		return message(connection, data);
	};
	const socket = new WebSocket(
		`ws://127.0.0.1:${h.transport.port}/canvas/${h.canvas.id}?token=${h.tokens.issue(h.grant).token}`,
	);
	try {
		await until(() => socket.readyState === WebSocket.OPEN);
		socket.send(frames[0]);
		socket.send(frames[1]);
		await until(() => received.length === 2);
		// Send separately so the third frame isn't in Bun's existing read buffer.
		socket.send(frames[2]);
		const peer = h.client();
		await until(() => peer.loaded);
		expect(received).toEqual(frames.slice(0, 2));
		gate.resolve();
		await until(() => received.length === 3);
		expect(received).toEqual(frames);
	} finally {
		gate.resolve();
		socket.close();
		await h.stop();
	}
}, 15000);

test("durable peer updates are delivered while a newer commit is blocked", async () => {
	const h = await harness();
	const transaction = h.ctx.ports.uow.transaction;
	let releaseFirst = () => {};
	let releaseSecond = () => {};
	try {
		const a = h.client(),
			b = h.client();
		await until(() => a.loaded && b.loaded);
		const prepared = await h.engine.prepare(
			new Request(
				`http://localhost/canvas/${h.canvas.id}?token=${h.tokens.issue(h.grant).token}`,
			),
		);
		let writes = 0;
		const first = new Promise<void>((resolve) => {
			releaseFirst = resolve;
		});
		const second = new Promise<void>((resolve) => {
			releaseSecond = resolve;
		});
		h.ctx.ports.uow.transaction = async (work) => {
			writes++;
			if (writes === 1) await first;
			if (writes === 2) await second;
			return transaction(work);
		};
		rename(a, "First durable frame");
		await until(() => writes === 1);
		rename(a, "Later frame");
		await until(() => {
			const record = projectCanvasRoom(prepared.entry.storage.getSnapshot())
				.store[pageId];
			return record?.typeName === "page" && record.name === "Later frame";
		});
		releaseFirst();
		await until(() => writes === 2);
		// The newer frame is not durable yet. It must neither be delivered nor
		// hold up the already-committed first frame in the outgoing queue.
		await until(() => b.store.get(pageId)?.name === "First durable frame");
		const stored = await h.database.repositories.canvases.findSyncRoom(
			h.scope,
			h.canvas.id,
		);
		expect(
			projectCanvasRoom(JSON.parse(stored!.roomJson)).store[pageId],
		).toMatchObject({ name: "First durable frame" });
		releaseSecond();
		await until(() => b.store.get(pageId)?.name === "Later frame");
	} finally {
		releaseFirst();
		releaseSecond();
		await h.stop();
	}
}, 15000);

test("rapid browser edits coalesce into spaced commits that still acknowledge the final state", async () => {
	const h = await harness();
	try {
		const a = h.client();
		await until(() => a.loaded);
		const before = (await h.database.repositories.canvases.findSyncRoom(
			h.scope,
			h.canvas.id,
		))!.revision;
		// Separate puts into distinct pushes, like pointer frames during a drag.
		const edits = 25;
		const startedAt = Date.now();
		for (let i = 0; i < edits; i++) {
			rename(a, `Drag frame ${i}`);
			await new Promise((r) => setTimeout(r, 10));
		}
		const editingMs = Date.now() - startedAt;
		await until(async () =>
			a.receipts.includes(await canvasFingerprint(a.store.getStoreSnapshot())),
		);
		const stored = await h.database.repositories.canvases.findSyncRoom(
			h.scope,
			h.canvas.id,
		);
		expect(projectCanvasRoom(JSON.parse(stored!.roomJson))).toEqual(
			a.store.getStoreSnapshot(),
		);
		expect(a.store.get(pageId)?.name).toBe(`Drag frame ${edits - 1}`);
		// The first commit is immediate, then edits share interval-spaced writes
		// including the final partial batch. Allow for slower test schedulers.
		expect(stored!.revision - before).toBeGreaterThanOrEqual(1);
		expect(stored!.revision - before).toBeLessThanOrEqual(
			1 + Math.ceil(editingMs / CANVAS_PERSIST_INTERVAL_MS),
		);
	} finally {
		await h.stop();
	}
}, 20000);
