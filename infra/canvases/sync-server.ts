import {
	InMemorySyncStorage,
	TLSocketRoom,
	type RoomSnapshot,
	type WebSocketMinimal,
} from "@tldraw/sync-core";
import type { TLRecord, TLStoreSnapshot } from "@tldraw/tlschema";
import { createTenantScope } from "@beignet/core/ports";
import type { AppContext } from "@/app-context";
import type {
	CanvasPreviewRenderer,
	CanvasStructureEditor,
} from "@/features/canvases/ports";
import type { DocumentGrant } from "@/features/documents/ports";
import {
	canvasSchema,
	canvasFingerprint,
	projectCanvasRoom,
	normalizeCanvasSnapshot,
} from "@/features/canvases/lib/document";
import { prepareCanvasImageInsertion, readCanvasImage } from "./image-edits";
import { canEditContent } from "@/lib/org-roles";
import {
	CanvasCommandSchema,
	canvasRevision,
	isCanvasWrite,
	type CanvasCommand,
	type CanvasCommandOutput,
} from "@/features/canvases/editing";
import { authorizeCanvas } from "@/features/canvases/lib/authorize-canvas";
import { requireActiveWorkspaceScope, requireUser } from "@/lib/auth";
import { appError } from "@/features/shared/errors";
import { prepareCanvasEdit, describeCanvas } from "./shape-edits";
import { needsCanvasStructureEditor } from "./structure-selection";
import { prepareCanvasLibraryInsertion } from "./library-insertion";
import { prepareCanvasHistoryRestoration } from "./history-restoration";

type Socket = Pick<WebSocketMinimal, "send" | "close" | "readyState">;
/**
 * Minimum spacing between durable commits of one canvas. A drag produces a
 * document change per pointer frame; without spacing, every frame rewrote the
 * whole room (and re-ran the search projection) back to back. The first change
 * after a quiet period still commits immediately, so acknowledgements wait at
 * most this long plus one write.
 */
export const CANVAS_PERSIST_INTERVAL_MS = 100;
type Entry = {
	room: TLSocketRoom<TLRecord>;
	storage: InMemorySyncStorage<TLRecord>;
	ctx: AppContext;
	grant: DocumentGrant;
	revision: number;
	savedClock: number;
	committedAt: number;
	fingerprint: string;
	flight: Promise<void>;
	lastUsed: number;
	deleted: boolean;
	actions: Promise<unknown>;
	pendingActions: number;
};
export type PreparedCanvasConnection = {
	entry: Entry;
	grant: DocumentGrant;
	role: string;
};
export type CanvasConnection = {
	entry: Entry;
	grant: DocumentGrant;
	role: string;
	checkedAt: number;
	id: string;
	socket: Socket;
	closed: boolean;
	incoming: Promise<void>;
	outgoing: Promise<void>;
};

