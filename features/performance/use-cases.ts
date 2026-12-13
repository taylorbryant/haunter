import "@beignet/core/server-only";
import { requireUser } from "@/lib/auth";
import { useCase } from "@/lib/use-case";
import { RecordedSchema, WorkspaceSampleSchema } from "./schemas";

export const recordWorkspaceSampleUseCase = useCase
	.command("performance.recordWorkspaceSample")
	.input(WorkspaceSampleSchema)
	.output(RecordedSchema)
	.run(async ({ ctx, input }) => {
		requireUser(ctx);
		ctx.ports.logger.info("workspace.performance", { sample: input });
		return { recorded: true as const };
	});
