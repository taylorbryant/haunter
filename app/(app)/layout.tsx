import { HydrationBoundary } from "@tanstack/react-query";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ActiveWorkspaceHintProvider } from "@/components/active-workspace-provider";
import { AppSessionProvider } from "@/components/app-session-provider";
import { AppSidebar } from "@/components/app-sidebar";
import { AppCommands } from "@/components/command-palette/app-commands";
import { CommandRegistryProvider } from "@/components/command-palette/registry";
import { DeviceTimeProvider } from "@/components/device-time-provider";
import { WorkspaceHeader } from "@/components/workspace-header";
import { HeaderCanvasActions } from "@/components/header-canvas-actions";
import { HeaderPageActions } from "@/components/header-page-actions";
import { HeaderPageAgents } from "@/components/header-page-agents";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { WaitlistDialogProvider } from "@/features/admin/components/waitlist-dialog";
import { loadChangelogReleases } from "@/features/changelog/content";
import { NotificationTimezoneInitializer } from "@/features/notifications/components/notification-timezone-initializer";
import { hasAppAccess } from "@/lib/auth";
import { auth } from "@/lib/better-auth";
import {
	DEVICE_TIMEZONE_COOKIE_NAME,
	deviceTimeAt,
	pendingDeviceTime,
	readDeviceTimezoneCookie,
} from "@/lib/device-timezone";
import { getAppRequestContext } from "@/lib/server-react-query";
import { ADMIN_ROLE } from "@/ports/auth";
import { dehydrateWorkspaceShell } from "./_shell-data";

export default async function AppLayout({ children }: { children: ReactNode }) {
	const [headerList, cookieStore, ctx, changelogReleases] = await Promise.all([
		headers(),
		cookies(),
		getAppRequestContext(),
		loadChangelogReleases(),
	]);
	const session = ctx.auth;
	const requestedPath = headerList.get("x-requested-path");

	if (!session) {
		// Reached with a stale session cookie (the proxy only checks presence).
		// x-requested-path is set by the proxy so the sign-in flow can return
		// the user to where they were headed.
		redirect(
			requestedPath
				? `/sign-in?next=${encodeURIComponent(requestedPath)}`
				: "/sign-in",
		);
	}
	if (!(await hasAppAccess(ctx))) {
		redirect("/waitlist");
	}

	const defaultOpen = cookieStore.get("sidebar_state")?.value !== "false";

	const isAdmin = session.user.role === ADMIN_ROLE;
	const activeWorkspaceId = ctx.tenant?.id ?? null;
	// Render the sidebar with its data instead of skeletons: the workspace
	// list, page tree, favorites, and recent items ship in the initial HTML.
	const [workspaces, shellState] = await Promise.all([
		auth.api.listOrganizations({ headers: headerList }),
		dehydrateWorkspaceShell(ctx, activeWorkspaceId),
	]);
	const now = new Date();
	const deviceTimezone = readDeviceTimezoneCookie(
		cookieStore.get(DEVICE_TIMEZONE_COOKIE_NAME)?.value,
	);
	const initialDeviceTime = deviceTimezone
		? deviceTimeAt(now, deviceTimezone)
		: pendingDeviceTime(now.getTime());

	return (
		<DeviceTimeProvider initialValue={initialDeviceTime}>
			<AppSessionProvider
				value={{
					user: {
						id: session.user.id,
						name: session.user.name ?? "",
						email: session.user.email ?? "",
						image: session.user.image ?? null,
					},
					activeWorkspaceId,
					workspaceRole: ctx.membership?.role ?? null,
					isAdmin,
				}}
			>
				<ActiveWorkspaceHintProvider value={activeWorkspaceId}>
					<NotificationTimezoneInitializer />
					<CommandRegistryProvider>
						<SidebarProvider defaultOpen={defaultOpen}>
							<WaitlistDialogProvider enabled={isAdmin}>
								<AppCommands />
								<HydrationBoundary state={shellState}>
									<AppSidebar
										user={{
											name: session.user.name ?? "",
											email: session.user.email ?? "",
											image: session.user.image ?? null,
										}}
										workspaces={workspaces.map((workspace) => ({
											id: workspace.id,
											name: workspace.name,
											logo: workspace.logo ?? null,
										}))}
										changelogReleases={changelogReleases}
										isAdmin={isAdmin}
									/>
									<SidebarInset>
										<WorkspaceHeader>
											<HeaderPageAgents />
											<HeaderPageActions />
											<HeaderCanvasActions />
										</WorkspaceHeader>
										<div className="min-w-0 flex-1">{children}</div>
									</SidebarInset>
								</HydrationBoundary>
							</WaitlistDialogProvider>
						</SidebarProvider>
					</CommandRegistryProvider>
				</ActiveWorkspaceHintProvider>
			</AppSessionProvider>
		</DeviceTimeProvider>
	);
}
