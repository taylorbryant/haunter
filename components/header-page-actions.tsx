"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	DownloadIcon,
	HistoryIcon,
	FileCode2Icon,
	MoreHorizontalIcon,
	Share2Icon,
	StarIcon,
	Trash2Icon,
} from "lucide-react";
import dynamic from "next/dynamic";
import { useWorkspacePathname as usePathname } from "@/client/workspace-navigation";
import { useDraftSafeRouter as useRouter } from "@/client/use-draft-safe-router";
import { useTheme } from "next-themes";
import { PageHistoryContext } from "@/components/header-save-indicator";
import { useContext, useEffect, useRef, useState } from "react";
import { reportUserError } from "@/client/error-feedback";
import { DestructiveConfirmationDialog } from "@/components/destructive-confirmation-dialog";
import { ResponsiveDialog } from "@/components/responsive-dialog";
import { Button } from "@/components/ui/button";
import {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
	DrawerTrigger,
} from "@/components/ui/drawer";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCanEditWorkspace } from "@/features/members/client/use-workspace-role";
import { HtmlExportError } from "@/features/pages/client/html-export-error";
import {
	getPageQueryOptions,
	listPagesQueryOptions,
} from "@/features/pages/client/queries";
import { usePageNavigationOptions } from "@/features/pages/client/use-page-list-options";
import { flushPendingPageSave } from "@/features/pages/client/save-state";
import { useCachedPage } from "@/features/pages/client/use-cached-page";
import {
	pageTrashDestination,
	pageTrashErrorMessage,
	usePageTrash,
} from "@/features/pages/client/use-page-trash";
import { usePageFavorite } from "@/features/pages/client/use-page-favorite";
import type { PageMeta } from "@/features/pages/schemas";
import { useWorkspaceRouteSync } from "@/features/workspaces/client/use-workspace-route-sync";
import { useIsMobile } from "@/hooks/use-mobile";

const SharePanel = dynamic(
	() =>
		import("@/features/shares/components/share-button").then(
			(mod) => mod.SharePanel,
		),
	{
		ssr: false,
		loading: () => <p className="text-muted-foreground text-sm">Loading...</p>,
	},
);

