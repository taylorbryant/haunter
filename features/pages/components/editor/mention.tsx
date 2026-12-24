"use client";

import { createReactInlineContentSpec } from "@blocknote/react";
import { useQuery } from "@tanstack/react-query";
import { FileTextIcon } from "lucide-react";
import Link from "next/link";
import {
	useEmbeddedEditor,
	EmbeddedFeatureLink,
} from "./embedded-editor-context";
import { useSharedPageToken } from "@/features/shares/components/shared-page-context";
import { usePageListOptions } from "@/features/pages/client/use-page-list-options";

function MentionChip({
	pageId,
	workspaceId,
}: {
	pageId: string;
	workspaceId: string;
}) {
	// Shares the sidebar tree's query, so renames update mentions live.
	const embedded = useEmbeddedEditor();
	const shared = useSharedPageToken();
	const pagesQuery = useQuery({
		...usePageListOptions(workspaceId),
		enabled: !embedded && !shared,
	});
	if (shared)
		return (
			<span className="text-muted-foreground">Linked page is private</span>
		);
	const page = pagesQuery.data?.items.find((item) => item.id === pageId);
	if (embedded)
		return <EmbeddedFeatureLink pageId={pageId} workspaceId={workspaceId} />;

	if (!page) {
		return (
			<span className="text-muted-foreground line-through">
				{pagesQuery.isPending
					? "…"
					: pagesQuery.isError
						? "Page temporarily unavailable"
						: "Page unavailable"}
			</span>
		);
	}

	return (
		<Link
			href={`/w/${workspaceId}/p/${pageId}`}
			className="haunter-page-link inline-flex max-w-full min-w-0 items-center gap-1.5 rounded px-1 py-0.5 hover:bg-muted"
		>
			{page.icon ? (
				<span
					className="flex size-4 shrink-0 items-center justify-center"
					aria-hidden="true"
				>
					{page.icon}
				</span>
			) : (
				<FileTextIcon className="size-4 shrink-0 text-muted-foreground" />
			)}
			<span className="min-w-0 truncate font-medium text-foreground underline decoration-muted-foreground/40 underline-offset-4">
				{page.title || "Untitled"}
			</span>
		</Link>
	);
}

/** Inline @-mention of another page; rendered as a live-titled link. */
export const mentionSpec = createReactInlineContentSpec(
	{
		type: "mention",
		propSchema: {
			pageId: { default: "" },
			workspaceId: { default: "" },
		},
		content: "none",
	},
	{
		render: ({ inlineContent }) => (
			<MentionChip
				pageId={inlineContent.props.pageId}
				workspaceId={inlineContent.props.workspaceId}
			/>
		),
	},
);
