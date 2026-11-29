import "@beignet/core/server-only";

import { dehydrate, type QueryClient } from "@tanstack/react-query";
import type { AppContext } from "@/app-context";
import { makeQueryClient } from "@/client";
import { getCanvasNavigationQueryOptions } from "@/features/canvases/client/queries";
import { getCanvasNavigationUseCase } from "@/features/canvases/use-cases";
import {
	getPageNavigationQueryOptions,
	listPagesQueryOptions,
} from "@/features/pages/client/queries";
import {
	getPageNavigationUseCase,
	listPagesUseCase,
} from "@/features/pages/use-cases";

type UseCase<TInput, TOutput> = {
	run(args: { ctx: AppContext; input: TInput }): Promise<TOutput>;
};

function prefetchUseCase<TInput, TOutput>(
	queryClient: QueryClient,
	options: { queryKey: readonly unknown[] },
	useCase: UseCase<TInput, TOutput>,
	ctx: AppContext,
	input: TInput,
) {
	return queryClient.prefetchQuery({
		queryKey: options.queryKey,
		queryFn: () => useCase.run({ ctx, input }),
	});
}

/**
 * The sidebar shows the page tree, favorites, and recent items on every
 * authenticated route. Loading them during the server render puts them in the
 * initial HTML instead of behind hydration and three more API round trips.
 *
 * Only the verified active workspace is loaded. A route for another workspace
 * stays gated until the client activates it and refreshes this layout.
 */
export async function dehydrateWorkspaceShell(
	ctx: AppContext,
	workspaceId: string | null,
) {
	const queryClient = makeQueryClient();
	if (workspaceId && ctx.membership) {
		const input = { workspaceId };
		await Promise.all([
			prefetchUseCase(
				queryClient,
				listPagesQueryOptions(workspaceId),
				listPagesUseCase,
				ctx,
				input,
			),
			prefetchUseCase(
				queryClient,
				getPageNavigationQueryOptions(workspaceId),
				getPageNavigationUseCase,
				ctx,
				input,
			),
			prefetchUseCase(
				queryClient,
				getCanvasNavigationQueryOptions(workspaceId),
				getCanvasNavigationUseCase,
				ctx,
				input,
			),
		]);
	}
	return dehydrate(queryClient);
}
