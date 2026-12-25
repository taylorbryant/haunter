"use client";

import { useQuery } from "@tanstack/react-query";
import { useCreateDialog } from "@/components/create-dialog-provider";
import { useCanEditWorkspace } from "@/features/members/client/use-workspace-role";
import { FilePlusIcon } from "lucide-react";
import { FileTextIcon, ShapesIcon } from "lucide-react";
import { CanvasLink } from "@/features/canvases/components/canvas-link";
import { PageLink } from "@/features/pages/components/page-link";
import { useState } from "react";
import { useDeviceTime } from "@/components/device-time-provider";
import { Button } from "@/components/ui/button";
import { QueryError } from "@/components/query-error";
import {
	WorkspaceScreen,
	WorkspaceScreenHeader,
} from "@/components/workspace-screen";
import { HomeNavigationSkeleton, HomeTasksSkeleton } from "./home-skeleton";
import { Skeleton } from "@/components/ui/skeleton";
import { useCanvasNavigationOptions } from "@/features/canvases/client/use-canvas-list-options";
import {
	distinctRecentItems,
	formatHomeDate,
	getHomeUpcomingRange,
	HOME_PAGE_LIST_LIMIT,
	type HomeNavigationItem,
	mergeHomeNavigationItems,
} from "@/features/home/lib/home";
import { usePageNavigationOptions } from "@/features/pages/client/use-page-list-options";
import { formatViewedAt } from "@/features/pages/lib/format-viewed-at";
import { TaskList } from "@/features/tasks/components/task-list";

function HomeNavigationList({
	items,
	workspaceId,
	now,
	showViewedAt = false,
}: {
	items: HomeNavigationItem[];
	workspaceId: string;
	now: number;
	showViewedAt?: boolean;
}) {
	return (
		<ul className="flex list-none flex-col divide-y">
			{items.map((item) => {
				const ItemLink = item.kind === "page" ? PageLink : CanvasLink;
				return (
					<li key={`${item.kind}:${item.id}`} className="text-base sm:text-sm">
						<ItemLink
							href={
								item.kind === "page"
									? `/w/${workspaceId}/p/${item.id}`
									: `/w/${workspaceId}/c/${item.id}`
							}
							className="keyboard-focus-ring flex min-w-0 items-center gap-3 -mx-2 rounded-md px-2 py-2 hover:bg-accent hover:text-accent-foreground [--keyboard-focus-ring-size:2px]"
						>
							<div className="flex size-5 shrink-0 items-center justify-center">
								{item.icon ??
									(item.kind === "canvas" ? (
										<ShapesIcon
											className="size-4 shrink-0 text-muted-foreground"
											aria-hidden="true"
										/>
									) : (
										<FileTextIcon
											className="size-4 shrink-0 text-muted-foreground"
											aria-hidden="true"
										/>
									))}
							</div>
							<p className="min-w-0 flex-1 truncate">
								{item.title || "Untitled"}
							</p>
							{showViewedAt && item.lastViewedAt ? (
								<p className="shrink-0 text-muted-foreground">
									{formatViewedAt(item.lastViewedAt, now)}
								</p>
							) : null}
						</ItemLink>
					</li>
				);
			})}
		</ul>
	);
}

