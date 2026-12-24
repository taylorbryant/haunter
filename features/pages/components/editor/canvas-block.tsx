"use client";
import { useQueryClient } from "@tanstack/react-query";
import { getCanvasMetadataQueryOptions } from "@/features/canvases/client/queries";
import { useSharedPageToken } from "@/features/shares/components/shared-page-context";
import { useWorkspaceSearchParams } from "@/client/workspace-navigation";

import { createReactBlockSpec } from "@blocknote/react";
import dynamic from "next/dynamic";
import {
	memo,
	useCallback,
	useContext,
	useEffect,
	useRef,
	useState,
} from "react";
import { HistoryPreviewContext } from "./history-preview-context";
import type { CanvasSaveState } from "@/features/canvases/components/canvas-surface";
import { cn } from "@/lib/utils";
import { useEmbeddedEditor } from "./embedded-editor-context";
import { CanvasBlockHeader } from "./canvas-block-header";

// tldraw is a ~MB chunk: load it only when a canvas block actually renders.
const CanvasSurface = dynamic(
	() => import("@/features/canvases/components/canvas-surface"),
	{
		ssr: false,
		loading: () => (
			<div className="flex h-full items-center justify-center text-muted-foreground text-sm">
				Loading canvas…
			</div>
		),
	},
);

// Fullscreen state belongs to the surrounding chrome. Keep it from rerunning
// tldraw's onMount lifecycle while the container changes size.
const StableCanvasSurface = memo(function StableCanvasSurface({
	canvasId,
	onSaveStateChange,
	layoutKey,
}: {
	canvasId: string;
	onSaveStateChange: (state: CanvasSaveState) => void;
	layoutKey: string;
}) {
	const embedded = useEmbeddedEditor();
	const shared = useSharedPageToken();
	const client = useQueryClient();
	useEffect(() => {
		// Overlap the authorized metadata read with the drawing bundle. Public
		// readers must only use the share-scoped request in SharedCanvasSurface.
		if (!shared)
			void client.prefetchQuery(getCanvasMetadataQueryOptions(canvasId));
	}, [client, canvasId, shared]);
	return (
		<CanvasSurface
			canvasId={canvasId}
			onSaveStateChange={onSaveStateChange}
			layoutKey={layoutKey}
			embedded={!!embedded}
			onSelectionChange={embedded?.canvasSelectionChanged}
		/>
	);
});

const FOCUSABLE_SELECTOR = [
	"a[href]",
	"button:not([disabled])",
	"input:not([disabled])",
	"select:not([disabled])",
	"textarea:not([disabled])",
	'[tabindex]:not([tabindex="-1"])',
].join(",");

function visibleFocusableElements(container: HTMLElement): HTMLElement[] {
	return [
		...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
	].filter(
		(element) =>
			element.tabIndex >= 0 &&
			element.getClientRects().length > 0 &&
			element.getAttribute("aria-hidden") !== "true",
	);
}

function focusVisibleCloseButton(container: HTMLElement) {
	[...container.querySelectorAll<HTMLElement>('[aria-label="Close canvas"]')]
		.find((element) => element.getClientRects().length > 0)
		?.focus();
}

