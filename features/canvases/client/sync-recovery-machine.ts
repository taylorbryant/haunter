import type { TLStoreSnapshot } from "tldraw";
import {
	assign,
	type ErrorActorEvent,
	fromPromise,
	raise,
	type SnapshotFrom,
	setup,
} from "xstate";
import { canonicalCanvas, canvasFingerprint } from "../lib/document";

type Input = {
	value: TLStoreSnapshot;
	persist: (
		value: TLStoreSnapshot,
		receipt: string | null,
		signal: AbortSignal,
	) => Promise<void>;
	discard: (signal: AbortSignal) => Promise<void>;
};

type Event =
	| { type: "USER_EDIT" }
	| { type: "REMOTE_EDIT" }
	| { type: "CAPTURE_UNCHANGED"; receipt?: string }
	| {
			type: "CAPTURED";
			value: TLStoreSnapshot;
			encoded: string;
			receipt?: string;
	  }
	| { type: "RECEIPT"; fingerprint: string }
	| { type: "PAUSE" }
	| { type: "RESUME" }
	| { type: "RETRY" }
	| { type: "LOCALLY_SAFE" }
	| { type: "COPY_REMOVED" }
	| { type: "STORAGE_FAILED"; error: unknown };

const storageFailed = ({ event }: { event: ErrorActorEvent }) =>
	({ type: "STORAGE_FAILED", error: event.error }) as const;

export const canvasRecoveryMachine = setup({
	types: {
		input: {} as Input,
		context: {} as Input & {
			encoded: string;
			receipt: string | null;
			fingerprint: string | null;
			storedBase: string | null;
			error: unknown;
		},
		events: {} as Event,
	},
	actors: {
		fingerprint: fromPromise<string, TLStoreSnapshot>(({ input }) =>
			canvasFingerprint(input),
		),
		persist: fromPromise<
			string | null,
			Pick<Input, "persist" | "value"> & { receipt: string | null }
		>(async ({ input, signal }) => {
			await input.persist(input.value, input.receipt, signal);
			return input.receipt;
		}),
		discard: fromPromise<void, Input["discard"]>(({ input, signal }) =>
			input(signal),
		),
	},
	guards: {
		receiptMatches: ({ context }) =>
			context.fingerprint !== null && context.fingerprint === context.receipt,
	},
	actions: {
		invalidateReceipt: assign({ receipt: null }),
	},
}).createMachine({
	id: "canvasRecovery",
	type: "parallel",
	context: ({ input }) => ({
		...input,
		encoded: canonicalCanvas(input.value),
		receipt: null,
		fingerprint: null,
		storedBase: null,
		error: null,
	}),
	on: {
		RECEIPT: { actions: assign({ receipt: ({ event }) => event.fingerprint }) },
	},
	states: {
		// Local edits immediately arm the navigation guard, even if undo returns
		// to the same bytes before the next capture. Remote edits need a capture
		// too, but do not invalidate the receipt that may have arrived with them.
		capture: {
			initial: "current",
			on: {
				CAPTURED: ".current",
				CAPTURE_UNCHANGED: {
					target: ".current",
					actions: assign({
						receipt: ({ context, event }) => event.receipt ?? context.receipt,
					}),
				},
			},
			states: {
				current: {
					on: {
						USER_EDIT: { target: "userEdited", actions: "invalidateReceipt" },
						REMOTE_EDIT: "remoteChanged",
					},
				},
				remoteChanged: {
					on: {
						USER_EDIT: { target: "userEdited", actions: "invalidateReceipt" },
					},
				},
				userEdited: {},
			},
		},
		// Local safety and server confirmation apply to the last capture.
		// A newer user edit is visible to callers before the capture timer fires.
		local: {
			initial: "safe",
			on: {
				CAPTURED: ".volatile",
				COPY_REMOVED: ".volatile",
				STORAGE_FAILED: ".volatile",
				LOCALLY_SAFE: { target: ".safe", actions: assign({ error: null }) },
			},
			states: { safe: {}, volatile: {} },
		},
		copy: {
			initial: "confirmed",
			on: {
				STORAGE_FAILED: {
					target: ".storageError",
					actions: assign({ error: ({ event }) => event.error }),
				},
				CAPTURED: {
					target: ".fingerprinting",
					actions: assign(({ context, event }) => ({
						value: event.value,
						encoded: event.encoded,
						receipt: event.receipt ?? context.receipt,
						fingerprint: null,
					})),
				},
			},
			states: {
				confirmed: {},
				fingerprinting: {
					invoke: {
						src: "fingerprint",
						input: ({ context }) => context.value,
						onDone: {
							target: "chooseStorageAction",
							actions: assign({ fingerprint: ({ event }) => event.output }),
						},
						onError: { actions: raise(storageFailed) },
					},
				},
				chooseStorageAction: {
					always: [
						{ guard: "receiptMatches", target: "discarding" },
						{ target: "persisting" },
					],
				},
				persisting: {
					invoke: {
						src: "persist",
						input: ({ context }) => context,
						onDone: {
							target: "awaitingReceipt",
							actions: [
								assign({ storedBase: ({ event }) => event.output }),
								raise({ type: "LOCALLY_SAFE" }),
							],
						},
						onError: { actions: raise(storageFailed) },
					},
				},
				awaitingReceipt: {
					always: [
						{ guard: "receiptMatches", target: "discarding" },
						{
							guard: ({ context }) =>
								context.receipt !== null &&
								context.storedBase !== context.receipt,
							target: "persisting",
						},
					],
				},
				discarding: {
					invoke: {
						src: "discard",
						input: ({ context }: { context: Input }) => context.discard,
						// A newer receipt or edit may arrive during the storage operation.
						onDone: [
							{
								guard: "receiptMatches",
								target: "confirmed",
								actions: raise({ type: "LOCALLY_SAFE" }),
							},
							{
								target: "persisting",
								actions: raise({ type: "COPY_REMOVED" }),
							},
						],
						onError: { actions: raise(storageFailed) },
					},
				},
				storageError: { on: { RETRY: "fingerprinting" } },
			},
		},
		session: {
			initial: "active",
			states: {
				active: { on: { PAUSE: "paused" } },
				paused: { on: { RESUME: "active" } },
			},
		},
	},
});

export type CanvasRecoveryState = SnapshotFrom<typeof canvasRecoveryMachine>;

export function isCanvasConfirmed(state: CanvasRecoveryState) {
	return (
		state.matches({ copy: "confirmed" }) &&
		!state.matches({ capture: "userEdited" })
	);
}

export function storageSettled(state: CanvasRecoveryState) {
	return (
		state.matches({ copy: "confirmed" }) ||
		state.matches({ copy: "awaitingReceipt" }) ||
		state.matches({ copy: "storageError" })
	);
}
