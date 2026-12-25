"use client";

import { mergeProps } from "@base-ui/react/merge-props";
import type { ComponentProps } from "react";
import { WorkspaceLink } from "@/client/workspace-navigation";

// Only load drawing code on an explicit activation. The destination owns
// authorization, metadata and sync, including when navigation is cancelled.
function warmCanvas() {
	void import("./canvas-surface").catch(() => {});
}

export function CanvasLink({
	href,
	...props
}: ComponentProps<typeof WorkspaceLink>) {
	return (
		<WorkspaceLink
			href={href}
			{...mergeProps<"a">(
				{
					onPointerDown: warmCanvas,
					onKeyDown: (event) => {
						if (event.key === "Enter") warmCanvas();
					},
				},
				props,
			)}
		/>
	);
}