function CanvasBlockView({ canvasId }: { canvasId: string }) {
	const [expanded, setExpanded] = useState(false);
	const [saveState, setSaveState] = useState<CanvasSaveState>("loading");
	const [activated, setActivated] = useState(false);
	const overlayRef = useRef<HTMLDivElement>(null);
	const searchParams = useWorkspaceSearchParams();
	// Scroll again when navigating to another match within the same canvas.
	const focusedTarget =
		searchParams.get("canvasId") === canvasId ? searchParams.toString() : null;
	useEffect(() => {
		if (focusedTarget) overlayRef.current?.scrollIntoView({ block: "center" });
	}, [focusedTarget]);
	// Mount only once. Leaving the viewport must preserve the camera, undo
	// stack and any unsynced local edits.
	useEffect(() => {
		const element = overlayRef.current;
		if (activated || !element) return;
		if (typeof IntersectionObserver === "undefined") {
			setActivated(true);
			return;
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) setActivated(true);
			},
			{ rootMargin: "400px 0px" },
		);
		observer.observe(element);
		return () => observer.disconnect();
	}, [activated]);
	const headerButtonRef = useRef<HTMLButtonElement>(null);
	const handleSaveStateChange = useCallback((state: CanvasSaveState) => {
		setSaveState(state);
	}, []);
	const dialogProps = expanded
		? ({
				role: "dialog",
				"aria-label": "Canvas",
				"aria-modal": true,
			} as const)
		: {};

	// Keep the same tldraw editor mounted while fullscreen. Recreating it resets
	// camera/undo state and can rebuild text measurements before fonts settle.
	useEffect(() => {
		if (!expanded) return;

		const overlay = overlayRef.current;
		if (!overlay) return;
		const modalOverlay: HTMLElement = overlay;
		const trigger = headerButtonRef.current;
		const bodyOverflow = document.body.style.overflow;
		const appMain = modalOverlay.closest("main");
		const mainZIndex = appMain?.style.zIndex ?? "";

		// The app's <main> is an isolation boundary. Raise that boundary above
		// the sidebar while its descendant is acting as the modal overlay.
		if (appMain instanceof HTMLElement) appMain.style.zIndex = "50";
		document.body.style.overflow = "hidden";

		function handleKeyDown(event: KeyboardEvent) {
			if (event.key === "Escape") {
				// tldraw prevents Escape while it is cancelling an interaction,
				// editing text, or clearing a selection. Close fullscreen only when
				// the canvas had nothing left to handle.
				if (event.defaultPrevented) return;
				event.preventDefault();
				setExpanded(false);
				return;
			}
			if (event.key !== "Tab") return;

			const focusable = visibleFocusableElements(modalOverlay);
			if (focusable.length === 0) {
				event.preventDefault();
				focusVisibleCloseButton(modalOverlay);
				return;
			}

			const first = focusable[0];
			const last = focusable.at(-1);
			const active = document.activeElement;
			if (
				event.shiftKey
					? active === first || !modalOverlay.contains(active)
					: active === last || !modalOverlay.contains(active)
			) {
				event.preventDefault();
				(event.shiftKey ? last : first)?.focus();
			}
		}

		document.addEventListener("keydown", handleKeyDown);

		return () => {
			document.removeEventListener("keydown", handleKeyDown);
			document.body.style.overflow = bodyOverflow;
			if (appMain instanceof HTMLElement) appMain.style.zIndex = mainZIndex;
			trigger?.focus();
		};
	}, [expanded]);

	return (
		<div
			ref={overlayRef}
			{...dialogProps}
			className={cn(
				"isolate flex h-full w-full flex-col overflow-hidden rounded-lg bg-background text-foreground",
				expanded &&
					"fixed inset-0 z-50 items-center justify-center overflow-hidden rounded-none bg-background md:bg-black/80",
			)}
			onPointerDown={(event) => {
				if (expanded && event.target === event.currentTarget) {
					setExpanded(false);
				}
			}}
		>
			<div
				className={cn(
					"relative flex h-full w-full flex-col",
					expanded &&
						"h-dvh w-screen overflow-hidden rounded-none border-0 bg-background shadow-none md:h-[85dvh] md:w-[90vw] md:rounded-lg md:border md:shadow-lg",
				)}
			>
				<CanvasBlockHeader
					expanded={expanded}
					saveState={saveState}
					buttonRef={headerButtonRef}
					onToggle={() => {
						setActivated(true);
						setExpanded((current) => !current);
					}}
				/>
				<div className={cn("min-h-0 flex-1", expanded && "overflow-hidden")}>
					{activated ? (
						<StableCanvasSurface
							canvasId={canvasId}
							onSaveStateChange={handleSaveStateChange}
							layoutKey={expanded ? "fullscreen" : "inline"}
						/>
					) : (
						<button
							className="size-full text-muted-foreground"
							type="button"
							onClick={() => setActivated(true)}
						>
							Load canvas
						</button>
					)}
				</div>
			</div>
		</div>
	);
}

export const canvasBlockSpec = createReactBlockSpec(
	{
		type: "canvas",
		propSchema: {
			canvasId: { default: "" },
		},
		content: "none",
	},
	{
		// Don't let ProseMirror node-select the block (the blue outline) when the
		// canvas is tapped — all interaction belongs to tldraw.
		meta: { selectable: false },
		render: function CanvasBlock({ block }) {
			const canvasId = block.props.canvasId;
			const historyPreview = useContext(HistoryPreviewContext);
			if (historyPreview)
				return (
					<div className="my-2 rounded-lg border p-4 text-sm text-muted-foreground">
						Canvas — page history restores this canvas’s placement, not its
						drawing.
					</div>
				);

			return (
				// CanvasBlockView owns the isolation boundary so it can temporarily
				// become a viewport overlay without remounting tldraw.
				// ProseMirror treats non-editable node views as draggable — kill
				// dragstart here so drawing strokes never drag the whole block.
				// The pointer/mouse/touch handlers stop the events from bubbling to
				// ProseMirror, so tapping the canvas doesn't focus the editor or
				// place a caret (which on iOS pops the keyboard). Keyboard events
				// intentionally keep bubbling because tldraw registers its action
				// shortcuts (delete, undo, tools, and so on) on document.body.
				// eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- The embedded canvas owns these events.
				<div
					className="my-2 h-[480px] w-full overflow-visible rounded-lg border"
					contentEditable={false}
					draggable={false}
					onDragStart={(event) => {
						event.preventDefault();
						event.stopPropagation();
					}}
					onPointerDown={(event) => event.stopPropagation()}
					onMouseDown={(event) => event.stopPropagation()}
					onTouchStart={(event) => event.stopPropagation()}
					onClick={(event) => event.stopPropagation()}
				>
					{canvasId === "" ? (
						<div className="flex h-full items-center justify-center text-muted-foreground text-sm">
							Creating canvas…
						</div>
					) : (
						<CanvasBlockView canvasId={canvasId} />
					)}
				</div>
			);
		},
	},
);
