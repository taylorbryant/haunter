import { type ActorRefFrom, assign, fromPromise, setup, waitFor } from "xstate";

type CloseEffects = {
	requestSave(requestId: string): void;
	resume(): void;
	clearContext(): Promise<void>;
};
type CloseEvent =
	| { type: "CLOSE"; ready: boolean; requestId: string }
	| {
			type: "FLUSHED";
			requestId: string;
			locallySaved: boolean;
			saved: boolean;
	  }
	| { type: "DISPOSE" };

export const workspaceCloseMachine = setup({
	types: {
		input: {} as CloseEffects,
		context: {} as {
			effects: CloseEffects;
			requestId: string | null;
			error: unknown;
		},
		events: {} as CloseEvent,
	},
	actors: {
		clearContext: fromPromise<void, CloseEffects>(({ input }) =>
			input.clearContext(),
		),
	},
	actions: {
		resume: ({ context }) => context.effects.resume(),
	},
}).createMachine({
	id: "workspaceClose",
	initial: "open",
	context: ({ input }) => ({ effects: input, requestId: null, error: null }),
	on: { DISPOSE: ".disposed" },
	states: {
		open: {
			on: {
				CLOSE: [
					{
						guard: ({ event }) => event.ready,
						target: "awaitingSave",
						actions: [
							assign({ requestId: ({ event }) => event.requestId }),
							({ context, event }) =>
								context.effects.requestSave(event.requestId),
						],
					},
					// Before editor readiness there is no active editor to flush.
					{ target: "clearingContext" },
				],
			},
		},
		awaitingSave: {
			on: {
				FLUSHED: [
					{
						guard: ({ context, event }) =>
							event.requestId === context.requestId &&
							event.locallySaved &&
							event.saved,
						target: "clearingContext",
					},
					{
						guard: ({ context, event }) =>
							event.requestId === context.requestId,
						target: "unsaved",
					},
				],
			},
			after: { 7000: "unsaved" },
		},
		unsaved: {
			always: {
				target: "open",
				actions: [
					assign({
						error: () =>
							new Error(
								"Haunter still has unsaved changes. Reconnect and wait for them to save before closing.",
							),
					}),
					"resume",
				],
			},
		},
		clearingContext: {
			invoke: {
				src: "clearContext",
				input: ({ context }) => context.effects,
				onDone: "prepared",
				onError: {
					target: "open",
					actions: [assign({ error: ({ event }) => event.error }), "resume"],
				},
			},
		},
		prepared: {},
		disposed: { type: "final" },
	},
});

/** Overlapping teardown calls observe the same save and clear operation. */
export async function prepareWorkspaceClose(
	actor: ActorRefFrom<typeof workspaceCloseMachine>,
	ready: boolean,
) {
	const current = actor.getSnapshot();
	if (current.matches("disposed") || current.matches("prepared")) return;
	if (current.matches("open"))
		actor.send({ type: "CLOSE", ready, requestId: crypto.randomUUID() });
	const state = await waitFor(
		actor,
		(next) =>
			next.matches("prepared") ||
			next.matches("open") ||
			next.matches("disposed"),
	);
	if (state.matches("disposed"))
		throw new Error("The workspace was disposed before closing finished.");
	if (state.matches("open")) throw state.context.error;
}
