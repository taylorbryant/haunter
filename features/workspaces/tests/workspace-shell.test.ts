import { expect, test } from "bun:test";
import {
	dehydrateWorkspaceNavigation,
	dehydrateWorkspaceShell,
} from "@/app/(app)/_shell-data";
import { rq } from "@/client";
import { getCanvasNavigation } from "@/features/canvases/contracts";
import { documentFixture } from "@/features/documents/tests/helpers";
import { getPageNavigation, listPages } from "@/features/pages/contracts";

function queryKeys(state: { queries: { queryKey: unknown }[] }) {
	return state.queries.map((query) => JSON.stringify(query.queryKey));
}

test("the app layout dehydrates the sidebar queries for the verified workspace", async () => {
	const f = await documentFixture();
	try {
		const state = await dehydrateWorkspaceShell(f.ctx, f.workspaceId);
		const path = { workspaceId: f.workspaceId };
		expect(queryKeys(state)).toEqual(
			expect.arrayContaining([
				JSON.stringify(rq(listPages).key({ path })),
				JSON.stringify(rq(getPageNavigation).key({ path })),
				JSON.stringify(rq(getCanvasNavigation).key({ path })),
			]),
		);
		const pages = state.queries.find(
			(query) =>
				JSON.stringify(query.queryKey) ===
				JSON.stringify(rq(listPages).key({ path })),
		)?.state.data as { items: { id: string }[] };
		expect(pages.items.map((page) => page.id)).toEqual([f.page.id]);
	} finally {
		await f.database.close();
	}
});

test("the sidebar prefetch stays empty without a verified membership or workspace", async () => {
	const f = await documentFixture();
	try {
		expect(
			(
				await dehydrateWorkspaceShell(
					{ ...f.ctx, membership: undefined },
					f.workspaceId,
				)
			).queries,
		).toEqual([]);
		expect((await dehydrateWorkspaceShell(f.ctx, null)).queries).toEqual([]);
		expect(
			(await dehydrateWorkspaceShell(f.ctx, "another-workspace")).queries,
		).toEqual([]);
	} finally {
		await f.database.close();
	}
});

test("Home navigation resolves while the sidebar page list is pending", async () => {
	const f = await documentFixture();
	const release = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	const pages = f.ctx.ports.pages;
	const ctx = {
		...f.ctx,
		ports: {
			...f.ctx.ports,
			pages: {
				...pages,
				async listMetaByWorkspace(
					scope: Parameters<typeof pages.listMetaByWorkspace>[0],
				) {
					started.resolve();
					await release.promise;
					return pages.listMetaByWorkspace(scope);
				},
			},
		},
	};
	const sidebar = dehydrateWorkspaceShell(ctx, f.workspaceId);
	try {
		await started.promise;
		const state = await dehydrateWorkspaceNavigation(ctx, f.workspaceId);
		const path = { workspaceId: f.workspaceId };
		expect(queryKeys(state).sort()).toEqual(
			[
				JSON.stringify(rq(getPageNavigation).key({ path })),
				JSON.stringify(rq(getCanvasNavigation).key({ path })),
			].sort(),
		);
	} finally {
		release.resolve();
		await sidebar;
		await f.database.close();
	}
});
