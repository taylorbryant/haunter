"use client";

import { useSyncExternalStore } from "react";
import { type DraftRegistry, draftRegistry } from "./draft-registry";

type DraftView = Pick<DraftRegistry, "entries" | "hasVolatileChanges">;
const serverView: DraftView = {
	entries: () => [],
	hasVolatileChanges: () => false,
};

export function useDraftRegistry(): DraftView {
	const version = useSyncExternalStore(
		draftRegistry.subscribe,
		draftRegistry.getSnapshot,
		() => null,
	);
	// The editor can register a draft before the header's Suspense boundary
	// hydrates. Keep its first render identical to the server, even at version 0.
	return version === null ? serverView : draftRegistry;
}
