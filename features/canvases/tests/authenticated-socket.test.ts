import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { setImmediate as settle } from "node:timers/promises";
import { AuthenticatedCanvasSocket } from "../client/authenticated-socket";

class TestWebSocket {
	static opened: TestWebSocket[] = [];
	onopen: (() => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: ((event: { code: number; reason: string }) => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	send = jest.fn();
	close = jest.fn();
	constructor(readonly url: string) {
		TestWebSocket.opened.push(this);
	}
}

const originalSocket = globalThis.WebSocket;
beforeEach(() => {
	jest.useFakeTimers();
	TestWebSocket.opened = [];
	Reflect.set(globalThis, "WebSocket", TestWebSocket);
});
afterEach(() => {
	globalThis.WebSocket = originalSocket;
	jest.clearAllTimers();
	jest.useRealTimers();
});

async function advance(ms: number) {
	jest.advanceTimersByTime(ms);
	await settle();
}

test("a sign-in pause cancels a pending grant and duplicate resume notifications request one fresh grant", async () => {
	const stale = Promise.withResolvers<string>();
	const getUri = jest
		.fn(async () => "wss://example.test/current")
		.mockReturnValueOnce(stale.promise);
	const socket = new AuthenticatedCanvasSocket(getUri);
	try {
		socket.setSessionPaused(true);
		socket.setSessionPaused(true);
		socket.retry();
		socket.restart();
		await advance(60000);
		expect(getUri).toHaveBeenCalledTimes(1);
		socket.setSessionPaused(false);
		socket.setSessionPaused(false);
		await settle();
		expect(getUri).toHaveBeenCalledTimes(2);
		stale.resolve("wss://example.test/expired");
		await advance(30000);
		expect(TestWebSocket.opened.map((ws) => ws.url)).toEqual([
			"wss://example.test/current",
		]);
	} finally {
		socket.close();
	}
});

test("a canvas opened while sign-in is blocked waits for recovery", async () => {
	const getUri = jest.fn(async () => "wss://example.test");
	const socket = new AuthenticatedCanvasSocket(getUri, true);
	try {
		socket.retry();
		await advance(60000);
		expect(getUri).not.toHaveBeenCalled();
		socket.setSessionPaused(false);
		await settle();
		expect(getUri).toHaveBeenCalledTimes(1);
		expect(TestWebSocket.opened).toHaveLength(1);
	} finally {
		socket.close();
	}
});

test("a failed transport backs off once and callbacks from the old socket cannot change its replacement", async () => {
	const socket = new AuthenticatedCanvasSocket(
		async () => "wss://example.test",
	);
	const receive = jest.fn();
	socket.onReceiveMessage(receive);
	socket.onStatusChange(({ status }) => {
		if (status === "online") socket.sendMessage({ type: "connect" });
	});
	try {
		await settle();
		const [first] = TestWebSocket.opened;
		first.onopen?.();
		expect(first.send).toHaveBeenCalledWith(
			JSON.stringify({ type: "connect" }),
		);
		const lateClose = first.onclose;
		const lateMessage = first.onmessage;
		first.onerror?.();
		expect(socket.connectionStatus).toBe("offline");
		expect(first.close).toHaveBeenCalledTimes(1);
		await advance(499);
		expect(TestWebSocket.opened).toHaveLength(1);
		await advance(1);
		const second = TestWebSocket.opened[1];
		second.onopen?.();
		lateClose?.({ code: 4099, reason: "Expired" });
		lateMessage?.({ data: "{}" });
		expect(receive).not.toHaveBeenCalled();
		second.onmessage?.({ data: '{"type":"patch"}' });
		expect(receive).toHaveBeenCalledWith({ type: "patch" });
		expect(socket.connectionStatus).toBe("online");
		await advance(30000);
		expect(TestWebSocket.opened).toHaveLength(2);
	} finally {
		socket.close();
	}
});

test("a terminal close reports its reason and disposal ignores an outstanding retry grant", async () => {
	const pending = Promise.withResolvers<string>();
	const getUri = jest
		.fn(() => pending.promise)
		.mockResolvedValueOnce("wss://example.test");
	const socket = new AuthenticatedCanvasSocket(getUri);
	const status = jest.fn();
	socket.onStatusChange(status);
	try {
		await settle();
		TestWebSocket.opened[0].onclose?.({ code: 4099, reason: "NOT_FOUND" });
		expect(status).toHaveBeenCalledWith({
			status: "error",
			reason: "NOT_FOUND",
		});
		await advance(60000);
		expect(getUri).toHaveBeenCalledTimes(1);
		socket.retry();
		expect(getUri).toHaveBeenCalledTimes(2);
		socket.close();
		pending.resolve("wss://example.test/late");
		socket.retry();
		socket.setSessionPaused(false);
		await advance(60000);
		expect(getUri).toHaveBeenCalledTimes(2);
		expect(TestWebSocket.opened).toHaveLength(1);
	} finally {
		socket.close();
	}
});

test.each(["Retry", "sign-in recovery"])(
	"%s immediately requests one grant just before the automatic reconnect deadline",
	async (trigger) => {
		let available = false;
		const getUri = jest.fn(async () => {
			if (!available) throw new Error("Offline");
			return "wss://example.test/current";
		});
		const socket = new AuthenticatedCanvasSocket(getUri);
		try {
			await settle();
			for (const delay of [500, 1000, 2000, 4000, 8000, 16000])
				await advance(delay);
			expect(getUri).toHaveBeenCalledTimes(7);
			await advance(29999);
			available = true;
			if (trigger === "Retry") socket.retry();
			else {
				socket.setSessionPaused(true);
				socket.setSessionPaused(false);
			}
			await settle();
			expect(getUri).toHaveBeenCalledTimes(8);
			await advance(30000);
			expect(getUri).toHaveBeenCalledTimes(8);
			expect(TestWebSocket.opened).toHaveLength(1);
		} finally {
			socket.close();
		}
	},
);
