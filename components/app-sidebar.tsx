"use client";

import type { DehydratedState } from "@tanstack/react-query";
import { PrefetchKind } from "next/dist/client/components/router-reducer/router-reducer-types";
import { useRouter } from "next/navigation";
import { Suspense } from "react";
import { SidebarMenuSkeleton } from "@/components/ui/sidebar";
import { useWorkspacePathname } from "@/client/workspace-navigation";
import { NavUser } from "@/components/nav-user";
import { WorkspaceSidebar } from "@/components/workspace-sidebar";
import { WaitlistDialogTrigger } from "@/features/admin/components/waitlist-dialog";
import type { ChangelogRelease } from "@/features/changelog/releases";
import { NotificationCenter } from "@/features/notifications/components/notification-center";
import type { WorkspaceSummary } from "@/features/workspaces/client/use-workspaces";
import { WorkspaceSwitcher } from "@/features/workspaces/components/workspace-switcher";

export function AppSidebar({
	user,
	workspaces,
	shellState,
	changelogReleases,
	isAdmin = false,
	className,
}: {
	user: { name: string; email: string; image: string | null };
	/** Server-rendered workspace list; the switcher shows it before the client fetch. */
	workspaces: Promise<readonly WorkspaceSummary[]>;
	shellState: Promise<DehydratedState>;
	changelogReleases: readonly ChangelogRelease[];
	isAdmin?: boolean;
	className?: string;
}) {
	const pathname = useWorkspacePathname();
	// A router prefetch continues if the next page-tree batch moves the link offscreen.
	const router = useRouter();
	const activeWorkspaceId = pathname.match(/^\/w\/([^/]+)/)?.[1] ?? null;
	return (
		<WorkspaceSidebar
			className={className}
			workspaceId={activeWorkspaceId}
			shellState={shellState}
			prefetchDestination={(href) =>
				router.prefetch(href, { kind: PrefetchKind.FULL })
			}
			workspaceSwitcher={
				<Suspense
					fallback={<SidebarMenuSkeleton showIcon className="opacity-70" />}
				>
					<WorkspaceSwitcher
						activeWorkspaceId={activeWorkspaceId}
						initialWorkspaces={workspaces}
					/>
				</Suspense>
			}
			headerActions={<NotificationCenter />}
			utilityActions={isAdmin ? <WaitlistDialogTrigger /> : null}
			footer={<NavUser user={user} changelogReleases={changelogReleases} />}
		/>
	);
}
