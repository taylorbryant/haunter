import { assign, fromPromise, type SnapshotFrom, setup } from "xstate";

export type VerifiedSession = {
	userId: string;
	workspaceId: string | null;
	role: string | null;
};

export type VerifySession = (
	signal: AbortSignal,
	recover: boolean,
) => Promise<VerifiedSession | null>;

export class WorkspaceAccessError extends Error {}
export class WorkspaceSelectionError extends Error {}

const presentation = {
	active: { status: "authenticated", message: null },
	checking: { status: "checking", message: null },
	expired: { status: "expired", message: null },
	accountChanged: {
		status: "account-changed",
		message:
			"Another account is signed in. Sign in to the original account to recover your draft.",
	},
	accessLost: {
		status: "access-lost",
		message:
			"Your workspace access changed. Download your draft or contact a workspace owner.",
	},
	verificationFailed: {
		status: "error",
		message:
			"Your connection could not be checked. Your draft is still here. Try again when you are online.",
	},
	manualRetryRequired: {
		status: "error",
		message:
			"Your session could not resume saving. Check your sign-in to try again.",
	},
} as const;
const presentationEntries = Object.entries(presentation);

export type SessionStatus =
	(typeof presentation)[keyof typeof presentation]["status"];
type ContentAccess = "available" | "read-only" | "hidden";
type Membership = Pick<VerifiedSession, "workspaceId" | "role">;
export type SessionSnapshot = Membership & {
	status: SessionStatus;
	blocked: boolean;
	contentAccess: ContentAccess;
	message: string | null;
};

// Each attempt has one promise shared by callers, including a background check
// that needs a second request to restore the selected workspace.
export function createSessionCheck() {
	let resolve!: (value: boolean | PromiseLike<boolean>) => void;
	const result = new Promise<boolean>((done) => {
		resolve = done;
	});
	return { result, resolve };
}
type SessionCheck = ReturnType<typeof createSessionCheck>;

type SessionEvent =
	| { type: "CHECK"; explicit: boolean; request: SessionCheck }
	| { type: "RECHECK"; request: SessionCheck }
	| { type: "UNAUTHORIZED"; epoch: number }
	| { type: "INVALIDATE" };

type SessionInput = {
	userId: string;
	verify: VerifySession;
	membership: Membership;
};
const session = setup({
	types: {
		input: {} as SessionInput,
		context: {} as SessionInput & {
			contentAccess: ContentAccess;
			epoch: number;
			automaticRecoveryUsed: boolean;
			pending: SessionCheck | null;
		},
		events: {} as SessionEvent,
		tags: {} as keyof typeof presentation,
	},
	actors: {
		verify: fromPromise<
			VerifiedSession | null,
			{ verify: VerifySession; recover: boolean }
		>(async ({ signal, input }) => {
			// Publish the gate and pause drafts before starting verification.
			await Promise.resolve();
			signal.throwIfAborted();
			return input.verify(
				AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
				input.recover,
			);
		}),
	},
	actions: {
		beginCheck: assign({
			pending: ({ event }) =>
				"request" in event ? event.request : createSessionCheck(),
		}),
		clearCheck: assign({ pending: null }),
		succeed: ({ context }) => context.pending?.resolve(true),
		fail: ({ context }) => context.pending?.resolve(false),
		advanceEpoch: assign({ epoch: ({ context }) => context.epoch + 1 }),
		resetAutomaticRetry: assign({ automaticRecoveryUsed: false }),
		useAutomaticRetry: assign({ automaticRecoveryUsed: true }),
		hideContent: assign({ contentAccess: "hidden" }),
		restrictContent: assign({
			contentAccess: ({ context }) =>
				context.contentAccess === "hidden" ? "hidden" : "read-only",
		}),
	},
});

