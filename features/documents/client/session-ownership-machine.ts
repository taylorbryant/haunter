import { assign, fromPromise, setup } from "xstate";

type SessionLifecycle = {
	flushLocal(): Promise<void>;
	canDispose(): boolean;
	dispose(): void;
};

/** Each cache entry starts with its first owner. Only the last release starts the timer. */
export const sessionOwnershipMachine = setup({
	types: {
		input: {} as SessionLifecycle,
		context: {} as { owners: number; session: SessionLifecycle },
		events: {} as { type: "ACQUIRE" } | { type: "RELEASE" },
	},
	actors: {
		flush: fromPromise<void, SessionLifecycle>(({ input }) =>
			input.flushLocal(),
		),
	},
	actions: {
		acquire: assign({ owners: ({ context }) => context.owners + 1 }),
		release: assign({ owners: ({ context }) => context.owners - 1 }),
	},
}).createMachine({
	id: "pageSessionOwnership",
	initial: "inUse",
	context: ({ input }) => ({ owners: 1, session: input }),
	on: { ACQUIRE: { target: ".inUse", actions: "acquire" } },
	states: {
		inUse: {
			on: {
				RELEASE: [
					{
						guard: ({ context }) => context.owners === 1,
						target: "retained",
						actions: "release",
					},
					{ actions: "release" },
				],
			},
		},
		retained: { after: { 60000: "flushing" } },
		flushing: {
			// Reacquisition exits this state. The write can finish, but its completion
			// can no longer dispose the session or schedule another retention timer.
			invoke: {
				src: "flush",
				input: ({ context }) => context.session,
				onDone: [
					{
						guard: ({ context }) => context.session.canDispose(),
						target: "disposed",
					},
					{ target: "retained" },
				],
				onError: "retained",
			},
		},
		disposed: {
			type: "final",
			entry: ({ context }) => context.session.dispose(),
		},
	},
});