/** tldraw owns the sync protocol. This host owns authorization and durable SQL commits. */
export function createCanvasSyncServer(options: {
	verify(token: string): DocumentGrant;
	authorize(grant: DocumentGrant): Promise<{ ctx: AppContext; role: string }>;
	workerOwnerId?: string;
	canWrite?: () => boolean;
	previewRenderer?: CanvasPreviewRenderer;
	structureEditor?: CanvasStructureEditor;
	onStorageHealth?: (name: string, healthy: boolean) => void;
	persistIntervalMs?: number;
}) {
	const persistIntervalMs =
		options.persistIntervalMs ?? CANVAS_PERSIST_INTERVAL_MS;
	const rooms = new Map<string, Promise<Entry>>();
	const connections = new Set<CanvasConnection>();
	let stopping = false;
	const name = (grant: DocumentGrant) =>
		`canvas:${grant.workspaceId}:${grant.pageId}`;
	function serialize<T>(entry: Entry, action: () => Promise<T>): Promise<T> {
		entry.pendingActions++;
		const result = entry.actions
			.catch(() => {})
			.then(action)
			.finally(() => {
				entry.pendingActions--;
				entry.lastUsed = Date.now();
			});
		entry.actions = result;
		return result;
	}
	/**
	 * Commit the room when its document changed. Commits are serialized per
	 * room and, unless `immediate`, spaced by `persistIntervalMs`: callers that
	 * queue during the spacing share the next commit, which reads the room
	 * again after the wait so it carries everything received meanwhile.
	 */
	function persist(entry: Entry, immediate = false): Promise<void> {
		// A caller needs the state it observed, not every edit that arrives while
		// it waits. In particular, already-durable socket messages must not wait
		// for another interval just because a newer edit arrived during SQL.
		const targetClock = entry.storage.getSnapshot().documentClock ?? 0;
		if (entry.deleted || targetClock <= entry.savedClock)
			return Promise.resolve();
		const flight = entry.flight
			.catch(() => {})
			.then(async () => {
				if (entry.deleted) return;
				if (targetClock <= entry.savedClock) return;
				if (!immediate) {
					const wait = entry.committedAt + persistIntervalMs - Date.now();
					if (wait > 0) await new Promise((r) => setTimeout(r, wait));
					if (entry.deleted) return;
				}
				const snapshot = entry.storage.getSnapshot();
				const clock = snapshot.documentClock ?? 0;
				if (clock === entry.savedClock) return;
				if (options.canWrite?.() === false)
					throw new Error("Worker lease unavailable");
				const projected = projectCanvasRoom(snapshot);
				const roomJson = JSON.stringify(snapshot);
				if (roomJson.length > 8 * 1024 * 1024)
					throw new Error("Canvas exceeds storage limit");
				const fingerprint = await canvasFingerprint(projected);
				const result = await entry.ctx.ports.uow.transaction(async (tx) => {
					if (options.workerOwnerId)
						await tx.documents.assertWorkerLease(options.workerOwnerId);
					return tx.canvases.commitSyncRoom(
						createTenantScope({ id: entry.grant.workspaceId }),
						{
							id: entry.grant.pageId,
							roomJson,
							snapshotJson: JSON.stringify(projected),
							baseRevision: entry.revision,
						},
					);
				});
				entry.revision = result.revision;
				entry.savedClock = clock;
				entry.committedAt = Date.now();
				entry.fingerprint = fingerprint;
				for (const connection of connections) {
					if (connection.entry === entry && !connection.closed)
						entry.room.sendCustomMessage(connection.id, {
							type: "canvas-saved",
							fingerprint,
							revision: entry.revision,
						});
				}
				options.onStorageHealth?.(name(entry.grant), true);
			})
			.catch(async (error) => {
				// Intentional resource deletion must not leave a permanently dirty
				// room blocking health checks or graceful shutdown.
				let deleted = false;
				try {
					deleted = !(await entry.ctx.ports.canvases.findSyncRoom(
						createTenantScope({ id: entry.grant.workspaceId }),
						entry.grant.pageId,
					));
				} catch {
					// A failed lookup cannot confirm deletion.
				}
				if (deleted) {
					entry.deleted = true;
					for (const connection of [...connections])
						if (connection.entry === entry)
							close(connection, 4404, "Canvas deleted");
					entry.room.close();
					rooms.delete(name(entry.grant));
					options.onStorageHealth?.(name(entry.grant), true);
					return;
				}
				options.onStorageHealth?.(name(entry.grant), false);
				throw error;
			});
		entry.flight = flight;
		return flight;
	}
	async function load(grant: DocumentGrant, ctx: AppContext) {
		const key = name(grant);
		let promise = rooms.get(key);
		if (!promise) {
			promise = (async () => {
				const stored = await ctx.ports.canvases.findSyncRoom(
					createTenantScope({ id: grant.workspaceId }),
					grant.pageId,
				);
				if (!stored)
					throw new Error(
						"Canvas sync room is missing or the canvas was deleted.",
					);
				const snapshot: RoomSnapshot = JSON.parse(stored.roomJson);
				const fingerprint = await canvasFingerprint(
					projectCanvasRoom(snapshot),
				);
				const storage = new InMemorySyncStorage<TLRecord>({ snapshot });
				const room = new TLSocketRoom<TLRecord>({
					storage,
					schema: canvasSchema,
				});
				return {
					room,
					storage,
					ctx,
					grant,
					revision: stored.revision,
					savedClock: snapshot.documentClock ?? 0,
					committedAt: 0,
					fingerprint,
					flight: Promise.resolve(),
					lastUsed: Date.now(),
					deleted: false,
					actions: Promise.resolve(),
					pendingActions: 0,
				};
			})();
			rooms.set(key, promise);
			void promise.catch(() => {
				if (rooms.get(key) === promise) rooms.delete(key);
			});
		}
		return promise;
	}
	function close(
		connection: CanvasConnection,
		code = 4401,
		reason = "Canvas access changed",
	) {
		if (connection.closed) return;
		connection.closed = true;
		connection.socket.close(code, reason);
		connection.entry.room.handleSocketClose(connection.id);
		connection.entry.lastUsed = Date.now();
		connections.delete(connection);
	}
	async function check(connection: CanvasConnection) {
		if (connection.grant.expiresAt <= Date.now()) throw new Error("Expired");
		const next = await options.authorize(connection.grant);
		if (next.role !== connection.role)
			throw new Error("Role changed; reconnect");
		connection.checkedAt = Date.now();
	}
	const timer = setInterval(() => {
		for (const connection of connections) {
			if (Date.now() - connection.checkedAt >= 30_000)
				void check(connection).catch(() => close(connection));
		}
		for (const [key, promise] of rooms)
			void promise
				.then(async (entry) => {
					await persist(entry);
					if (
						!entry.room.getNumActiveSessions() &&
						entry.pendingActions === 0 &&
						Date.now() - entry.lastUsed > 30_000 &&
						rooms.get(key) === promise
					) {
						entry.room.close();
						rooms.delete(key);
						options.onStorageHealth?.(key, true);
					}
				})
				.catch(() => {});
	}, 2000);
	timer.unref();
	return {
		async execute(
			ctx: AppContext,
			raw: CanvasCommand,
			refreshContext?: () => Promise<AppContext>,
		): Promise<CanvasCommandOutput> {
			const command = CanvasCommandSchema.parse(raw);
			if (stopping || options.canWrite?.() === false)
				throw appError("CanvasWorkerUnavailable");
			const canvas = await authorizeCanvas(
				ctx,
				command.canvasId,
				isCanvasWrite(command),
			);
			const user = requireUser(ctx);
			const scope = requireActiveWorkspaceScope(ctx);
			const entry = await load(
				{
					kind: "canvas",
					userId: user.id,
					sessionId: "agent-command",
					workspaceId: canvas.workspaceId,
					pageId: canvas.id,
					generation: 0,
					expiresAt: Date.now() + 30_000,
				},
				ctx,
			);
			const result = await serialize<
				CanvasCommandOutput | { snapshot: TLStoreSnapshot; revision: string }
			>(entry, async () => {
				if (stopping || options.canWrite?.() === false)
					throw appError("CanvasWorkerUnavailable");
				if (refreshContext) ctx = await refreshContext();
				const role = await ctx.ports.members.findRole(
					canvas.workspaceId,
					user.id,
				);
				if (!role || (isCanvasWrite(command) && !canEditContent(role)))
					throw appError("Forbidden");
				await authorizeCanvas(ctx, canvas.id, isCanvasWrite(command));
				await persist(entry, true);
				if (entry.deleted) throw appError("CanvasNotFound");
				if (command.action === "read") {
					const history = await ctx.ports.canvases.listHistory(
						scope,
						canvas.id,
					);
					const version = command.historyVersionId
						? await ctx.ports.canvases.findHistory(
								scope,
								canvas.id,
								command.historyVersionId,
							)
						: null;
					if (command.historyVersionId && !version)
						throw appError("InvalidCanvasEdit", {
							message: "This canvas history version is unavailable.",
						});
					return {
						canvasId: canvas.id,
						pageId: canvas.pageId,
						title: canvas.title,
						revision: canvasRevision(
							canvas.id,
							version?.revision ?? entry.revision,
						),
						...(version ? { historyVersionId: command.historyVersionId } : {}),
						...describeCanvas(
							version
								? normalizeCanvasSnapshot(JSON.parse(version.snapshotJson))
								: projectCanvasRoom(entry.storage.getSnapshot()),
						),
						history: history.map((v) => ({
							...v,
							revision: canvasRevision(canvas.id, v.revision),
						})),
					};
				}
				const currentRevision = canvasRevision(canvas.id, entry.revision);
				if (
					command.expectedRevision !== undefined &&
					command.expectedRevision !== currentRevision
				)
					throw appError("CanvasRevisionConflict", {
						details: { currentRevision },
					});
				const before = projectCanvasRoom(entry.storage.getSnapshot());
				if (command.action === "preview" || command.action === "read-image") {
					// Detach from the live room before releasing its mutation queue.
					return {
						snapshot: structuredClone(before),
						revision: currentRevision,
					};
				}
				const nativeEdit =
					command.action === "edit" &&
					needsCanvasStructureEditor(before, command);
				if (nativeEdit && !options.structureEditor)
					throw appError("CanvasWorkerUnavailable");
				const historyVersion =
					command.action === "restore"
						? await ctx.ports.canvases.findHistory(
								scope,
								canvas.id,
								command.historyVersionId,
							)
						: null;
				if (command.action === "restore" && !historyVersion)
					throw appError("InvalidCanvasEdit", {
						message: "This canvas history version is unavailable.",
					});
				const edit =
					command.action === "restore"
						? prepareCanvasHistoryRestoration(
								before,
								historyVersion!.snapshotJson,
							)
						: command.action === "insert-image"
							? await prepareCanvasImageInsertion(before, command)
							: command.action === "insert-library"
								? prepareCanvasLibraryInsertion(before, command)
								: nativeEdit && command.action === "edit"
									? await options.structureEditor!.prepare({
											snapshot: structuredClone(before),
											command,
										})
									: prepareCanvasEdit(before, command);
				if (
					nativeEdit ||
					command.action === "insert-image" ||
					command.action === "restore"
				) {
					if (stopping || options.canWrite?.() === false)
						throw appError("CanvasWorkerUnavailable");
					if (refreshContext) ctx = await refreshContext();
					const currentRole = await ctx.ports.members.findRole(
						canvas.workspaceId,
						user.id,
					);
					if (!currentRole || !canEditContent(currentRole))
						throw appError("Forbidden");
					await authorizeCanvas(ctx, canvas.id, true);
				}
				const staged = new InMemorySyncStorage<TLRecord>({
					snapshot: entry.storage.getSnapshot(),
				});
				const apply = (storage: InMemorySyncStorage<TLRecord>) =>
					storage.transaction((tx) => {
						for (const id of edit.deleted) tx.delete(id);
						for (const record of edit.changed) tx.set(record.id, record);
					});
				apply(staged);
				const snapshot = staged.getSnapshot();
				const roomJson = JSON.stringify(snapshot);
				if (roomJson.length > 8 * 1024 * 1024)
					throw appError("InvalidCanvasEdit", {
						message: "Canvas exceeds the storage limit.",
					});
				const fingerprint = await canvasFingerprint(edit.next);
				// Browser messages are queued while this transaction is pending. Save
				// first, then publish the exact validated record diff to the live room.
				const result = await ctx.ports.uow.transaction(async (tx) => {
					if (options.workerOwnerId)
						await tx.documents.assertWorkerLease(options.workerOwnerId);
					const historyVersionId = await tx.canvases.saveHistory(scope, {
						canvasId: canvas.id,
						revision: entry.revision,
						snapshotJson: JSON.stringify(before),
						createdBy: user.id,
					});
					const saved = await tx.canvases.commitSyncRoom(scope, {
						id: canvas.id,
						baseRevision: entry.revision,
						roomJson,
						snapshotJson: JSON.stringify(edit.next),
					});
					return { historyVersionId, ...saved };
				});
				entry.revision = result.revision;
				entry.savedClock = snapshot.documentClock ?? 0;
				entry.committedAt = Date.now();
				entry.fingerprint = fingerprint;
				apply(entry.storage);
				for (const connection of connections)
					if (connection.entry === entry && !connection.closed)
						entry.room.sendCustomMessage(connection.id, {
							type: "canvas-saved",
							fingerprint,
							revision: entry.revision,
						});
				return {
					canvasId: canvas.id,
					revision: canvasRevision(canvas.id, entry.revision),
					...(command.action === "restore"
						? { restoredHistoryVersionId: command.historyVersionId }
						: "insertion" in edit
							? edit.insertion
							: { createdShapes: edit.createdShapes }),
					historyVersionId: result.historyVersionId,
				};
			});
			if (!("snapshot" in result)) return result;
			if (
				command.action !== "read-image" &&
				(command.action !== "preview" || !options.previewRenderer)
			)
				throw appError("CanvasPreviewUnavailable");
			const preview =
				command.action === "read-image"
					? await readCanvasImage(result.snapshot, command.shapeId)
					: await options.previewRenderer!.render({
							snapshot: result.snapshot,
							command,
						});
			// Rendering must not block edits, but revoked readers must not receive an image.
			if (stopping || options.canWrite?.() === false)
				throw appError("CanvasWorkerUnavailable");
			if (refreshContext) ctx = await refreshContext();
			if (!(await ctx.ports.members.findRole(canvas.workspaceId, user.id)))
				throw appError("Forbidden");
			await authorizeCanvas(ctx, canvas.id, false);
			return { ...preview, canvasId: canvas.id, revision: result.revision };
		},
		async prepare(request: Request) {
			if (stopping || options.canWrite?.() === false)
				throw new Error("Worker unavailable");
			const url = new URL(request.url);
			const match = /^\/canvas\/([a-f0-9-]{36})$/.exec(url.pathname);
			const token = url.searchParams.get("token");
			if (!match || !token) throw new Error("Invalid canvas connection");
			const grant = options.verify(token);
			if (
				grant.kind !== "canvas" ||
				grant.pageId !== match[1] ||
				grant.generation !== 0
			)
				throw new Error("Wrong canvas");
			const { ctx, role } = await options.authorize(grant);
			const entry = await load(grant, ctx);
			entry.lastUsed = Date.now();
			return { entry, grant, role };
		},
		open(prepared: PreparedCanvasConnection, socket: Socket): CanvasConnection {
			const connection: CanvasConnection = {
				...prepared,
				id: crypto.randomUUID(),
				checkedAt: Date.now(),
				socket,
				closed: false,
				incoming: Promise.resolve(),
				outgoing: Promise.resolve(),
			};
			prepared.entry.lastUsed = Date.now();
			connections.add(connection);
			const durableSocket: WebSocketMinimal = {
				get readyState() {
					return socket.readyState;
				},
				close(code, reason) {
					close(connection, code, reason);
				},
				send(message) {
					// Do not deliver even native push acknowledgements until the room state is durable.
					// Keep per-socket ordering while allowing the SDK to batch record changes normally.
					// Capture this message's durability requirement before waiting on
					// earlier messages; later edits belong to later save promises.
					const durable = persist(prepared.entry);
					void durable.catch(() => {});
					connection.outgoing = connection.outgoing
						.then(async () => {
							if (connection.closed) return;
							await durable;
							if (!connection.closed && socket.readyState === 1)
								socket.send(message);
						})
						.catch(() => close(connection, 1011, "Canvas storage unavailable"));
				},
			};
			prepared.entry.room.handleSocketConnect({
				sessionId: connection.id,
				socket: durableSocket,
				isReadonly: !canEditContent(prepared.role),
			});
			return connection;
		},
		message(connection: CanvasConnection, message: string | Uint8Array) {
			connection.incoming = connection.incoming
				.then(() =>
					serialize(connection.entry, async () => {
						if (connection.closed) return;
						if (stopping || options.canWrite?.() === false)
							throw new Error("Worker unavailable");
						if (connection.grant.expiresAt <= Date.now())
							throw new Error("Expired");
						if (
							connection.grant.embeddedSessionId ||
							Date.now() - connection.checkedAt >= 5000
						)
							await check(connection);
						connection.entry.lastUsed = Date.now();
						connection.entry.room.handleSocketMessage(connection.id, message);
						// Continue ingesting native updates while SQL is in flight. The next
						// commit coalesces them; the outbound gate still waits for durability.
						void persist(connection.entry)
							.then(() => {
								if (!connection.closed)
									connection.entry.room.sendCustomMessage(connection.id, {
										type: "canvas-saved",
										fingerprint: connection.entry.fingerprint,
										revision: connection.entry.revision,
									});
							})
							.catch(() =>
								close(connection, 1011, "Canvas storage unavailable"),
							);
					}),
				)
				.catch(() => close(connection));
			// The transport can read again once this message reaches the room.
			// Only outgoing acknowledgements need to wait for the SQL commit.
			return connection.incoming;
		},
		close,
		closeConnections() {
			for (const connection of [...connections])
				close(connection, 1012, "Collaboration restarting");
		},
		async flush() {
			await Promise.all(
				[...rooms.values()].map(async (promise) => {
					const entry = await promise;
					await entry.actions.catch(() => {});
					await persist(entry, true);
				}),
			);
		},
		async stop() {
			stopping = true;
			for (const connection of [...connections])
				close(connection, 1012, "Collaboration restarting");
			try {
				await Promise.all(
					[...rooms.values()].map(async (promise) => {
						const entry = await promise;
						await entry.actions.catch(() => {});
						await persist(entry, true);
					}),
				);
			} catch (error) {
				stopping = false;
				throw error;
			}
			clearInterval(timer);
			for (const promise of rooms.values()) (await promise).room.close();
			rooms.clear();
		},
	};
}
export type CanvasSyncServer = ReturnType<typeof createCanvasSyncServer>;
