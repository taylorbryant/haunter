"use client";

import type { DehydratedState } from "@tanstack/react-query";
import { type ComponentProps, Suspense, useState } from "react";
import { WorkspaceShellHydration } from "./workspace-shell-hydration";
import { HeaderBreadcrumbs } from "@/components/header-breadcrumbs";
import {
	HeaderSaveIndicator,
	PageHistoryContext,
} from "@/components/header-save-indicator";
import { Separator } from "@/components/ui/separator";
import { SidebarTrigger } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";

export function WorkspaceHeader({
	children,
	className,
	historyEnabled = true,
	shellState,
	...props
}: ComponentProps<"header"> & {
	historyEnabled?: boolean;
	shellState?: Promise<DehydratedState>;
}) {
	const [historyPageId, setHistoryPageId] = useState<string | null>(null);
	return (
		<header
			{...props}
			className={cn(
				"sticky top-0 z-10 flex h-12 shrink-0 items-center gap-2 bg-background/90 px-3 backdrop-blur-sm",
				className,
			)}
		>
			<SidebarTrigger />
			<Separator
				orientation="vertical"
				className="mr-2 data-vertical:h-4 data-vertical:self-auto"
			/>
			<Suspense fallback={null}>
				<WorkspaceShellHydration state={shellState}>
					<HeaderBreadcrumbs />
					<PageHistoryContext.Provider
						value={historyEnabled ? { historyPageId, setHistoryPageId } : null}
					>
						<HeaderSaveIndicator />
						{children}
					</PageHistoryContext.Provider>
				</WorkspaceShellHydration>
			</Suspense>
		</header>
	);
}
