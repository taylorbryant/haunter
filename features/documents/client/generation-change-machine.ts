import { assign, createActor, fromPromise, setup } from "xstate";
import * as Y from "yjs";
import type { PersistenceReceipt } from "../receipt";
import {
	advanceDocumentGeneration,
	type LocalDocumentStore,
} from "./local-store";

export type GenerationOutcome = "changed" | "unchanged" | "failed";

type LocalPage = { doc: Y.Doc; local: LocalDocumentStore };
type Generation = {
	generation: number;
	recoveries: number[];
	receipt?: PersistenceReceipt;
};
export type LoadedGeneration = LocalPage & Generation;
type GenerationChange = {
	key: string;
	verify(): Promise<number>;
	current(): LocalPage & { generation: number; ready: boolean };
	createLocal(doc: Y.Doc, generation: number): LocalDocumentStore;
	disconnect(): void;
	install(page: LoadedGeneration): void;
	reconnect(): void;
	fail(step: "verification" | "archive" | "load"): void;
};

/** One authenticated attempt. The editor owns the old document until install. */
export function createGenerationChange(change: GenerationChange) {
	const machine = setup({
		types: {
			output: {} as GenerationOutcome,
			context: {} as Generation,
		},
		actors: {
			verify: fromPromise(() => change.verify()),
			flush: fromPromise(() => change.current().local.flush()),
			archive: fromPromise<
				Awaited<ReturnType<typeof advanceDocumentGeneration>>,
				number
			>(({ input: generation }) => {
				const source = change.current();
				return advanceDocumentGeneration(
					change.key,
					source.generation,
					generation,
					source.ready ? Y.encodeStateAsUpdate(source.doc) : null,
				);
			}),
			load: fromPromise<LoadedGeneration, Generation>(async ({ input }) => {
				const doc = new Y.Doc();
				const local = change.createLocal(doc, input.generation);
				try {
					await local.load();
					return { ...input, doc, local };
				} catch (error) {
					local.destroy();
					doc.destroy();
					throw error;
				}
			}),
		},
	}).createMachine({
		id: "pageGenerationChange",
		initial: "verifying",
		output: ({ event }) =>
			event.output === "changed" || event.output === "unchanged"
				? event.output
				: "failed",
		context: { generation: change.current().generation, recoveries: [] },
		states: {
			verifying: {
				invoke: {
					src: "verify",
					onDone: [
						{
							guard: ({ event }) =>
								event.output === change.current().generation,
							target: "unchanged",
						},
						{
							guard: ({ event }) => event.output < change.current().generation,
							target: "verificationFailed",
						},
						{
							target: "flushing",
							actions: assign({ generation: ({ event }) => event.output }),
						},
					],
					onError: "verificationFailed",
				},
			},
			flushing: {
				entry: () => change.disconnect(),
				invoke: { src: "flush", onDone: "archiving", onError: "archiveFailed" },
			},
			archiving: {
				invoke: {
					src: "archive",
					input: ({ context }) => context.generation,
					onDone: {
						target: "loadingReplacement",
						actions: assign(({ context, event }) => ({
							recoveries: event.output.recoveries,
							receipt: event.output.receipts?.[context.generation],
						})),
					},
					onError: "archiveFailed",
				},
			},
			loadingReplacement: {
				invoke: {
					src: "load",
					input: ({ context }) => context,
					onDone: {
						target: "reconnecting",
						actions: ({ event }) => change.install(event.output),
					},
					onError: "loadFailed",
				},
			},
			reconnecting: {
				type: "final",
				output: "changed",
				entry: () => change.reconnect(),
			},
			unchanged: { type: "final", output: "unchanged" },
			verificationFailed: {
				type: "final",
				output: "failed",
				entry: () => change.fail("verification"),
			},
			archiveFailed: {
				type: "final",
				output: "failed",
				entry: () => change.fail("archive"),
			},
			loadFailed: {
				type: "final",
				output: "failed",
				entry: () => change.fail("load"),
			},
		},
	});
	return createActor(machine);
}
