"use client";

import type { DehydratedState } from "@tanstack/react-query";
import { WorkspaceShellHydration } from "@/components/workspace-shell-hydration";
import { HouseIcon, ListTodoIcon, ShapesIcon, Trash2Icon } from "lucide-react";
import { type ComponentProps, type ReactNode, Suspense } from "react";
import {
	WorkspaceLink,
	useWorkspacePathname,
} from "@/client/workspace-navigation";
import { SearchCommand } from "@/components/search-command";
import { KeyboardShortcutsCommand } from "@/components/command-palette/keyboard-shortcuts";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSkeleton,
	SidebarRail,
	useSidebar,
} from "@/components/ui/sidebar";
import { FavoriteItems } from "@/features/pages/components/favorite-pages";
import { PageTree } from "@/features/pages/components/page-tree";

const destinations = {
	home: { label: "Home", Icon: HouseIcon },
	tasks: { label: "Tasks", Icon: ListTodoIcon },
	canvases: { label: "Canvases", Icon: ShapesIcon },
	trash: { label: "Trash", Icon: Trash2Icon },
};

/** Shared workspace chrome. Each host supplies its available account controls. */
export function WorkspaceSidebar({
	workspaceId,
	shellState,
	prefetchDestination,
	workspaceSwitcher,
	headerActions,
	utilityActions,
	footer,
	showTasks = true,
	preferShiftShortcut = false,
	pageTreeProps,
	className,
}: {
	workspaceId: string | null;
	shellState?: Promise<DehydratedState>;
	prefetchDestination?: (href: string) => void;
	workspaceSwitcher: ReactNode;
	headerActions?: ReactNode;
	utilityActions?: ReactNode;
	footer: ReactNode;
	showTasks?: boolean;
	preferShiftShortcut?: boolean;
	pageTreeProps?: Omit<ComponentProps<typeof PageTree>, "workspaceId">;
	className?: string;
}) {
	return (
		<>
			<a
				href="#workspace-content"
				className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-background focus:px-4 focus:py-3 focus:ring-2 focus:ring-ring"
			>
				Skip to content
			</a>
			<KeyboardShortcutsCommand />
			<SearchCommand preferShiftShortcut={preferShiftShortcut}>
				{(trigger) => (
					<Sidebar
						className={className}
						role="navigation"
						aria-label="Workspace"
					>
						<SidebarHeader>
							<div className="flex items-center justify-between gap-2 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:items-start">
								<div className="min-w-0 flex-1 group-data-[collapsible=icon]:w-full group-data-[collapsible=icon]:flex-none">
									{workspaceSwitcher}
								</div>
								{headerActions ? (
									<SidebarMenu className="w-fit shrink-0 group-data-[collapsible=icon]:w-full">
										{headerActions}
									</SidebarMenu>
								) : null}
							</div>

							<SidebarMenu className="gap-0.5">
								{trigger}
								<WorkspaceNavItem workspaceId={workspaceId} section="home" />
								{showTasks ? (
									<WorkspaceNavItem
										workspaceId={workspaceId}
										section="tasks"
										prefetch={prefetchDestination}
									/>
								) : null}
								<WorkspaceNavItem
									workspaceId={workspaceId}
									section="canvases"
									prefetch={prefetchDestination}
								/>
							</SidebarMenu>
						</SidebarHeader>
						<SidebarContent>
							{workspaceId ? (
								<Suspense fallback={<PageTreeFallback />}>
									<WorkspaceShellHydration state={shellState}>
										<FavoriteItems workspaceId={workspaceId} />
										<PageTree {...pageTreeProps} workspaceId={workspaceId} />
									</WorkspaceShellHydration>
								</Suspense>
							) : null}
							{workspaceId || utilityActions ? (
								<SidebarGroup className="mt-auto">
									<SidebarGroupContent>
										<SidebarMenu>
											{utilityActions}
											{workspaceId ? (
												<WorkspaceNavItem
													workspaceId={workspaceId}
													section="trash"
													prefetch={prefetchDestination}
												/>
											) : null}
										</SidebarMenu>
									</SidebarGroupContent>
								</SidebarGroup>
							) : null}
						</SidebarContent>
						<SidebarFooter>{footer}</SidebarFooter>
						<SidebarRail />
					</Sidebar>
				)}
			</SearchCommand>
		</>
	);
}

function WorkspaceNavItem({
	workspaceId,
	section,
	prefetch,
	className,
}: {
	workspaceId: string | null;
	section: keyof typeof destinations;
	prefetch?: (href: string) => void;
	className?: string;
}) {
	const pathname = useWorkspacePathname();
	const { isMobile, setOpenMobile } = useSidebar();
	const { label, Icon } = destinations[section];
	const root = workspaceId ? `/w/${encodeURIComponent(workspaceId)}` : null;
	const href = root ? `${root}/${section}` : "/";
	function warmDestination() {
		if (root && (pathname !== href || window.location.search)) prefetch?.(href);
	}
	return (
		<SidebarMenuItem className={className}>
			<SidebarMenuButton
				render={
					<WorkspaceLink
						href={href}
						aria-current={root && pathname === href ? "page" : undefined}
						onPointerEnter={warmDestination}
						onFocus={warmDestination}
						onClick={() => {
							if (isMobile) setOpenMobile(false);
						}}
					/>
				}
				isActive={
					root !== null &&
					(pathname === href ||
						(section === "canvases" && pathname.startsWith(`${root}/c/`)))
				}
				tooltip={label}
			>
				<Icon />
				<span>{label}</span>
			</SidebarMenuButton>
		</SidebarMenuItem>
	);
}

const PAGE_TREE_FALLBACK_ROWS = ["a", "b", "c", "d"];

function PageTreeFallback() {
	return (
		<SidebarGroup>
			<SidebarGroupLabel>Pages</SidebarGroupLabel>
			<SidebarGroupContent>
				<div aria-busy="true" aria-live="polite" className="py-1">
					<span className="sr-only">Loading pages</span>
					{PAGE_TREE_FALLBACK_ROWS.map((id) => (
						<SidebarMenuSkeleton
							key={id}
							showIcon
							className="opacity-70"
							aria-hidden="true"
						/>
					))}
				</div>
			</SidebarGroupContent>
		</SidebarGroup>
	);
}
