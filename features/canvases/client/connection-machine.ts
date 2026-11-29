import type { TLSocketStatusChangeEvent } from "@tldraw/sync-core";
import { assign, createActor, fromCallback, fromPromise, setup } from "xstate";

type SocketEvent =
	| { type: "OPEN" }
	| { type: "DISCONNECTED" }
	| { type: "FATAL"; reason: string };
type ConnectionEvent =
	| SocketEvent
	| { type: "RESTART" | "RETRY" | "PAUSE" | "RESUME" | "CLOSE" };

export function createCanvasConnection(input: {
	getUri(): Promise<string>;
	openSocket(uri: string, report: (event: SocketEvent) => void): () => void;
	status(event: TLSocketStatusChangeEvent): void;
	initiallyPaused: boolean;
}) {
	const machine = setup({
		types: {
			context: {} as { uri: string; delay: number },
			events: {} as ConnectionEvent,
		},
		actors: {
			grant: fromPromise(() => input.getUri()),
			socket: fromCallback<SocketEvent, string>(({ input: uri, sendBack }) =>
				input.openSocket(uri, sendBack),
			),
		},
		delays: { backoff: ({ context }) => context.delay },
		actions: {
			offline: () => input.status({ status: "offline" }),
			resetDelay: assign({ delay: 500 }),
		},
	}).createMachine({
		id: "canvasConnection",
		initial: input.initiallyPaused ? "paused" : "requestingGrant",
		context: { uri: "", delay: 500 },
		on: {
			CLOSE: ".disposed",
			PAUSE: ".paused",
			RESTART: ".waitingToRetry",
			RETRY: {
				target: ".requestingGrant",
				reenter: true,
				actions: ["offline", "resetDelay"],
			},
		},
		states: {
			requestingGrant: {
				invoke: {
					src: "grant",
					onDone: {
						target: "socket",
						actions: assign({ uri: ({ event }) => event.output }),
					},
					onError: "waitingToRetry",
				},
			},
			socket: {
				invoke: { src: "socket", input: ({ context }) => context.uri },
				exit: assign({ uri: "" }),
				initial: "connecting",
				states: {
					connecting: { on: { OPEN: "online" } },
					online: {
						entry: ["resetDelay", () => input.status({ status: "online" })],
					},
				},
				on: {
					DISCONNECTED: "waitingToRetry",
					FATAL: {
						target: "failed",
						actions: ({ event }) =>
							input.status({ status: "error", reason: event.reason }),
					},
				},
			},
			waitingToRetry: {
				entry: "offline",
				on: { RESTART: {} },
				after: {
					backoff: {
						target: "requestingGrant",
						actions: assign({
							delay: ({ context }) => Math.min(30_000, context.delay * 2),
						}),
					},
				},
			},
			paused: {
				entry: "offline",
				on: {
					PAUSE: {},
					RESTART: {},
					RETRY: {},
					RESUME: { target: "requestingGrant", actions: "resetDelay" },
				},
			},
			failed: {},
			disposed: { type: "final" },
		},
	});
	return createActor(machine);
}
