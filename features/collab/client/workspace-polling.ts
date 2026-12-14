import type { QueryClient } from "@tanstack/react-query";

type Channels = { changes: boolean; favorites: boolean; inbox: boolean };
type Subscription = Channels & { userId: string; workspaceId: string };

// A web or embedded QueryClient may briefly own overlapping subscriptions.
const stores = new WeakMap<QueryClient, ReturnType<typeof createStore>>();

function createStore() {
	const subscriptions = new Set<Subscription>();
	const listeners = new Set<() => void>();
	function notify() {
		for (const listener of listeners) listener();
	}
	return {
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		inboxReady(userId: string | undefined) {
			for (const sub of subscriptions)
				if (sub.userId === userId && sub.inbox) return true;
			return false;
		},
		ready(
			userId: string | undefined,
			workspaceId: string | undefined,
			favorites: boolean,
		) {
			for (const sub of subscriptions) {
				if (
					sub.workspaceId === workspaceId &&
					sub.userId === userId &&
					sub.changes &&
					(!favorites || sub.favorites)
				)
					return true;
			}
			return false;
		},
		track(userId: string, workspaceId: string) {
			const sub = {
				userId,
				workspaceId,
				changes: false,
				favorites: false,
				inbox: false,
			};
			subscriptions.add(sub);
			return {
				set(channel: keyof Channels, ready: boolean) {
					if (sub[channel] === ready || !subscriptions.has(sub)) return;
					sub[channel] = ready;
					notify();
				},
				close() {
					if (
						subscriptions.delete(sub) &&
						(sub.changes || sub.favorites || sub.inbox)
					)
						notify();
				},
			};
		},
	};
}

export function workspacePollingStore(client: QueryClient) {
	let store = stores.get(client);
	if (!store) {
		store = createStore();
		stores.set(client, store);
	}
	return store;
}
