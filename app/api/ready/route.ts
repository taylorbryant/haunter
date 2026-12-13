import "@/server/startup-origin";
import { createHealthRoute } from "@beignet/next";
import { env } from "@/lib/env";
import { getServer } from "@/server";
import { timeFirstRequest } from "@/server/first-request";

const health = createHealthRoute(
	getServer,
	{
		checks: {
			database: (ports) => ports.db.checkHealth(),
		},
		timeoutMs: 2000,
	},
	env.NODE_ENV,
);

export const GET = timeFirstRequest("ready", health.GET);
