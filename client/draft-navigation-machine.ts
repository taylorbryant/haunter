import { assign, createActor, fromPromise, setup } from "xstate";
import { draftRegistry } from "./draft-registry";

type NavigationRequest = {
	userId?: string;
	finish(allowed: boolean): boolean;
};

type Pending = {
	destination: NavigationRequest | null;
	refresh: NavigationRequest | null;
};

const noPendingRequests: Pending = { destination: null, refresh: null };

// Link clicks and router commands in this tab share one pending destination.
// A refresh requested after that destination belongs to the same navigation.
const machine = setup({
	types: {
		context: {} as Pending,
		events: {} as
			| { type: "NAVIGATE"; request: NavigationRequest }
			| { type: "REFRESH"; request: NavigationRequest }
			| { type: "CANCEL" },
	},
	actors: {
		flushLocal: fromPromise<boolean, string | undefined>(({ input: userId }) =>
			draftRegistry.flushLocal(userId),
		),
	},
	actions: {
		cancelPending: ({ context }) => {
			context.destination?.finish(false);
			context.refresh?.finish(false);
		},
		proceed: ({ context, self }) => {
			const { destination, refresh } = context;
			if (!destination) {
				refresh?.finish(true);
			} else if (destination.finish(true)) {
				// A link can flush one user. Check all drafts for the follow-up refresh.
				if (refresh) self.send({ type: "REFRESH", request: refresh });
			} else {
				refresh?.finish(false);
			}
		},
	},
}).createMachine({
	id: "draftNavigation",
	initial: "idle",
	context: noPendingRequests,
	on: {
		NAVIGATE: {
			target: ".checking",
			actions: [
				"cancelPending",
				assign({ destination: ({ event }) => event.request, refresh: null }),
			],
		},
	},
	states: {
		idle: {
			entry: assign(noPendingRequests),
			on: {
				REFRESH: {
					target: "checking",
					actions: assign({ refresh: ({ event }) => event.request }),
				},
			},
		},
		checking: {
			always: [
				{
					guard: ({ context }) =>
						draftRegistry.hasVolatileChanges(context.destination?.userId),
					target: "saving",
				},
				{ target: "idle", actions: "proceed" },
			],
		},
		saving: {
			on: {
				CANCEL: { target: "idle", actions: "cancelPending" },
				REFRESH: {
					actions: [
						({ context }) => context.refresh?.finish(false),
						assign({ refresh: ({ event }) => event.request }),
					],
				},
			},
			invoke: {
				src: "flushLocal",
				input: ({ context }) => context.destination?.userId,
				onDone: [
					{
						guard: ({ event }) => event.output,
						target: "idle",
						actions: "proceed",
					},
					{ target: "idle", actions: "cancelPending" },
				],
				onError: { target: "idle", actions: "cancelPending" },
			},
		},
	},
});

const navigation = createActor(machine).start();

export function cancelPendingDraftNavigation() {
	navigation.send({ type: "CANCEL" });
}

function requestAfterLocalSave(
	type: "NAVIGATE" | "REFRESH",
	run: () => void,
	userId?: string,
): Promise<boolean> {
	return new Promise((resolve, reject) => {
		function finish(allowed: boolean) {
			try {
				// Another edit may land between a completed flush and this callback.
				const safe = allowed && !draftRegistry.hasVolatileChanges(userId);
				if (safe) run();
				resolve(safe);
				return safe;
			} catch (error) {
				reject(error);
				return false;
			}
		}
		navigation.send({ type, request: { userId, finish } });
	});
}

/** Navigate after local durability. A superseded or failed request resolves false. */
export function navigateWithDrafts(navigate: () => void, userId?: string) {
	return requestAfterLocalSave("NAVIGATE", navigate, userId);
}

export function refreshWithDrafts(refresh: () => void) {
	return requestAfterLocalSave("REFRESH", refresh);
}