export function HomeView({ workspaceId }: { workspaceId: string }) {
	const deviceTime = useDeviceTime();
	const { openCreatePage } = useCreateDialog();
	const canEdit = useCanEditWorkspace();
	const [showAllFavorites, setShowAllFavorites] = useState(false);
	const pageNavigationQuery = useQuery(usePageNavigationOptions(workspaceId));
	const canvasNavigationQuery = useQuery(
		useCanvasNavigationOptions(workspaceId),
	);
	const upcomingRange = deviceTime.ready
		? getHomeUpcomingRange(deviceTime.today)
		: null;
	const favorites = mergeHomeNavigationItems(
		pageNavigationQuery.data?.favorites ?? [],
		canvasNavigationQuery.data?.favorites ?? [],
		"favoritedAt",
	);
	const visibleFavorites = showAllFavorites
		? favorites
		: favorites.slice(0, HOME_PAGE_LIST_LIMIT);
	const recentItems = distinctRecentItems(
		favorites,
		mergeHomeNavigationItems(
			pageNavigationQuery.data?.recents ?? [],
			canvasNavigationQuery.data?.recents ?? [],
			"lastViewedAt",
		),
	);
	const navigationPending =
		!pageNavigationQuery.data &&
		!canvasNavigationQuery.data &&
		(pageNavigationQuery.isPending || canvasNavigationQuery.isPending);
	const navigationError =
		!pageNavigationQuery.data &&
		!canvasNavigationQuery.data &&
		pageNavigationQuery.isError &&
		canvasNavigationQuery.isError;

	return (
		<WorkspaceScreen className="gap-8 sm:gap-10">
			<WorkspaceScreenHeader
				title="Home"
				actions={
					canEdit ? (
						<Button
							variant="outline"
							size="sm"
							className="min-h-10 sm:min-h-8"
							onClick={openCreatePage}
						>
							<FilePlusIcon />
							New page
						</Button>
					) : null
				}
				description={
					deviceTime.ready ? (
						<p>{formatHomeDate(deviceTime.today)}</p>
					) : (
						<Skeleton className="h-6 w-44" aria-label="Loading local date" />
					)
				}
			/>

			{deviceTime.ready && upcomingRange ? (
				<>
					<TaskList workspaceId={workspaceId} variant="today" />
					<TaskList
						workspaceId={workspaceId}
						variant="upcoming"
						upcomingStartDate={upcomingRange.start}
						upcomingEndDate={upcomingRange.end}
					/>
				</>
			) : (
				<HomeTasksSkeleton />
			)}

			{navigationPending ? (
				<HomeNavigationSkeleton />
			) : navigationError ? (
				<section
					className="flex flex-col gap-2 border-t pt-6"
					aria-labelledby="saved-items-heading"
				>
					<h2
						id="saved-items-heading"
						className="font-medium text-base sm:text-sm"
					>
						Workspace
					</h2>
					<QueryError
						message="Favorites and recent items could not be loaded."
						retrying={
							pageNavigationQuery.isFetching || canvasNavigationQuery.isFetching
						}
						onRetry={() =>
							void Promise.all([
								pageNavigationQuery.refetch(),
								canvasNavigationQuery.refetch(),
							])
						}
					/>
				</section>
			) : favorites.length > 0 || recentItems.length > 0 ? (
				<div className="flex flex-col gap-6 border-t pt-6">
					{favorites.length > 0 ? (
						<section aria-labelledby="favorite-items-heading">
							<h2
								id="favorite-items-heading"
								className="font-medium text-base sm:text-sm"
							>
								Favorites
							</h2>
							<div className="mt-2">
								<HomeNavigationList
									items={visibleFavorites}
									workspaceId={workspaceId}
									now={deviceTime.timestamp}
								/>
							</div>
							{favorites.length > HOME_PAGE_LIST_LIMIT ? (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="mt-2"
									onClick={() => setShowAllFavorites((current) => !current)}
								>
									{showAllFavorites ? "Show less" : "Show more"}
								</Button>
							) : null}
						</section>
					) : null}

					{recentItems.length > 0 ? (
						<section aria-labelledby="recent-items-heading">
							<h2
								id="recent-items-heading"
								className="font-medium text-base sm:text-sm"
							>
								Recently viewed
							</h2>
							<div className="mt-2">
								<HomeNavigationList
									items={recentItems}
									workspaceId={workspaceId}
									now={deviceTime.timestamp}
									showViewedAt
								/>
							</div>
						</section>
					) : null}
				</div>
			) : null}
		</WorkspaceScreen>
	);
}
