import "@beignet/core/server-only";
import type { BroadcastPort } from "@beignet/core/broadcasting/server";
import { createProvider } from "@beignet/core/providers";
import { createRedisLiveContext } from "@/infra/live-context/redis-live-context";
import { env } from "@/lib/env";
import { createWorkspaceEventStreamLeases } from "./workspace-stream-leases";

const unconfiguredBroadcast: BroadcastPort = {
	async publish() {},
	subscribe() {
		throw new Error("Workspace broadcasts are not configured");
	},
};

export const workspaceBroadcastProvider = createProvider()({
	name: "workspace-broadcasts",
	async setup({ ports }) {
		const broadcast = env.REDIS_BROADCAST_URL
			? (
					await import("@beignet/provider-broadcast-redis")
				).createRedisBroadcast({
					url: env.REDIS_BROADCAST_URL,
					prefix: env.REDIS_BROADCAST_PREFIX,
					instrumentation: ports,
				})
			: null;
		const redis =
			env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN
				? new (await import("@upstash/redis")).Redis({
						url: env.UPSTASH_REDIS_REST_URL,
						token: env.UPSTASH_REDIS_REST_TOKEN,
					})
				: null;
		return {
			ports: {
				liveContext: createRedisLiveContext({
					redis,
					prefix: env.UPSTASH_WORKSPACE_EVENT_PREFIX,
				}),
				broadcast: broadcast ?? unconfiguredBroadcast,
				workspaceEventStreamLeases: createWorkspaceEventStreamLeases({
					redis: broadcast ? redis : null,
					prefix: env.UPSTASH_WORKSPACE_EVENT_PREFIX,
				}),
			},
			// The direct adapter connects on publish/subscribe. Optional live updates
			// must not make Redis availability a prerequisite for booting the app.
			stop: () => broadcast?.close(),
		};
	},
});
