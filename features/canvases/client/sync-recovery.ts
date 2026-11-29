import type { TLStore, TLStoreSnapshot } from "tldraw";
import { type ActorRefFrom, createActor, waitFor } from "xstate";
import type {
	DurableDraftIdentity,
	DurableDraftSnapshot,
	DurableDraftStorage,
} from "@/client/durable-drafts";
import { canonicalCanvas } from "../lib/document";
import {
	canvasRecoveryMachine,
	isCanvasConfirmed,
	storageSettled,
} from "./sync-recovery-machine";

/**
 * Quiet time after the last document change before the recovery copy is
 * serialized, and the longest a continuous edit stream (a drag) can defer it.
 * Serializing canonicalizes the whole store, so doing it per store event made
 * large canvases drop frames; the navigation guard still sees edits at once.
 */
export const CANVAS_RECOVERY_CAPTURE_DEBOUNCE_MS = 250;
export const CANVAS_RECOVERY_CAPTURE_MAX_WAIT_MS = 1000;

/** A recovery copy only. Live merging and undo remain entirely inside tldraw sync. */
export class CanvasSyncRecovery {
	readonly identity: DurableDraftIdentity;
	private readonly actor: ActorRefFrom<typeof canvasRecoveryMachine>;
	private unregister: () => void;
	private captureTimer: ReturnType<typeof setTimeout> | null = null;
	private captureDeadline = 0;
	private readonly captureDebounceMs: number;
	private readonly captureMaxWaitMs: number;
	constructor(
		readonly store: TLStore,
		identity: Omit<DurableDraftIdentity, "key" | "resourceType">,
		storage: DurableDraftStorage<TLStoreSnapshot>,
		private setSessionPaused: (paused: boolean) => void,
		options: { captureDebounceMs?: number; captureMaxWaitMs?: number } = {},
	) {
		this.captureDebounceMs =
			options.captureDebounceMs ?? CANVAS_RECOVERY_CAPTURE_DEBOUNCE_MS;
		this.captureMaxWaitMs =
			options.captureMaxWaitMs ?? CANVAS_RECOVERY_CAPTURE_MAX_WAIT_MS;
		this.identity = {
			...identity,
			resourceType: "canvas",
			key: JSON.stringify([
				identity.userId,
				"canvas",
				identity.resourceId,
				"tldraw",
				crypto.randomUUID(),
			]),
		};
		// An IndexedDB write already in progress can finish after its invocation
		// is canceled. Serialize operations for this tab's recovery key so the
		// next capture always has the final write.
		let writes = Promise.resolve();
		const enqueue = (signal: AbortSignal, write: () => Promise<void>) => {
			const next = writes.then(() => {
				if (!signal.aborted) return write();
			});
			writes = next.catch(() => {});
			return next;
		};
		this.actor = createActor(canvasRecoveryMachine, {
			input: {
				value: store.getStoreSnapshot(),
				persist: (payload, baseVersion, signal) =>
					enqueue(signal, () =>
						storage.persist({
							...this.identity,
							payload,
							baseVersion,
							status: "unsaved",
							updatedAt: new Date().toISOString(),
							writeId: crypto.randomUUID(),
						}),
					),
				discard: (signal) =>
					enqueue(signal, () => storage.discard(this.identity.key)),
			},
		}).start();
		const mark = (source: "user" | "remote") => {
			// tldraw can emit many record changes per frame during a drag.
			const { capture } = this.actor.getSnapshot().value;
			if (
				capture === "userEdited" ||
				(source === "remote" && capture === "remoteChanged")
			)
				return;
			this.actor.send({
				type: source === "user" ? "USER_EDIT" : "REMOTE_EDIT",
			});
		};
		const stops = [...store.scopedTypes.document].flatMap((type) => [
			store.sideEffects.registerAfterCreateHandler(type, (_record, source) =>
				mark(source),
			),
			store.sideEffects.registerAfterChangeHandler(
				type,
				(_before, _after, source) => mark(source),
			),
			store.sideEffects.registerAfterDeleteHandler(type, (_record, source) =>
				mark(source),
			),
		]);
		stops.push(
			store.listen(() => this.scheduleCapture(), { scope: "document" }),
		);
		this.unregister = () => {
			for (const stop of stops) stop();
		};
	}
	subscribe = (listener: () => void) => {
		let previous = this.actor.getSnapshot();
		const subscription = this.actor.subscribe((state) => {
			if (state === previous) return;
			previous = state;
			listener();
		});
		return () => subscription.unsubscribe();
	};
	getSnapshot = (): DurableDraftSnapshot<TLStoreSnapshot> => {
		const state = this.actor.getSnapshot();
		const { value, receipt, error } = state.context;
		const edited = state.matches({ capture: "userEdited" });
		const locallySaved = !edited && state.matches({ local: "safe" });
		const dirty = !isCanvasConfirmed(state);
		const remotePaused = state.matches({ session: "paused" });
		return {
			value: edited ? this.store.getStoreSnapshot() : value,
			serverValue: value,
			serverVersion: receipt,
			locallySaved,
			dirty,
			remotePaused,
			error,
			validationError: null,
			status: error
				? "storage-error"
				: remotePaused
					? "paused"
					: !dirty
						? "saved"
						: locallySaved
							? "pending"
							: "saving-local",
		};
	};
	private scheduleCapture() {
		const now = Date.now();
		if (this.captureTimer === null)
			this.captureDeadline = now + this.captureMaxWaitMs;
		else clearTimeout(this.captureTimer);
		this.captureTimer = setTimeout(
			this.capture,
			Math.max(0, Math.min(this.captureDebounceMs, this.captureDeadline - now)),
		);
	}
	private capture = (receipt?: string) => {
		if (this.captureTimer !== null) {
			clearTimeout(this.captureTimer);
			this.captureTimer = null;
		}
		const state = this.actor.getSnapshot();
		if (state.matches({ capture: "current" })) {
			if (receipt !== undefined && receipt !== state.context.receipt)
				this.actor.send({ type: "RECEIPT", fingerprint: receipt });
			return;
		}
		const value = this.store.getStoreSnapshot();
		const encoded = canonicalCanvas(value);
		if (
			state.matches({ capture: "remoteChanged" }) &&
			encoded === state.context.encoded
		) {
			this.actor.send({ type: "CAPTURE_UNCHANGED", receipt });
			return;
		}
		this.actor.send({ type: "CAPTURED", value, encoded, receipt });
	};
	acknowledge = (fingerprint: string) => {
		this.capture(fingerprint);
		if (this.actor.getSnapshot().matches({ copy: "storageError" }))
			this.actor.send({ type: "RETRY" });
	};
	pause = () => {
		this.actor.send({ type: "PAUSE" });
		this.setSessionPaused(true);
	};
	resume = () => {
		this.actor.send({ type: "RESUME" });
		this.setSessionPaused(false);
	};
	flushLocal = async () => {
		this.capture();
		if (this.actor.getSnapshot().matches({ copy: "storageError" }))
			this.actor.send({ type: "RETRY" });
		const state = await waitFor(this.actor, storageSettled);
		if (state.matches({ copy: "storageError" })) throw state.context.error;
	};
	flushServer = async () => {
		await this.flushLocal();
		try {
			const state = await waitFor(
				this.actor,
				(next) =>
					isCanvasConfirmed(next) || next.matches({ session: "paused" }),
				{ timeout: 3000 },
			);
			return isCanvasConfirmed(state);
		} catch {
			return false;
		}
	};
	dispose() {
		this.unregister();
		this.capture();
		// A final capture must reach storage even when the editor unmounts.
		void waitFor(this.actor, storageSettled).then(() => this.actor.stop());
	}
}
