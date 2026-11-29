import type { PageMeta } from "@/features/pages/schemas";
import { loadPageBody } from "../components/lazy-page-body";

/** Load code on intent. The confirmed page still owns the collaboration session. */
export function warmPageEditor() {
	void Promise.all([
		import("@/features/documents/client/session"),
		loadPageBody(),
	]).catch(() => undefined);
}

/** Start document setup before the editor competes with the create request. */
export function warmNewPage() {
	const sessionCode = import("@/features/documents/client/session");
	// On touch the title and keyboard need the route chunks first. Let the
	// destination request its editor body while the session connects.
	if (window.matchMedia("(hover: none)").matches) {
		void sessionCode.catch(() => undefined);
		return;
	}
	void sessionCode.then(loadPageBody).catch(() => undefined);
}

/** Connect a confirmed new page while its Next route is still loading. */
export async function preloadCreatedPageDocument(page: PageMeta) {
	const url = process.env.NEXT_PUBLIC_COLLABORATION_URL;
	if (typeof window === "undefined" || !url) return;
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
