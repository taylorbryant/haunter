import type {
	CanvasSyncServer,
	CanvasConnection,
	PreparedCanvasConnection,
} from "@/infra/canvases/sync-server";
import type { Hocuspocus, WebSocketLike } from "@hocuspocus/server";
import {
	isAllowedCollaborationOrigin,
	type CollaborationOriginOptions,
} from "@/lib/collaboration-origins";

// Skip compression setup for small edits, awareness messages and receipts.
const COMPRESS_AFTER = 4096;

/** Hocuspocus v4's Server wrapper is Node-only; Bun hosts its protocol engine directly. */
export function listenDocumentServer(
	hocuspocus: Hocuspocus,
	options: CollaborationOriginOptions & {
		port: number;
		hostname: string;
		canAcceptConnections?: () => boolean;
		isReady?: () => boolean;
		rendererHealth?: () => { ready: boolean };
		canvases?: CanvasSyncServer;
		canvasCommands?: (request: Request) => Promise<Response>;
	},
) {
	return Bun.serve<{
		request: Request;
		canvasPrepared?: PreparedCanvasConnection;
		canvas?: { connection: CanvasConnection; pending: number };
		connection?: ReturnType<Hocuspocus["handleConnection"]>;
	}>({
		port: options.port,
		hostname: options.hostname,
		async fetch(request, server) {
			if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
				if (
					new URL(request.url).pathname === "/health/renderer" &&
					options.rendererHealth
				) {
					const health = options.rendererHealth();
					return Response.json(health, {
						status: health.ready ? 200 : 503,
						headers: { "Cache-Control": "no-store" },
					});
				}
				if (
					new URL(request.url).pathname === "/internal/canvas-command" &&
					options.canvasCommands
				) {
					if (options.canAcceptConnections?.() === false)
						return new Response("Worker unavailable", { status: 503 });
					return options.canvasCommands(request);
				}
				if (new URL(request.url).pathname !== "/health")
					return new Response("Not found", { status: 404 });
				const ready =
					options.canAcceptConnections?.() !== false &&
					options.isReady?.() !== false;
				return Response.json({ ready }, { status: ready ? 200 : 503 });
			}
			if (options.canAcceptConnections?.() === false)
				return new Response("Collaboration is shutting down.", { status: 503 });
			const origin = request.headers.get("origin");
			if (!isAllowedCollaborationOrigin(origin, options))
				return new Response("Forbidden", { status: 403 });
			let canvasPrepared: PreparedCanvasConnection | undefined;
			if (new URL(request.url).pathname.startsWith("/canvas/")) {
				if (!options.canvases)
					return new Response("Not found", { status: 404 });
				try {
					canvasPrepared = await options.canvases.prepare(request);
				} catch {
					return new Response("Canvas connection unavailable", { status: 403 });
				}
			}
			if (server.upgrade(request, { data: { request, canvasPrepared } }))
				return;
			return new Response("Upgrade failed", { status: 400 });
		},
		websocket: {
			perMessageDeflate: { compress: "shared", decompress: "shared" },
			maxPayloadLength: 8 * 1024 * 1024,
			open(socket) {
				const transport: WebSocketLike = {
					get readyState() {
						return socket.readyState;
					},
					close: (code, reason) => socket.close(code, reason),
					send(data) {
						if (data instanceof Blob)
							throw new Error("Unexpected binary message type");
						const payload =
							typeof data === "string"
								? data
								: ArrayBuffer.isView(data)
									? new Uint8Array(
											data.buffer,
											data.byteOffset,
											data.byteLength,
										)
									: new Uint8Array(data);
						socket.send(payload, payload.length >= COMPRESS_AFTER);
					},
				};
				if (socket.data.canvasPrepared && options.canvases) {
					socket.data.canvas = {
						connection: options.canvases.open(
							socket.data.canvasPrepared,
							transport,
						),
						pending: 0,
					};
					return;
				}
				socket.data.connection = hocuspocus.handleConnection(
					transport,
					socket.data.request,
				);
			},
			message(socket, message) {
				const canvas = socket.data.canvas;
				if (canvas && options.canvases) {
					const processed = options.canvases.message(
						canvas.connection,
						message,
					);
					// A second in-flight message means ingestion is falling behind.
					// Bun still delivers buffered frames. Drain those before resuming.
					canvas.pending++;
					if (canvas.pending === 2) socket.pause();
					void processed.then(() => {
						canvas.pending--;
						if (
							canvas.pending === 0 &&
							!canvas.connection.closed &&
							socket.isPaused
						)
							socket.resume();
					});
					return;
				}
				if (typeof message === "string") {
					socket.close(1003, "Binary messages required");
					return;
				}
				void socket.data.connection?.handleMessage(new Uint8Array(message));
			},
			close(socket, code, reason) {
				if (socket.data.canvas) {
					options.canvases?.close(socket.data.canvas.connection, code, reason);
					return;
				}
				socket.data.connection?.handleClose({ code, reason });
			},
		},
	});
}

export async function stopDocumentServer(hocuspocus: Hocuspocus) {
	hocuspocus.closeConnections();
	hocuspocus.flushPendingStores();
	const deadline = Date.now() + 10_000;
	while (hocuspocus.getDocumentsCount() > 0) {
		if (Date.now() > deadline)
			throw new Error(
				"Documents could not be flushed; collaboration remains running to preserve unsaved state.",
			);
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	await hocuspocus.hooks("onDestroy", { instance: hocuspocus });
}