// Every verification uses the same identity and access checks. Exiting this
// state stops the invocation, so late results cannot change the session.
function verification(recover: boolean) {
	return session.createStateConfig({
		invoke: {
			src: "verify",
			input: ({ context }) => ({ verify: context.verify, recover }),
			onDone: [
				{
					guard: ({ context, event }) =>
						event.output?.userId === context.userId,
					target: "#session.active.idle",
					actions: [
						assign(({ event }) => ({
							membership: {
								workspaceId: event.output?.workspaceId ?? null,
								role: event.output?.role ?? null,
							},
							contentAccess: "available" as const,
						})),
						"succeed",
					],
				},
				{
					guard: ({ event }) => event.output === null,
					target: "#session.paused.expired",
					actions: ["advanceEpoch", "fail"],
				},
				{
					target: "#session.paused.accountChanged",
					actions: ["advanceEpoch", "hideContent", "fail"],
				},
			],
			onError: [
				{
					guard: ({ event }) =>
						!recover && event.error instanceof WorkspaceSelectionError,
					target: "#session.paused.checking.verifying",
					// The original callers await the follow-up membership check.
					actions: ["advanceEpoch", "resetAutomaticRetry"],
				},
				{
					guard: ({ event }) => event.error instanceof WorkspaceAccessError,
					target: "#session.paused.accessLost",
					actions: ["advanceEpoch", "restrictContent", "fail"],
				},
				{
					target: recover
						? "#session.paused.verificationFailed"
						: "#session.active.idle",
					actions: "fail",
				},
			],
		},
		on: { INVALIDATE: { target: "idle", actions: ["advanceEpoch", "fail"] } },
	});
}

// A passive check of an expired session keeps the sign-in prompt visible.
// An explicit recheck instead presents "checking" and replaces any old check.
function pausedPhase(
	phase: Exclude<keyof typeof presentation, "active">,
	allowPassiveCheck = false,
) {
	return session.createStateConfig({
		tags: phase,
		initial: "idle",
		states: {
			idle: {
				entry: "clearCheck",
				on: {
					CHECK: {
						guard: ({ event }) => allowPassiveCheck || event.explicit,
						target: "verifying",
						actions: "beginCheck",
					},
				},
			},
			verifying: verification(true),
		},
	});
}

export const sessionRecoveryMachine = session.createMachine({
	id: "session",
	initial: "active",
	context: ({ input }) => ({
		...input,
		pending: null,
		contentAccess: "available",
		epoch: 0,
		automaticRecoveryUsed: false,
	}),
	on: {
		CHECK: {
			actions: ({ context, event }) =>
				event.request.resolve(context.pending?.result ?? false),
		},
		RECHECK: {
			target: ".paused.checking.verifying",
			reenter: true,
			actions: ["fail", "advanceEpoch", "resetAutomaticRetry", "beginCheck"],
		},
		INVALIDATE: { actions: "advanceEpoch" },
	},
	states: {
		active: {
			tags: "active",
			initial: "idle",
			on: {
				UNAUTHORIZED: [
					{
						guard: ({ context, event }) =>
							event.epoch === context.epoch && !context.automaticRecoveryUsed,
						target: "#session.paused.checking.verifying",
						actions: [
							"fail",
							"advanceEpoch",
							"useAutomaticRetry",
							"beginCheck",
						],
					},
					{
						guard: ({ context, event }) => event.epoch === context.epoch,
						target: "#session.paused.manualRetryRequired",
						actions: ["advanceEpoch", "fail"],
					},
				],
			},
			states: {
				idle: {
					entry: "clearCheck",
					on: {
						CHECK: { target: "checkingInBackground", actions: "beginCheck" },
					},
				},
				checkingInBackground: verification(false),
			},
		},
		paused: {
			initial: "checking",
			states: {
				checking: pausedPhase("checking", true),
				expired: pausedPhase("expired", true),
				accountChanged: pausedPhase("accountChanged"),
				accessLost: pausedPhase("accessLost"),
				verificationFailed: pausedPhase("verificationFailed"),
				manualRetryRequired: pausedPhase("manualRetryRequired"),
			},
		},
	},
});

export function sessionSnapshot(
	state: SnapshotFrom<typeof sessionRecoveryMachine>,
): SessionSnapshot {
	// Each access phase has one presentation tag, shared by its idle and verifying children.
	const match = presentationEntries.find(([phase]) => state.tags.has(phase));
	if (!match) throw new Error("Missing session recovery presentation");
	return {
		...match[1],
		...state.context.membership,
		blocked: state.matches("paused"),
		contentAccess: state.context.contentAccess,
	};
}
