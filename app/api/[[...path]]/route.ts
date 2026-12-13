import "@/server/startup-origin";
import { createApiRoute } from "@beignet/next";
import { getServer } from "@/server";
import { timeFirstRequest } from "@/server/first-request";

// Include lazy server boot in the same sample as the first API dispatch.
const route = {
	api: timeFirstRequest("api", async (request: Request) => {
		const server = await getServer();
		return server.api(request);
	}),
};

export const { GET, HEAD, OPTIONS, PATCH, POST, PUT, DELETE } = createApiRoute(
	async () => route,
);
