import { assign, createActor, fromPromise, setup } from "xstate";
import { draftRegistry } from "./draft-registry";

type NavigationRequest = {
	userId?: string;
	finish(allowed: boolean): void;
};

// Link clicks and router commands in this browser tab share one pending destination.
const machine = setup({
	types: {
		context: {} as { pending: NavigationRequest | null },
		events: {} as
			| { type: "NAVIGATE"; request: NavigationRequest; needsSave: boolean }
			| { type: "CANCEL" },
	},
	actors: {
		flushLocal: fromPromise<boolean, string | undefined>(({ input: userId }) =>
			draftRegistry.flushLocal(userId),
		),
	},
	actions: {
		cancelPending: ({ context }) => context.pending?.finish(false),
	},
}).createMachine({
	id: "draftNavigation",
	initial: "idle",
	context: { pending: null },
	on: {
		NAVIGATE: [
			{
				guard: ({ event }) => !event.needsSave,
				target: ".idle",
				actions: ["cancelPending", ({ event }) => event.request.finish(true)],
			},
			{
				target: ".saving",
				reenter: true,
				actions: [
					"cancelPending",
					assign({ pending: ({ event }) => event.request }),
				],
			},
		],
	},
	states: {
		idle: { entry: assign({ pending: null }) },
		saving: {
			on: { CANCEL: { target: "idle", actions: "cancelPending" } },
			invoke: {
				src: "flushLocal",
				input: ({ context }) => context.pending?.userId,
				onDone: {
					target: "idle",
					actions: ({ context, event }) =>
						context.pending?.finish(event.output),
				},
				onError: { target: "idle", actions: "cancelPending" },
			},
		},
	},
});

const navigation = createActor(machine).start();

export function cancelPendingDraftNavigation() {
	navigation.send({ type: "CANCEL" });
}

/** Navigate after local durability. A superseded or failed request resolves false. */
export function navigateWithDrafts(
	navigate: () => void,
	userId?: string,
): Promise<boolean> {
	return new Promise((resolve, reject) => {
		function finish(allowed: boolean) {
			try {
				// Another edit may land between a completed flush and this callback.
				const safe = allowed && !draftRegistry.hasVolatileChanges(userId);
				if (safe) navigate();
				resolve(safe);
			} catch (error) {
				reject(error);
			}
		}
		navigation.send({
			type: "NAVIGATE",
			needsSave: draftRegistry.hasVolatileChanges(userId),
			request: { userId, finish },
		});
	});
}
