import { sanitizeError } from "@beignet/core/ports";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { ActiveWorkspaceHintProvider } from "@/components/active-workspace-provider";
import { AppSessionProvider } from "@/components/app-session-provider";
import { AppSidebar } from "@/components/app-sidebar";
import { AppCommands } from "@/components/command-palette/app-commands";
import { CommandRegistryProvider } from "@/components/command-palette/registry";
import { DeviceTimeProvider } from "@/components/device-time-provider";
import { HeaderCanvasActions } from "@/components/header-canvas-actions";
import { HeaderPageActions } from "@/components/header-page-actions";
import { HeaderPageAgents } from "@/components/header-page-agents";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { WorkspaceHeader } from "@/components/workspace-header";
import { WaitlistDialogProvider } from "@/features/admin/components/waitlist-dialog";
import { loadChangelogReleases } from "@/features/changelog/content";
import { NotificationTimezoneInitializer } from "@/features/notifications/components/notification-timezone-initializer";
import { WorkspacePerformance } from "@/features/performance/components/workspace-performance";
import { hasAppAccess } from "@/lib/auth";
import { getAuth } from "@/lib/better-auth";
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
	// Both initializers share database readiness. Start it while the server
	// imports providers instead of waiting for the first session lookup.
	const [headerList, cookieStore, ctx, changelogReleases, auth] =
		await Promise.all([
			headers(),
			cookies(),
			getAppRequestContext(),
			loadChangelogReleases(),
			getAuth(),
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
	const shellState = dehydrateWorkspaceShell(ctx, activeWorkspaceId);
	const workspaces = auth.api.listOrganizations({ headers: headerList }).then(
		(organizations) =>
			organizations.map(({ id, name, logo }) => ({
				id,
				name,
				logo: logo ?? null,
			})),
		(error) => {
			ctx.ports.logger.warn("Could not prefetch the workspace switcher", {
				error: sanitizeError(error),
			});
			return [];
		},
	);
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
				liveContextEnabled={ctx.ports.liveContext.isConfigured()}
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
					<WorkspacePerformance
						production={process.env.VERCEL_ENV === "production"}
					/>
					<NotificationTimezoneInitializer />
					<CommandRegistryProvider>
						<SidebarProvider defaultOpen={defaultOpen}>
							<WaitlistDialogProvider enabled={isAdmin}>
								<AppCommands />
								<AppSidebar
									user={{
										name: session.user.name ?? "",
										email: session.user.email ?? "",
										image: session.user.image ?? null,
									}}
									workspaces={workspaces}
									shellState={shellState}
									changelogReleases={changelogReleases}
									isAdmin={isAdmin}
								/>
								<SidebarInset>
									<WorkspaceHeader shellState={shellState}>
										<HeaderPageAgents />
										<HeaderPageActions />
										<HeaderCanvasActions />
									</WorkspaceHeader>
									<div
										id="workspace-content"
										tabIndex={-1}
										className="min-w-0 flex-1 scroll-mt-12 outline-none"
									>
										{children}
									</div>
								</SidebarInset>
							</WaitlistDialogProvider>
						</SidebarProvider>
					</CommandRegistryProvider>
				</ActiveWorkspaceHintProvider>
			</AppSessionProvider>
		</DeviceTimeProvider>
	);
}
