"use client";

import { HocuspocusProvider } from "@hocuspocus/provider";
import { createActor, toPromise } from "xstate";
import * as Y from "yjs";
import { apiClient } from "@/client";
import { draftRegistry } from "@/client/draft-registry";
import type { DurableDraftSnapshot } from "@/client/durable-drafts";
import { getBrowserSessionRecovery } from "@/client/session-recovery";
import { openDocumentSession } from "../contracts";
import {
	DOCUMENT_META,
	DOCUMENT_SCHEMA_VERSION,
	type DocumentResetReason,
	pageDocumentName,
} from "../model";
import { type PersistenceReceipt, receiptCoversDocument } from "../receipt";
import { encodeRecoveryUpdate } from "../update-encoding";
import {
	createGenerationChange,
	type GenerationOutcome,
	type LoadedGeneration,
} from "./generation-change-machine";
import {
	documentCacheKey,
	LocalDocumentStore,
	loadDocumentHead,
	saveDocumentReceipt,
} from "./local-store";
import { downloadPageRecovery, pageDocumentStorageKey } from "./recovery-files";
import { sessionOwnershipMachine } from "./session-ownership-machine";

export type DocumentSnapshot = {
	generation: number;
	restoring: boolean;
	recoveries: number[];
	resetReason: DocumentResetReason | null;
	ready: boolean;
	/** Initial synchronization with no known local edits awaiting a save. */
	initializing: boolean;
	connected: boolean;
	saved: boolean;
	locallySaved: boolean;
	paused: boolean;
	error: string | null;
	storageError: boolean;
	readySource: "cache" | "server" | null;
	readyMs: number | null;
	revision: number;
	tasksRevision: number;
	linksRevision: number;
};

export class PageDocumentSession {
	doc = new Y.Doc();
	provider: HocuspocusProvider | null = null;
	private listeners = new Set<() => void>();
	private snapshot: DocumentSnapshot = {
		generation: 0,
		restoring: false,
		recoveries: [],
		resetReason: null,
		ready: false,
		initializing: true,
		connected: false,
		saved: false,
		locallySaved: true,
		paused: false,
		error: null,
		storageError: false,
		readySource: null,
		readyMs: null,
		revision: 0,
		tasksRevision: 0,
		linksRevision: 0,
	};
	private local: LocalDocumentStore;
	private unregister: (() => void) | undefined;
	private tokenTimer: ReturnType<typeof setInterval> | undefined;
	private loadingTimer: ReturnType<typeof setTimeout> | undefined;
	private started = performance.now();
	private disposed = false;
	private loaded = false;
	private opening?: Promise<void>;
	private initialGrant?: {
		startedAt: number;
		result: Promise<{ token: string; generation: number } | null>;
	};
	private flushOnSync = false;
	private generationChange: {
		verified?: number;
		finished: Promise<GenerationOutcome>;
	} | null = null;
	private receipt: PersistenceReceipt | null = null;
	readonly identity;
	constructor(
		readonly options: {
			pageId: string;
			workspaceId: string;
			userId: string;
			url: string;
		},
		private readonly requestSession = () =>
			apiClient
				.endpoint(openDocumentSession)
				.call({ path: { id: options.pageId }, body: {} }),
	) {
		this.identity = {
			key: pageDocumentStorageKey(options),
			userId: options.userId,
			workspaceId: options.workspaceId,
			resourceId: options.pageId,
			resourceType: "page" as const,
		};
		this.local = this.createLocal(this.doc, 0);
	}
	private createLocal(doc: Y.Doc, generation: number) {
		return new LocalDocumentStore(
			documentCacheKey(this.identity.key, generation),
			doc,
			(saved, error) => {
				if (this.doc !== doc) return;
				this.publish({
					locallySaved: saved,
					storageError: !!error,
					...(error
						? {
								error:
									"Changes could not be saved in this browser. Keep this tab open and retry.",
							}
						: this.snapshot.storageError
							? { error: null }
							: {}),
				});
			},
		);
	}

