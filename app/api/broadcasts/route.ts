import "@/server/startup-origin";
import { createBroadcastRoute } from "@beignet/next";
import { withWorkspaceEventClock } from "@/features/collab/server/event-clock";
import { routeAuth } from "@/lib/route-auth";
import { getServer } from "@/server";
import {
	admitWorkspaceBroadcast,
	WORKSPACE_BROADCAST_LIFETIME_MS,
} from "@/server/broadcast-admission";
import { channels } from "@/server/broadcasts";
import { timeFirstRequest } from "@/server/first-request";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const route = createBroadcastRoute({
	server: getServer,
	channels,
	hooks: [routeAuth.required()],
	metadata: { rateLimit: { max: 10, windowSec: 60, scope: "user" } },
	maxLifetimeMs: WORKSPACE_BROADCAST_LIFETIME_MS,
	admit: admitWorkspaceBroadcast,
});

export const GET = timeFirstRequest("broadcasts", async (request: Request) => {
	return withWorkspaceEventClock(await route.GET(request));
});
