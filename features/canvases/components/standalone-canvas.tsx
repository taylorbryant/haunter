"use client";

import { WorkspaceLink } from "@/client/workspace-navigation";
import { Button } from "@/components/ui/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef } from "react";
import {
	getCanvasMetadataQueryOptions,
	isCanvasUnavailable,
	recordCanvasViewMutationOptions,
	syncRecordedCanvasViewInNavigationCache,
} from "@/features/canvases/client/queries";
import {
	type CanvasSaveState,
	setCanvasSaveState,
} from "@/features/canvases/client/save-state";

const CanvasSurface = dynamic(
	() => import("@/features/canvases/components/canvas-surface"),
	{
		ssr: false,
		loading: () => (
			<div className="flex h-full items-center justify-center text-base text-muted-foreground sm:text-sm">
				Loading canvas…
			</div>
		),
	},
);

export function StandaloneCanvas({
	canvasId,
	workspaceId,
}: {
	canvasId: string;
	workspaceId: string;
}) {
	const queryClient = useQueryClient();
	const canvasQuery = useQuery(getCanvasMetadataQueryOptions(canvasId));
	const unavailable =
		isCanvasUnavailable(canvasQuery.error) ||
		(canvasQuery.data && canvasQuery.data.workspaceId !== workspaceId);
	const canvas = unavailable ? undefined : canvasQuery.data;
	useEffect(() => () => setCanvasSaveState(canvasId, null), [canvasId]);
	const { mutateAsync: recordCanvasView } = useMutation({
		...recordCanvasViewMutationOptions(),
		meta: { errorMode: "silent" },
	});
	const recordedViewCanvasIdRef = useRef<string | null>(null);
	const handleSaveStateChange = useCallback(
		(state: CanvasSaveState) => setCanvasSaveState(canvasId, state),
		[canvasId],
	);

	useEffect(() => {
		if (!canvas || recordedViewCanvasIdRef.current === canvas.id) return;
		recordedViewCanvasIdRef.current = canvas.id;
		void recordCanvasView({ path: { id: canvas.id }, body: {} })
			.then(({ lastViewedAt }) =>
				syncRecordedCanvasViewInNavigationCache(
					queryClient,
					canvas.workspaceId,
					canvas,
					lastViewedAt,
				),
			)
			.catch(() => {
				if (recordedViewCanvasIdRef.current === canvas.id) {
					recordedViewCanvasIdRef.current = null;
				}
			});
	}, [canvas, queryClient, recordCanvasView]);

	if (canvasQuery.isPending) {
		return (
			<div className="flex h-[calc(100dvh-3rem-var(--session-banner-height,0px))] items-center justify-center text-base text-muted-foreground sm:text-sm">
				Loading canvas…
			</div>
		);
	}

	if (!canvas) {
		return (
			<div className="flex h-[calc(100dvh-3rem-var(--session-banner-height,0px))] flex-col items-center justify-center gap-3 p-6 text-center text-base text-muted-foreground sm:text-sm">
				<p role="alert">
					{unavailable
						? "Canvas unavailable"
						: "This canvas could not be loaded."}
				</p>
				{!unavailable && (
					<Button
						type="button"
						disabled={canvasQuery.isFetching}
						onClick={() => void canvasQuery.refetch()}
					>
						Try again
					</Button>
				)}
				<WorkspaceLink
					className="inline-flex min-h-10 items-center underline underline-offset-4"
					href={`/w/${workspaceId}/canvases`}
				>
					Back to canvases
				</WorkspaceLink>
			</div>
		);
	}

	return (
		<div className="h-[calc(100dvh-3rem-var(--session-banner-height,0px))] border-t border-border">
			<h1 className="sr-only">{canvas.title || "Untitled canvas"}</h1>
			<CanvasSurface
				canvasId={canvasId}
				layoutKey="standalone"
				onSaveStateChange={handleSaveStateChange}
			/>
		</div>
	);
}
