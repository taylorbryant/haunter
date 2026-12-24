"use client";
import { useParams } from "next/navigation";
import { WorkspaceLink } from "@/client/workspace-navigation";

export default function MissingCanvas() {
	const { workspaceId } = useParams<{ workspaceId?: string }>();
	return (
		<div className="mx-auto flex max-w-lg flex-col items-center gap-3 px-6 py-16 text-center">
			<h1 className="text-xl font-semibold">Canvas unavailable</h1>
			<p className="text-muted-foreground">
				This canvas may have moved or you may no longer have access.
			</p>
			<WorkspaceLink
				className="inline-flex min-h-10 items-center underline underline-offset-4"
				href={
					workspaceId ? `/w/${encodeURIComponent(workspaceId)}/canvases` : "/"
				}
			>
				{workspaceId ? "Back to canvases" : "Go home"}
			</WorkspaceLink>
		</div>
	);
}
