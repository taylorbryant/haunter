"use client";

import type { DehydratedState } from "@tanstack/react-query";
import { WorkspaceShellHydration } from "@/components/workspace-shell-hydration";
import { HouseIcon, ListTodoIcon, ShapesIcon, Trash2Icon } from "lucide-react";
import { type ComponentProps, type ReactNode, Suspense, useState } from "react";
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
			<KeyboardShortcutsCommand />
			<Sidebar className={className}>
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
						<SearchCommand preferShiftShortcut={preferShiftShortcut} />
						<WorkspaceNavItem workspaceId={workspaceId} section="home" />
						{showTasks ? (
							<WorkspaceNavItem workspaceId={workspaceId} section="tasks" />
						) : null}
						<WorkspaceNavItem workspaceId={workspaceId} section="canvases" />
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
		</>
	);
}

function WorkspaceNavItem({
	workspaceId,
	section,
	className,
}: {
	workspaceId: string | null;
	section: keyof typeof destinations;
	className?: string;
}) {
	const pathname = useWorkspacePathname();
	const { isMobile, setOpenMobile } = useSidebar();
	const { label, Icon } = destinations[section];
	const root = workspaceId ? `/w/${encodeURIComponent(workspaceId)}` : null;
	const href = root ? `${root}/${section}` : "/";
	const [prefetchHref, setPrefetchHref] = useState<string | null>(null);
	function warmDestination() {
		if (
			root &&
			section !== "home" &&
			(pathname !== href || window.location.search)
		) {
			setPrefetchHref(href);
		}
	}
	return (
		<SidebarMenuItem className={className}>
			<SidebarMenuButton
				render={
					<WorkspaceLink
						href={href}
						prefetch={prefetchHref === href ? true : null}
						onPointerEnter={warmDestination}
						onFocus={warmDestination}
						onPointerLeave={() => setPrefetchHref(null)}
						onBlur={() => setPrefetchHref(null)}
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
