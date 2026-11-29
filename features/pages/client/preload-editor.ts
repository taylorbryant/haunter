import type { PageMeta } from "@/features/pages/schemas";

const loadEditor = () =>
	import("@/features/pages/components/editor/haunter-editor");

/** Load code on intent. The confirmed page still owns the collaboration session. */
export function warmPageEditor() {
	void Promise.all([
		import("@/features/documents/client/session"),
		loadEditor(),
	]).catch(() => undefined);
}

/** Give the title and document setup the first download slots on a new page. */
export function warmNewPage() {
	void import("@/features/pages/components/page-editor")
		.then(loadEditor)
		.catch(() => undefined);
}

/** Connect a confirmed new page while its Next route is still loading. */
export async function preloadCreatedPageDocument(page: PageMeta) {
	const url = process.env.NEXT_PUBLIC_COLLABORATION_URL;
	if (typeof window === "undefined" || !url) return;
	// Once the write completes, the body download can overlap route navigation.
	void loadEditor().catch(() => undefined);
	const { acquirePageDocument } = await import(
		"@/features/documents/client/session"
	);
	const { release } = acquirePageDocument({
		userId: page.userId,
		workspaceId: page.workspaceId,
		pageId: page.id,
		url,
	});
	// The session cache keeps released sessions warm for one minute. The editor
	// acquires the same session on arrival; abandoned navigation still cleans up.
	release();
}
