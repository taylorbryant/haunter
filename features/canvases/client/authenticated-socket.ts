import type {
	TLPersistentClientSocket,
	TLSocketStatusChangeEvent,
} from "@tldraw/sync-core";
import { atom } from "tldraw";
import { createCanvasConnection } from "./connection-machine";

/** tldraw owns sync and unacknowledged edits. The adapter owns the current transport. */
export class AuthenticatedCanvasSocket implements TLPersistentClientSocket {
	private readonly statusValue = atom<TLSocketStatusChangeEvent["status"]>(
		"canvas socket status",
		"offline",
	);
	private readonly connection: ReturnType<typeof createCanvasConnection>;
	private socket: WebSocket | null = null;
	private messages = new Set<(value: object) => void>();
	private statuses = new Set<(value: TLSocketStatusChangeEvent) => void>();

	constructor(getUri: () => Promise<string>, initiallyPaused = false) {
		this.connection = createCanvasConnection({
			getUri,
			initiallyPaused,
			status: (event) => {
				this.statusValue.set(event.status);
				for (const callback of this.statuses) callback(event);
			},
			openSocket: (uri, report) => {
				let socket: WebSocket;
				try {
					socket = new WebSocket(uri);
				} catch {
					report({ type: "DISCONNECTED" });
					return () => {};
				}
				this.socket = socket;
				socket.onopen = () => report({ type: "OPEN" });
				socket.onerror = () => report({ type: "DISCONNECTED" });
				socket.onclose = (event) =>
					report(
						event.code === 4099
							? { type: "FATAL", reason: event.reason }
							: { type: "DISCONNECTED" },
					);
				socket.onmessage = (event) => {
					if (this.socket !== socket) return;
					let value: object;
					try {
						value = JSON.parse(String(event.data));
					} catch {
						report({ type: "DISCONNECTED" });
						return;
					}
					for (const callback of this.messages) callback(value);
				};
				return () => {
					this.socket = null;
					socket.onopen = null;
					socket.onerror = null;
					socket.onclose = null;
					socket.onmessage = null;
					socket.close();
				};
			},
		}).start();
	}
	get connectionStatus() {
		return this.statusValue.get();
	}
	get isDisposed() {
		return this.connection.getSnapshot().matches("disposed");
	}
	sendMessage(message: object) {
		if (this.connectionStatus === "online")
			this.socket?.send(JSON.stringify(message));
	}
	onReceiveMessage = (callback: (value: object) => void) => {
		this.messages.add(callback);
		return () => {
			this.messages.delete(callback);
		};
	};
	onStatusChange = (callback: (value: TLSocketStatusChangeEvent) => void) => {
		this.statuses.add(callback);
		return () => {
			this.statuses.delete(callback);
		};
	};
	/** tldraw detected a broken connection. Use the automatic backoff. */
	restart() {
		this.connection.send({ type: "RESTART" });
	}
	retry() {
		this.connection.send({ type: "RETRY" });
	}
	setSessionPaused(paused: boolean) {
		this.connection.send({ type: paused ? "PAUSE" : "RESUME" });
	}
	close() {
		this.connection.send({ type: "CLOSE" });
		this.messages.clear();
		this.statuses.clear();
	}
}
