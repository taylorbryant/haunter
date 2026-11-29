import {
	type ActiveView,
	type CanvasSelection,
	LIVE_CONTEXT_MAX_BLOCKS,
	LIVE_CONTEXT_MAX_SHAPES,
	LIVE_CONTEXT_SEQUENCE_TTL_MS,
	LIVE_CONTEXT_TTL_MS,
	type PageSelection,
	type PublishContextInput,
} from "../schemas";

export const CONTEXT_REPORT_DELAY_MS = 300;
export const CARET_REPORT_DELAY_MS = 1_000;

export type ContextRoute = {
	workspaceId: string;
	pageId: string | null;
	canvasId: string | null;
};
export function contextRoute(pathname: string): ContextRoute | null {
	const match = pathname.match(
		/^(?:\/embed)?\/w\/([^/]+)(?:\/(p|c)\/([^/]+))?(?:\/|$)/,
	);
	if (!match) return null;
	return {
		workspaceId: match[1],
		pageId: match[2] === "p" ? match[3] : null,
		canvasId: match[2] === "c" ? match[3] : null,
	};
}

const emptyCanvas = (canvasId: string): CanvasSelection => ({
	canvasId,
	canvasPageId: null,
	selectedShapeIds: [],
	selectionCount: 0,
	textEditing: null,
});

/** One instance per signed-in tab. Never persist its ID in shared localStorage
 * or copied sessionStorage: duplicate tabs must have different identities. */
