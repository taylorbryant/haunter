import "@beignet/core/server-only";

import {
	dehydrate,
	type QueryClient,
	type QueryKey,
} from "@tanstack/react-query";
import { cache } from "react";
import type { AppContext } from "@/app-context";
import { makeQueryClient, rq } from "@/client";
import { getCanvasNavigation } from "@/features/canvases/contracts";
import { getCanvasNavigationUseCase } from "@/features/canvases/use-cases";
import { getPageNavigation, listPages } from "@/features/pages/contracts";
import {
	getPageNavigationUseCase,
	listPagesUseCase,
} from "@/features/pages/use-cases";

type UseCase<TInput, TOutput> = {
	run(args: { ctx: AppContext; input: TInput }): Promise<TOutput>;
};

// Contract keys match the browser cache without importing the editor into the layout.
function prefetchUseCase<TInput, TOutput>(
	queryClient: QueryClient,
	queryKey: QueryKey,
	useCase: UseCase<TInput, TOutput>,
	ctx: AppContext,
	input: TInput,
) {
	return queryClient.prefetchQuery({
		queryKey,
		queryFn: () => useCase.run({ ctx, input }),
	});
}

// Home and the sidebar render independently, but share these two reads per request.
export const dehydrateWorkspaceNavigation = cache(
	async (ctx: AppContext, workspaceId: string | null) => {
		const queryClient = makeQueryClient();
		if (workspaceId && ctx.membership && ctx.tenant?.id === workspaceId) {
			const input = { workspaceId };
			await Promise.all([
				prefetchUseCase(
					queryClient,
					rq(getPageNavigation).key({ path: input }),
					getPageNavigationUseCase,
					ctx,
					input,
				),
				prefetchUseCase(
					queryClient,
					rq(getCanvasNavigation).key({ path: input }),
					getCanvasNavigationUseCase,
					ctx,
					input,
				),
			]);
		}
		return dehydrate(queryClient);
	},
);

export async function dehydrateWorkspaceShell(
	ctx: AppContext,
	workspaceId: string | null,
) {
	const tree = makeQueryClient();
	const [navigation] = await Promise.all([
		dehydrateWorkspaceNavigation(ctx, workspaceId),
		workspaceId && ctx.membership && ctx.tenant?.id === workspaceId
			? prefetchUseCase(
					tree,
					rq(listPages).key({ path: { workspaceId } }),
					listPagesUseCase,
					ctx,
					{ workspaceId },
				)
			: undefined,
	]);
	return {
		...navigation,
		queries: [...navigation.queries, ...dehydrate(tree).queries],
	};
}