	getSnapshot = () => this.snapshot;
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};
	private publish(next: Partial<DocumentSnapshot>) {
		if (this.disposed) return;
		if (
			Object.entries(next).every(
				([key, value]) =>
					this.snapshot[key as keyof DocumentSnapshot] === value,
			)
		)
			return;
		this.snapshot = { ...this.snapshot, ...next };
		if (
			this.snapshot.initializing &&
			this.snapshot.ready &&
			this.snapshot.saved &&
			this.snapshot.locallySaved
		) {
			this.snapshot.initializing = false;
		}
		for (const listener of this.listeners) listener();
	}
	private ready(source: "cache" | "server") {
		const reason = this.doc.getMap(DOCUMENT_META).get("resetReason");
		this.publish({
			resetReason:
				reason === "replacement" || reason === "restore" ? reason : null,
		});
		if (
			!this.snapshot.ready &&
			this.doc.getMap(DOCUMENT_META).get("schemaVersion") ===
				DOCUMENT_SCHEMA_VERSION
		) {
			this.publish({
				ready: true,
				readySource: source,
				readyMs: Math.round(performance.now() - this.started),
			});
		}
	}
	start() {
		if (this.loaded || this.disposed) return Promise.resolve();
		if (!this.opening)
			this.opening = this.open().finally(() => {
				this.opening = undefined;
			});
		return this.opening;
	}
	private async open() {
		try {
			// Fetch permission alongside local recovery and the socket handshake.
			if (!this.snapshot.paused && globalThis.navigator?.onLine !== false) {
				this.initialGrant = {
					startedAt: Date.now(),
					result: this.requestSession().catch(() => null),
				};
			}
			const head = await loadDocumentHead(this.identity.key);
			if (this.disposed) return;
			this.local.destroy();
			this.local = this.createLocal(this.doc, head.generation);
			this.publish({
				generation: head.generation,
				recoveries: head.recoveries,
			});
			await this.local.load();
			if (this.disposed) return;
			this.loaded = true;
			this.ready("cache");
			this.checkCachedEdits(head.receipts?.[head.generation]);
			this.doc.on("update", this.onUpdate);
			this.unregister = draftRegistry.register({
				identity: this.identity,
				subscribe: this.subscribe,
				getSnapshot: this.draftSnapshot,
				pause: this.pause,
				resume: this.resume,
				flushLocal: this.flushLocal,
				flushServer: this.flushServer,
			});
			this.connect();
			this.loadingTimer = setTimeout(() => {
				if (!this.snapshot.ready)
					this.publish({
						error:
							"The document server could not be reached. Retry when the connection is available.",
					});
			}, 8000);
			this.tokenTimer = setInterval(() => {
				if (!this.snapshot.paused && this.snapshot.connected)
					void this.provider?.sendToken();
			}, 120_000);
		} catch {
			this.publish({
				storageError: true,
				locallySaved: false,
				error:
					"Browser recovery storage could not be opened. Retry to load this document.",
			});
		}
	}
	private checkCachedEdits(receipt: PersistenceReceipt | undefined) {
		// A cached document without a covering receipt may contain offline edits.
		// Keep reporting those as pending, even before the server is reachable.
		if (
			this.snapshot.ready &&
			(!receipt || !receiptCoversDocument(this.doc, receipt))
		)
			this.publish({ initializing: false });
	}
	private onUpdate = (_update: Uint8Array, origin: unknown) => {
		this.ready("server");
		// Save receipts can arrive before the provider's batched document update.
		// Recheck coverage so that update cannot leave an already saved page dirty.
		this.publish({
			...(origin !== this.provider ? { initializing: false } : {}),
			saved:
				origin === this.provider &&
				this.receipt !== null &&
				receiptCoversDocument(this.doc, this.receipt),
		});
	};
	private connect() {
		if (
			this.provider ||
			this.snapshot.paused ||
			this.snapshot.restoring ||
			this.disposed
		)
			return;
		const doc = this.doc;
		const generation = this.snapshot.generation;
		let provider: HocuspocusProvider | null = null;
		const current = () =>
			this.provider === provider &&
			this.doc === doc &&
			!this.disposed &&
			!this.snapshot.restoring;
		provider = new HocuspocusProvider({
			url: this.options.url,
			name: pageDocumentName(
				this.options.workspaceId,
				this.options.pageId,
				generation,
			),
			document: this.doc,
			token: async () => {
				const initial = this.initialGrant;
				this.initialGrant = undefined;
				// A sleeping tab or a delayed socket should request a fresh grant.
				const warm =
					initial && Date.now() - initial.startedAt < 30_000
						? await initial.result
						: null;
				const result =
					warm && warm.generation >= generation
						? warm
						: await this.requestSession();
				if (!current()) throw new Error("Document session changed");
				if (result.generation !== generation) {
					// The initial HTTP grant has not been sent to a socket. If it
					// names a newer generation, let the replacement provider consume
					// it once after the normal archive and restore checks complete.
					// Pause, refresh, expiry and destruction still discard the grant.
					if (
						initial &&
						warm === result &&
						result.generation > generation &&
						!this.generationChange
					) {
						this.initialGrant = initial;
					}
					await this.changeGeneration(result.generation);
					if (
						this.initialGrant === initial &&
						this.snapshot.generation !== result.generation
					)
						this.initialGrant = undefined;
					throw new Error("Document session changed");
				}
				return result.token;
			},
			onStatus: ({ status }) =>
				current() && this.publish({ connected: status === "connected" }),
			onClose: ({ event }) => {
				if (current() && event.code === 4409) void this.refreshGeneration();
			},
			onSynced: ({ state }) => {
				if (!current()) return;
				if (state) {
					this.ready("server");
					this.publish({
						error: this.snapshot.storageError ? this.snapshot.error : null,
					});
					this.provider?.sendStateless("receipt");
					if (this.flushOnSync) {
						this.flushOnSync = false;
						this.provider?.sendStateless("flush");
					}
				}
			},
			onAuthenticationFailed: () => {
				if (!current()) return;
				this.publish({
					error:
						"Your connection needs to be verified. Your local changes are preserved.",
				});
				void getBrowserSessionRecovery()?.check();
			},
			onAuthenticated: ({ scope }) => {
				if (!current()) return;
				this.publish({
					error: this.snapshot.storageError ? this.snapshot.error : null,
				});
				if (scope === "readonly") void getBrowserSessionRecovery()?.check();
			},
			onStateless: ({ payload }) => {
				if (!current()) return;
				try {
					const message = JSON.parse(payload);
					if (message.type === "restored") {
						void this.refreshGeneration();
					} else if (message.type === "invalid-document") {
						this.publish({
							saved: false,
							error:
								message.reason === "move-conflict"
									? "Concurrent block moves need attention. Your local edits remain in this browser. Download your drafts before resolving the conflict and retrying."
									: "This draft contains unsupported content or exceeds the document limits. Download a copy before correcting it and retrying.",
						});
						this.provider?.disconnect();
					} else if (message.type === "storage-error") {
						this.publish({
							saved: false,
							error:
								"The server could not save this document. Changes remain in this browser.",
						});
					} else if (
						message.type === "persisted" &&
						Array.isArray(message.vector) &&
						Array.isArray(message.deletions)
					) {
						const saved = receiptCoversDocument(this.doc, message);
						this.receipt = message;
						// Receipt metadata is an aid to recovery UX; failure never drops a draft.
						void saveDocumentReceipt(
							this.identity.key,
							generation,
							message,
						).catch(() => undefined);
						this.publish({
							saved,
							revision: message.revision,
							...(message.tasksChanged
								? { tasksRevision: message.revision }
								: {}),
							...(message.linksChanged
								? { linksRevision: message.revision }
								: {}),
							error: this.snapshot.storageError ? this.snapshot.error : null,
						});
					}
				} catch {
					this.publish({ error: "The server sent an invalid save receipt." });
				}
			},
		});
		this.provider = provider;
	}
	/** Only the authenticated HTTP response may select a new document generation. */
	refreshGeneration = async (): Promise<void> => {
		await this.changeGeneration();
	};

	private changeGeneration(verified?: number): Promise<GenerationOutcome> {
		if (this.disposed) return Promise.resolve("unchanged");
		if (verified === undefined) this.initialGrant = undefined;
		const active = this.generationChange;
		if (active) {
			// Duplicate notifications share the HTTP check. A different grant or
			// an explicit refresh during a token-driven switch runs after it.
			if (active.verified === verified) return active.finished;
			return active.finished.then(() => {
				if (verified !== undefined && verified <= this.snapshot.generation)
					return "unchanged";
				return this.changeGeneration(verified);
			});
		}
		if (verified === this.snapshot.generation)
			return Promise.resolve("unchanged");
		const actor = createGenerationChange({
			key: this.identity.key,
			verify: async () => {
				const generation = verified ?? (await this.requestSession()).generation;
				// A refresh may overlap initial IndexedDB replay. Only the loaded
				// document can tell us which generation and edits to archive.
				await this.start();
				if (!this.loaded)
					throw new Error("The current page could not be loaded");
				return generation;
			},
			current: () => ({
				doc: this.doc,
				local: this.local,
				generation: this.snapshot.generation,
				ready: this.snapshot.ready,
			}),
			createLocal: (doc, generation) => this.createLocal(doc, generation),
			disconnect: () => {
				this.publish({ restoring: true, connected: false, saved: false });
				this.provider?.disconnect();
			},
			install: this.installGeneration,
			reconnect: () => {
				this.publish({ restoring: false });
				this.connect();
			},
			fail: (step) => {
				if (step === "verification") {
					this.publish({
						error:
							"The updated page could not be opened. Your previous copy is preserved. Retry when connected.",
					});
					return;
				}
				// Keep the old document for recovery. Its retired connection can
				// still receive a late authentication failure or save receipt.
				this.provider?.destroy();
				this.provider = null;
				this.publish({
					restoring: false,
					storageError: true,
					error:
						step === "archive"
							? "The previous copy could not be saved in this browser. Keep this tab open, download your drafts, and retry."
							: "Your previous copy is preserved. Retry to load the restored page.",
				});
			},
		});
		const finished = toPromise(actor).finally(() => {
			this.generationChange = null;
		});
		this.generationChange = { verified, finished };
		actor.start();
		return finished;
	}
	private installGeneration = ({
		doc,
		local,
		generation,
		recoveries,
		receipt,
	}: LoadedGeneration) => {
		const previous = this.doc;
		this.provider?.destroy();
		this.provider = null;
		this.local.destroy();
		previous.off("update", this.onUpdate);
		this.doc = doc;
		this.local = local;
		this.receipt = null;
		this.publish({
			generation,
			recoveries,
			resetReason: null,
			ready: false,
			initializing: true,
			readySource: null,
			revision: 0,
			tasksRevision: 0,
			linksRevision: 0,
			error: null,
			storageError: false,
		});
		doc.on("update", this.onUpdate);
		this.ready("cache");
		this.checkCachedEdits(receipt);
		previous.destroy();
	};

	async recoveryDownload(generation = this.snapshot.recoveries[0]) {
		if (
			generation === undefined ||
			!this.snapshot.recoveries.includes(generation)
		)
			throw new Error("Choose an available recovery copy.");
		return downloadPageRecovery(this.options, generation);
	}

	pause = () => {
		this.initialGrant = undefined;
		this.publish({ paused: true, connected: false });
		this.provider?.disconnect();
	};
	resume = () => {
		if (!this.snapshot.paused) return;
		this.publish({
			paused: false,
			error: this.snapshot.storageError ? this.snapshot.error : null,
		});
		if (this.snapshot.restoring) return;
		if (this.provider) {
			// connect() can return early while a socket is still closing after pause.
			this.provider.configuration.websocketProvider.shouldConnect = true;
			void this.provider.connect();
		} else this.connect();
	};
	flushLocal = () => this.local.flush();
	flushServer = async (): Promise<boolean> => {
		await this.flushLocal();
		if (this.snapshot.saved) return true;
		if (
			!this.snapshot.connected ||
			this.snapshot.paused ||
			this.snapshot.restoring
		)
			return false;
		this.provider?.sendStateless("flush");
		return new Promise((resolve) => {
			const finish = () => {
				clearTimeout(timeout);
				unsubscribe();
				resolve(this.snapshot.saved);
			};
			const unsubscribe = this.subscribe(() => {
				if (
					this.snapshot.saved ||
					!this.snapshot.connected ||
					this.snapshot.error
				)
					finish();
			});
			const timeout = setTimeout(finish, 5000);
		});
	};
	retry = async () => {
		if (!this.loaded) return this.start();
		await this.local.flush();
		this.flushOnSync = true;
		const outcome = await this.changeGeneration();
		if (outcome !== "unchanged" || this.snapshot.storageError) return;
		this.publish({ error: null, storageError: false });
		if (this.snapshot.paused || this.snapshot.restoring) return;
		if (this.provider) {
			this.provider.disconnect();
			this.provider.configuration.websocketProvider.shouldConnect = true;
			void this.provider.connect();
		} else this.connect();
	};
	private draftSnapshot = (): DurableDraftSnapshot<unknown> => {
		const current = this.snapshot;
		const doc = this.doc;
		return {
			status: current.storageError
				? "storage-error"
				: current.error
					? "sync-error"
					: current.paused
						? "paused"
						: current.initializing
							? "loading"
							: current.saved
								? "saved"
								: "pending",
			locallySaved: current.locallySaved,
			remotePaused: current.paused,
			dirty: !current.saved,
			error: current.error,
			validationError: null,
			serverVersion: null,
			serverValue: null,
			get value() {
				return {
					format: "haunter-yjs-v1",
					update: encodeRecoveryUpdate(Y.encodeStateAsUpdate(doc)),
				};
			},
		};
	};
	startOwnership(evict: () => void) {
		return createActor(sessionOwnershipMachine, {
			input: {
				flushLocal: () => this.flushLocal(),
				canDispose: () => this.isSafeToDispose(),
				dispose: () => {
					// Teardown observers may synchronously open the same page again.
					evict();
					this.dispose();
				},
			},
		}).start();
	}
	private isSafeToDispose() {
		return this.snapshot.locallySaved && !this.generationChange;
	}
	async destroy(canDispose: () => boolean): Promise<boolean> {
		try {
			await this.flushLocal();
		} catch {
			return false;
		}
		if (!canDispose() || !this.isSafeToDispose()) return false;
		this.dispose();
		return true;
	}
	private dispose() {
		this.disposed = true;
		this.initialGrant = undefined;
		clearInterval(this.tokenTimer);
		clearTimeout(this.loadingTimer);
		this.unregister?.();
		this.doc.off("update", this.onUpdate);
		this.provider?.destroy();
		this.local.destroy();
		this.doc.destroy();
		this.listeners.clear();
	}
}

const sessions = new Map<
	string,
	{
		session: PageDocumentSession;
		ownership: ReturnType<PageDocumentSession["startOwnership"]>;
	}
>();
export function acquirePageDocument(options: PageDocumentSession["options"]) {
	const { userId, workspaceId, pageId, url } = options;
	const key = JSON.stringify([userId, workspaceId, pageId, url]);
	let entry = sessions.get(key);
	if (!entry) {
		const session = new PageDocumentSession(options);
		const ownership = session.startOwnership(() => {
			if (sessions.get(key)?.session === session) sessions.delete(key);
		});
		entry = { session, ownership };
		sessions.set(key, entry);
		void session.start();
	} else {
		entry.ownership.send({ type: "ACQUIRE" });
	}
	const { session, ownership } = entry;
	let released = false;
	return {
		session,
		release() {
			if (released) return;
			released = true;
			ownership.send({ type: "RELEASE" });
		},
	};
}

/** Let the initiating tab switch immediately; other tabs learn through the worker. */
export async function refreshPageDocumentSessions(pageId: string) {
	await Promise.all(
		[...sessions.values()]
			.filter(({ session }) => session.options.pageId === pageId)
			.map(({ session }) => session.refreshGeneration()),
	);
}
