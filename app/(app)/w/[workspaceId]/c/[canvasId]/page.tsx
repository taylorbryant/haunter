import { isAppError } from "@beignet/core/errors";
import { notFound } from "next/navigation";
import { CanvasIdInputSchema } from "@/features/canvases/schemas";
import { dehydrate, HydrationBoundary } from "@tanstack/react-query";
import { makeQueryClient } from "@/client";
import { getCanvasMetadataQueryOptions } from "@/features/canvases/client/queries";
import { StandaloneCanvas } from "@/features/canvases/components/standalone-canvas";
import { getCanvasMetadataUseCase } from "@/features/canvases/use-cases";
import {
	getAppRequestContext,
	serverUseCaseQueryOptions,
} from "@/lib/server-react-query";

export const metadata = { title: "Canvas · Haunter" };

export default async function StandaloneCanvasPage({
	params,
}: {
	params: Promise<{ canvasId: string; workspaceId: string }>;
}) {
	const [{ canvasId, workspaceId }, ctx] = await Promise.all([
		params,
		getAppRequestContext(),
	]);
	if (!CanvasIdInputSchema.safeParse({ id: canvasId }).success) notFound();
	const queryClient = makeQueryClient();

	if (ctx.tenant?.id === workspaceId) {
		try {
			const canvas = await queryClient.fetchQuery(
				serverUseCaseQueryOptions(
					getCanvasMetadataQueryOptions(canvasId),
					getCanvasMetadataUseCase,
					ctx,
					{ id: canvasId },
				),
			);

			if (canvas.workspaceId !== workspaceId) notFound();
		} catch (error) {
			if (
				isAppError(error) &&
				(error.code === "CANVAS_NOT_FOUND" || error.code === "FORBIDDEN")
			)
				notFound();
			throw error;
		}
	}
	return (
		<HydrationBoundary state={dehydrate(queryClient)}>
			<StandaloneCanvas canvasId={canvasId} workspaceId={workspaceId} />
		</HydrationBoundary>
	);
}
