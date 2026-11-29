import { ContractError } from "@beignet/core/client";
import { type ActorRefFrom, createActor } from "xstate";
import {
	createSessionCheck,
	type SessionSnapshot,
	sessionRecoveryMachine,
	sessionSnapshot,
	type VerifiedSession,
	type VerifySession,
} from "./session-recovery-machine";

export {
	type SessionSnapshot,
	type SessionStatus,
	type VerifiedSession,
	WorkspaceAccessError,
	WorkspaceSelectionError,
} from "./session-recovery-machine";

export function isAuthenticationError(error: unknown): boolean {
	return (
		error instanceof ContractError &&
		(error.status === 401 || error.code === "SESSION_PAUSED")
	);
}

export class SessionRecovery {
	private readonly actor: ActorRefFrom<typeof sessionRecoveryMachine>;
	private snapshot: SessionSnapshot;
	private readonly listeners = new Set<() => void>();

	constructor(
		readonly userId: string,
		verify: VerifySession,
		initial: Pick<VerifiedSession, "workspaceId" | "role">,
	) {
		this.actor = createActor(sessionRecoveryMachine, {
			input: {
				userId,
				verify,
				membership: { workspaceId: initial.workspaceId, role: initial.role },
			},
		}).start();
		let membership = this.actor.getSnapshot().context.membership;
		this.snapshot = sessionSnapshot(this.actor.getSnapshot());
		this.actor.subscribe((state) => {
			const next = sessionSnapshot(state);
			const previous = this.snapshot;
			if (
				next.status === previous.status &&
				next.message === previous.message &&
				next.contentAccess === previous.contentAccess &&
				state.context.membership === membership
			)
				return;
			membership = state.context.membership;
			this.snapshot = next;
			for (const listener of this.listeners) listener();
		});
	}
	getSnapshot = () => this.snapshot;
	get epoch() {
		return this.actor.getSnapshot().context.epoch;
	}
	subscribe = (listener: () => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};
	rejectRequest(epoch: number) {
		this.actor.send({ type: "UNAUTHORIZED", epoch });
	}
	invalidate() {
		this.actor.send({ type: "INVALIDATE" });
	}
	recheck() {
		if (this.actor.getSnapshot().status !== "active")
			return Promise.resolve(false);
		const request = createSessionCheck();
		this.actor.send({ type: "RECHECK", request });
		return request.result;
	}
	check(explicit = false) {
		const state = this.actor.getSnapshot();
		if (state.status !== "active") return Promise.resolve(false);
		if (state.context.pending) return state.context.pending.result;
		const request = createSessionCheck();
		this.actor.send({ type: "CHECK", explicit, request });
		return request.result;
	}
	stop() {
		this.invalidate();
		this.actor.stop();
		this.listeners.clear();
	}
}

let browserRecovery: SessionRecovery | null = null;
export function getBrowserSessionRecovery() {
	return typeof window === "undefined" ? null : browserRecovery;
}
export function installSessionRecovery(recovery: SessionRecovery) {
	browserRecovery = recovery;
	return () => {
		if (browserRecovery === recovery) browserRecovery = null;
	};
}

let sessionCredential: (() => Promise<string>) | undefined;
/** The embedded browser realm uses a credential only for this app's API. */
export function installSessionCredential(getToken: () => Promise<string>) {
	sessionCredential = getToken;
	return () => {
		if (sessionCredential === getToken) sessionCredential = undefined;
	};
}

/** Preserve native responses and never replay a write at the transport layer. */
export const sessionFetch: typeof fetch = Object.assign(
	async (
		input: Parameters<typeof fetch>[0],
		init?: Parameters<typeof fetch>[1],
	) => {
		const recovery = getBrowserSessionRecovery();
		const epoch = recovery?.epoch;
		if (recovery?.getSnapshot().blocked) {
			return Response.json(
				{ code: "SESSION_PAUSED", message: "Sign in to resume saving." },
				{ status: 401 },
			);
		}
		let requestInit = init;
		if (sessionCredential) {
			const url = new URL(
				input instanceof Request ? input.url : String(input),
				window.location.origin,
			);
			if (
				url.origin !== window.location.origin ||
				!url.pathname.startsWith("/api/")
			)
				throw new Error(
					"Embedded credentials may only be used with Haunter's API.",
				);
			const headers = new Headers(
				init?.headers ?? (input instanceof Request ? input.headers : undefined),
			);
			headers.set("Authorization", `HaunterEmbed ${await sessionCredential()}`);
			requestInit = { ...init, credentials: "omit", headers };
		}
		const response = await fetch(input, requestInit);
		if (recovery && epoch !== undefined) {
			if (response.status === 401) recovery.rejectRequest(epoch);
			// A resource-specific 403 is not an expired session. Verify membership
			// before deciding whether all protected work should pause.
			if (response.status === 403 && epoch === recovery.epoch)
				void recovery.check();
			// Drop completions belonging to an earlier identity, including successful
			// writes. The durable draft remains until a verified retry acknowledges it.
			if (recovery.epoch !== epoch) {
				return Response.json(
					{ code: "SESSION_PAUSED", message: "Sign in to resume saving." },
					{ status: 401 },
				);
			}
		}
		return response;
	},
	{ preconnect: fetch.preconnect },
);

/** Query observers recompute this after cancellation and recovery invalidation. */
export function protectedRefetchInterval() {
	return getBrowserSessionRecovery()?.getSnapshot().blocked ? false : 30_000;
}
