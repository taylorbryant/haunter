import { defineContractGroup } from "@beignet/core/contracts";
import { errors } from "@/features/shared/errors";
import { RecordedSchema, WorkspaceSampleSchema } from "./schemas";

export const recordWorkspaceSample = defineContractGroup()
	.namespace("performance")
	.meta({
		auth: "required",
		rateLimit: { max: 12, windowSec: 60, scope: "user" },
	})
	.post("/api/performance/workspace")
	.body(WorkspaceSampleSchema)
	.errors({ Unauthorized: errors.Unauthorized, Forbidden: errors.Forbidden })
	.responses({ 200: RecordedSchema });