export class LiveContextTracker {
	readonly sessionId: string;
	private sequence = 0;
	private route: ContextRoute | null = null;
	private view: ActiveView | null = null;
	// A standalone route still identifies its canvas after the user clears
	// context. Track permission for passive reports separately from that ID.
	private activeCanvasId: string | null = null;
	private activePageId: string | null = null;
	private changedAt = 0;
	private visible = false;
	private focused = false;
	private pending: PublishContextInput | null = null;
	private pendingAt = 0;
	private pendingDelay = CONTEXT_REPORT_DELAY_MS;
	private flight: Promise<void> | null = null;
	// A lost response can still have published a view. Remember each workspace
	// until its clear is acknowledged or even a late-arriving report has expired.
	private readonly possibleViews = new Map<string, number>();
	onChange: ((delayMs: number) => void) | undefined;
	constructor(
		private readonly userId: string,
		private readonly send: (input: PublishContextInput) => Promise<boolean>,
		private readonly now = Date.now,
		sessionId = crypto.randomUUID(),
	) {
		this.sessionId = sessionId;
	}
	navigate(route: ContextRoute | null) {
		if (JSON.stringify(route) === JSON.stringify(this.route)) return;
		const previous = this.route;
		this.route = route;
		this.activeCanvasId = route?.canvasId ?? null;
		this.activePageId = null;
		this.view = route?.pageId
			? { pageId: route.pageId, canvas: null, pageSelection: null }
			: route?.canvasId
				? { pageId: null, canvas: emptyCanvas(route.canvasId) }
				: null;
		this.changedAt = this.now();
		// A tombstone uses the previous workspace when leaving the workspace UI.
		this.queue(route?.workspaceId ?? previous?.workspaceId);
	}
	presence(visible: boolean, focused: boolean) {
		if (this.visible === visible && this.focused === focused) return;
		this.visible = visible;
		this.focused = focused;
		this.queue();
	}
	canvas(
		workspaceId: string,
		pageId: string | null,
		selection: CanvasSelection,
		activate: boolean,
	) {
		if (
			!this.route ||
			this.route.workspaceId !== workspaceId ||
			this.route.pageId !== pageId
		)
			return;
		if (
			this.route.pageId === null &&
			this.route.canvasId !== selection.canvasId
		)
			return;
		if (!activate && this.activeCanvasId !== selection.canvasId) return;
		this.activeCanvasId = selection.canvasId;
		this.activePageId = null;
		const next: ActiveView = {
			pageId,
			pageSelection: null,
			canvas: {
				...selection,
				selectedShapeIds: selection.selectedShapeIds.slice(
					0,
					LIVE_CONTEXT_MAX_SHAPES,
				),
			},
		};
		if (JSON.stringify(next) === JSON.stringify(this.view)) return;
		this.view = next;
		this.changedAt = this.now();
		this.queue();
	}
	page(
		workspaceId: string,
		pageId: string,
		selection: PageSelection,
		activate: boolean,
	) {
		if (this.route?.workspaceId !== workspaceId || this.route.pageId !== pageId)
			return;
		if (!activate && this.activePageId !== pageId) return;
		this.activePageId = pageId;
		this.activeCanvasId = null;
		const next: ActiveView = {
			pageId,
			canvas: null,
			pageSelection: {
				...selection,
				selectedBlockIds: selection.selectedBlockIds.slice(
					0,
					LIVE_CONTEXT_MAX_BLOCKS,
				),
			},
		};
		if (JSON.stringify(next) === JSON.stringify(this.view)) {
			if (activate && this.pending) {
				this.pendingDelay = CONTEXT_REPORT_DELAY_MS;
				this.onChange?.(this.pendingDelay);
			}
			return;
		}
		const previous = this.view?.pageSelection;
		// Typing and caret motion within a block may coalesce for longer. Keep
		// complete offsets, and publish activation, block changes and text ranges
		// on the normal fast path (including clearing a previously selected range).
		const caretOnly =
			!activate &&
			previous &&
			previous.activeBlockId === selection.activeBlockId &&
			previous.selectionCount === 0 &&
			selection.selectionCount === 0 &&
			previous.selection !== null &&
			previous.selection.from === previous.selection.to &&
			selection.selection !== null &&
			selection.selection.from === selection.selection.to;
		this.view = next;
		this.changedAt = this.now();
		this.queue(
			this.route.workspaceId,
			caretOnly ? CARET_REPORT_DELAY_MS : CONTEXT_REPORT_DELAY_MS,
		);
	}
	clearPage(pageId?: string) {
		if (!this.view?.pageSelection || (pageId && this.view.pageId !== pageId))
			return;
		this.activePageId = null;
		this.view = { ...this.view, pageSelection: null };
		this.changedAt = this.now();
		this.queue();
	}
	clearCanvas(canvasId?: string) {
		if (
			!this.view?.canvas ||
			(canvasId && this.view.canvas.canvasId !== canvasId)
		)
			return;
		this.activeCanvasId = null;
		this.view = this.route?.pageId
			? { pageId: this.route.pageId, canvas: null, pageSelection: null }
			: this.route?.canvasId
				? { pageId: null, canvas: emptyCanvas(this.route.canvasId) }
				: null;
		this.changedAt = this.now();
		this.queue();
	}
	withdraw() {
		this.activeCanvasId = null;
		this.activePageId = null;
		this.view = null;
		this.changedAt = this.now();
		this.queue();
	}
	heartbeat(activeWorkspaceId = this.route?.workspaceId) {
		if (this.route && this.route.workspaceId !== activeWorkspaceId) return;
		for (const [workspaceId, expiresAt] of this.possibleViews) {
			if (expiresAt <= this.now()) this.possibleViews.delete(workspaceId);
		}
		if (
			this.view ||
			(activeWorkspaceId && this.possibleViews.has(activeWorkspaceId))
		)
			this.queue(activeWorkspaceId);
	}
	private queue(
		workspaceId = this.route?.workspaceId,
		delayMs = CONTEXT_REPORT_DELAY_MS,
	) {
		if (!workspaceId) return;
		this.pendingDelay = this.pending
			? Math.min(this.pendingDelay, delayMs)
			: delayMs;
		this.pendingAt = this.now();
		this.pending = {
			workspaceId,
			expectedUserId: this.userId,
			sessionId: this.sessionId,
			sequence: ++this.sequence,
			reportedAt: this.pendingAt,
			visible: this.visible,
			focused: this.focused,
			contextAgeMs: Math.max(0, this.now() - this.changedAt),
			view: this.view ? structuredClone(this.view) : null,
		};
		this.onChange?.(this.pendingDelay);
	}
	/** Serial/coalesced requests bound traffic and cannot publish old selections
	 * after newer ones. Failed heartbeats retry only on a later change/tick. */
	flush(): Promise<void> {
		if (this.flight) return this.flight;
		if (!this.pending) return Promise.resolve();
		const report = this.pending;
		this.pending = null;
		// Check at dispatch: navigation may cancel an unsent view, or a clear
		// may have succeeded while a second empty report was queued behind it.
		if (!report.view && !this.possibleViews.has(report.workspaceId))
			return Promise.resolve();
		const input = {
			...report,
			contextAgeMs:
				report.contextAgeMs + Math.max(0, this.now() - this.pendingAt),
		};
		if (input.view)
			this.possibleViews.set(
				input.workspaceId,
				input.reportedAt + LIVE_CONTEXT_SEQUENCE_TTL_MS + LIVE_CONTEXT_TTL_MS,
			);
		this.flight = (async () => {
			try {
				const accepted = await this.send(input);
				if (accepted && !input.view)
					this.possibleViews.delete(input.workspaceId);
			} catch {
				/* Context is optional; never block editing. */
			}
		})().finally(() => {
			this.flight = null;
			// Go through the debounce again; a stream of selection updates during
			// slow requests must not turn into an unthrottled request loop.
			if (this.pending) this.onChange?.(this.pendingDelay);
		});
		return this.flight;
	}
}
