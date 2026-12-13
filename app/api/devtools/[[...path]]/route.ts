import { createDevtoolsRoute } from "@beignet/devtools";
import { env } from "@/lib/env";
import { ADMIN_ROLE } from "@/ports/auth";
import { getServer } from "@/server";

export const { GET, POST } = createDevtoolsRoute(
	async () => (await getServer()).ports.devtools,
	{
		basePath: "/api/devtools",
		enabled: env.DEVTOOLS_ENABLED,
		authorize: async (request) => {
			const { ports } = await getServer();
			const session = await ports.auth.getSession(request);
			return session?.user.role === ADMIN_ROLE;
		},
	},
);