/** Page-scoped actions shared by the desktop menu and mobile drawer. */
export function HeaderPageActions({
	allowFavorites = true,
	beforeRemove,
	onRemoved,
}: {
	allowFavorites?: boolean;
	beforeRemove?: () => Promise<boolean>;
	onRemoved?: (pageIds: readonly string[]) => boolean;
}) {
	const pathname = usePathname();
	const router = useRouter();
	const queryClient = useQueryClient();
	const { resolvedTheme } = useTheme();
	const workspaceId = pathname.match(/^\/w\/([^/]+)/)?.[1] ?? null;
	const pageId = pathname.match(/\/p\/([^/]+)/)?.[1] ?? null;
	const { synced } = useWorkspaceRouteSync(workspaceId);
	const canEdit = useCanEditWorkspace();
	const isMobile = useIsMobile();
	const page = useCachedPage(pageId);
	const history = useContext(PageHistoryContext);
	const navigationQuery = useQuery({
		...usePageNavigationOptions(workspaceId ?? ""),
		enabled: Boolean(workspaceId && synced),
	});
	const favorite = usePageFavorite(workspaceId ?? "");
	const isFavorite = navigationQuery.data?.favorites.some(
		(item) => item.id === pageId,
	);
	const trash = usePageTrash();
	const [sharePageId, setSharePageId] = useState<string | null>(null);
	const [exporting, setExporting] = useState<"markdown" | "html" | null>(null);
	const [trashTarget, setTrashTarget] = useState<{
		pageId: string;
		workspaceId: string;
		title: string;
	} | null>(null);
	const [trashError, setTrashError] = useState<string | null>(null);
	const currentPathnameRef = useRef(pathname);
	currentPathnameRef.current = pathname;

	// Close page dialogs when the route changes.
	useEffect(() => {
		setSharePageId(null);
		setTrashTarget(null);
		setTrashError(null);
	}, [pageId, workspaceId]);

	if (!pageId || !workspaceId || !synced || !page) return null;

	const activePageId = pageId;
	const activeWorkspaceId = workspaceId;
	const trashPending = trash.isPending;

	async function exportPage(format: "markdown" | "html") {
		if (exporting) return;
		setExporting(format);
		const markdownExport =
			format === "markdown"
				? import("@/features/pages/client/markdown-files")
				: null;
		const htmlExport =
			format === "html" ? import("@/features/pages/client/html-files") : null;
		try {
			if (!(await flushPendingPageSave(activePageId))) {
				reportUserError("Save this page before exporting it.");
				return;
			}
			// Query the page captured when Export was clicked. The header persists
			// across route changes, so its live observer may now point at another page.
			const freshPageQuery = getPageQueryOptions(activePageId);
			// Do not reuse a background request that started before the flush; its
			// response can be a valid but stale snapshot of the exported page.
			const freshPageListQuery =
				format === "html" ? listPagesQueryOptions(activeWorkspaceId) : null;
			const cachedPageList = freshPageListQuery
				? queryClient.getQueryData<{ items: PageMeta[] }>(
						freshPageListQuery.queryKey,
					)
				: null;
			await Promise.all([
				queryClient.cancelQueries(
					{ queryKey: freshPageQuery.queryKey, exact: true },
					{ revert: false, silent: true },
				),
				freshPageListQuery
					? queryClient.cancelQueries(
							{ queryKey: freshPageListQuery.queryKey, exact: true },
							{ revert: false, silent: true },
						)
					: Promise.resolve(),
			]);
			const [refreshed, pageList] = await Promise.all([
				queryClient.fetchQuery({
					...freshPageQuery,
					staleTime: 0,
					meta: {
						...freshPageQuery.meta,
						errorMode: "silent",
					},
				}),
				freshPageListQuery
					? queryClient
							.fetchQuery({
								...freshPageListQuery,
								staleTime: 0,
								meta: {
									...freshPageListQuery.meta,
									errorMode: "silent",
								},
							})
							.catch(() => cachedPageList)
					: Promise.resolve(null),
			]);
			if (format === "markdown") {
				if (!markdownExport) throw new Error("Markdown export did not load");
				const { downloadPageMarkdown } = await markdownExport;
				downloadPageMarkdown(refreshed.title, refreshed.content);
			} else {
				if (!htmlExport) throw new Error("HTML export did not load");
				const { downloadPageHtml, pageHtmlSourceUrl } = await htmlExport;
				await downloadPageHtml({
					title: refreshed.title,
					icon: refreshed.icon,
					content: refreshed.content,
					resolvedTheme,
					sourceUrl: pageHtmlSourceUrl(
						window.location.origin,
						activeWorkspaceId,
						activePageId,
					),
					pageReferences: pageList?.items ?? [],
				});
			}
		} catch (error) {
			reportUserError(
				error instanceof HtmlExportError ? error.message : error,
				"The page could not be exported.",
			);
		} finally {
			setExporting(null);
		}
	}

	async function moveToTrash() {
		const target = trashTarget;
		if (trashPending || !target) return;
		setTrashError(null);
		try {
			const result = await trash.moveToTrash({
				workspaceId: target.workspaceId,
				pageId: target.pageId,
				beforeRemove,
				onRemoved: (pageIds) => {
					setTrashTarget(null);
					return onRemoved?.(pageIds) ?? false;
				},
			});
			if (!result || result.handled) return;
			const destination = pageTrashDestination(
				currentPathnameRef.current,
				target.workspaceId,
				result.pageIds,
			);
			if (destination) router.push(destination);
		} catch (error) {
			setTrashError(pageTrashErrorMessage(error));
		}
	}

	return (
		<>
			<Button
				variant="ghost"
				size="icon-sm"
				className="text-muted-foreground"
				aria-label={isFavorite ? "Remove from favorites" : "Add to favorites"}
				title={isFavorite ? "Remove from favorites" : "Add to favorites"}
				disabled={
					!allowFavorites ||
					!page ||
					!navigationQuery.data ||
					favorite.isPending
				}
				onClick={() => favorite.toggle(activePageId, !isFavorite)}
			>
				<StarIcon className={isFavorite ? "fill-current" : undefined} />
			</Button>

			{!canEdit ? null : isMobile ? (
				<Drawer showSwipeHandle>
					<DrawerTrigger
						render={
							<Button
								variant="ghost"
								size="icon-sm"
								className="text-muted-foreground"
								aria-label="Page actions"
							/>
						}
					>
						<MoreHorizontalIcon />
					</DrawerTrigger>
					<DrawerContent>
						<DrawerHeader>
							<DrawerTitle>Actions</DrawerTitle>
							<DrawerDescription className="sr-only">
								Page actions
							</DrawerDescription>
						</DrawerHeader>
						<div className="flex flex-col p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
							<DrawerClose
								render={
									<Button
										variant="ghost"
										className="h-11 justify-start"
										onClick={() => setSharePageId(activePageId)}
									/>
								}
							>
								<Share2Icon />
								Share
							</DrawerClose>
							{history && (
								<DrawerClose
									render={
										<Button
											variant="ghost"
											className="h-11 justify-start"
											onClick={() => history.setHistoryPageId(activePageId)}
										/>
									}
								>
									<HistoryIcon /> Version history
								</DrawerClose>
							)}
							<DrawerClose
								render={
									<Button
										variant="ghost"
										className="h-11 justify-start"
										disabled={exporting !== null}
										onClick={() => void exportPage("markdown")}
									/>
								}
							>
								<DownloadIcon />
								{exporting === "markdown" ? "Exporting…" : "Export Markdown"}
							</DrawerClose>
							<DrawerClose
								render={
									<Button
										variant="ghost"
										className="h-11 justify-start"
										disabled={exporting !== null}
										onClick={() => void exportPage("html")}
									/>
								}
							>
								<FileCode2Icon />
								{exporting === "html" ? "Exporting…" : "Export HTML"}
							</DrawerClose>
							<DrawerClose
								render={
									<Button
										variant="ghost"
										className="h-11 justify-start text-destructive hover:text-destructive"
										onClick={() => {
											setTrashError(null);
											setTrashTarget({
												pageId: activePageId,
												workspaceId: activeWorkspaceId,
												title: page?.title || "Untitled",
											});
										}}
									/>
								}
							>
								<Trash2Icon />
								Move to trash
							</DrawerClose>
						</div>
					</DrawerContent>
				</Drawer>
			) : (
				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<Button
								variant="ghost"
								size="icon-sm"
								className="text-muted-foreground"
								aria-label="Page actions"
							/>
						}
					>
						<MoreHorizontalIcon />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-48">
						<DropdownMenuGroup>
							<DropdownMenuItem onClick={() => setSharePageId(activePageId)}>
								<Share2Icon />
								Share
							</DropdownMenuItem>
							{history && (
								<DropdownMenuItem
									onClick={() => history.setHistoryPageId(activePageId)}
								>
									<HistoryIcon /> Version history
								</DropdownMenuItem>
							)}
							<DropdownMenuItem
								disabled={exporting !== null}
								onClick={() => void exportPage("markdown")}
							>
								<DownloadIcon />
								{exporting === "markdown" ? "Exporting…" : "Export Markdown"}
							</DropdownMenuItem>
							<DropdownMenuItem
								disabled={exporting !== null}
								onClick={() => void exportPage("html")}
							>
								<FileCode2Icon />
								{exporting === "html" ? "Exporting…" : "Export HTML"}
							</DropdownMenuItem>
							<DropdownMenuItem
								variant="destructive"
								onClick={() => {
									setTrashError(null);
									setTrashTarget({
										pageId: activePageId,
										workspaceId: activeWorkspaceId,
										title: page?.title || "Untitled",
									});
								}}
							>
								<Trash2Icon />
								Move to trash
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			)}

			{canEdit && sharePageId ? (
				<ResponsiveDialog
					open
					onOpenChange={(open) => {
						if (!open) setSharePageId(null);
					}}
					title="Share"
					description="Publish a read-only link to this page."
					className="sm:max-w-sm"
				>
					<SharePanel pageId={sharePageId} active />
				</ResponsiveDialog>
			) : null}

			{canEdit ? (
				<DestructiveConfirmationDialog
					open={trashTarget !== null}
					onOpenChange={(open) => {
						if (trashPending) return;
						if (!open) {
							setTrashTarget(null);
							setTrashError(null);
						}
					}}
					title="Move to trash?"
					description={`Move ${trashTarget?.title ?? "Untitled"} and any subpages to trash? You can restore them later from Trash.`}
					actionLabel="Move to trash"
					pendingLabel="Moving…"
					pending={trashPending}
					error={trashError}
					onConfirm={() => void moveToTrash()}
				/>
			) : null}
		</>
	);
}
