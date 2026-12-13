import "@beignet/core/server-only";
import { routeAuth } from "@/lib/route-auth";
import { defineRouteGroup } from "@/lib/routes";
import { recordWorkspaceSample } from "./contracts";
import { recordWorkspaceSampleUseCase } from "./use-cases";

export const performanceRoutes = defineRouteGroup({
	name: "performance",
	hooks: [routeAuth.required()],
	routes: [
		{ contract: recordWorkspaceSample, useCase: recordWorkspaceSampleUseCase },
	],
});
