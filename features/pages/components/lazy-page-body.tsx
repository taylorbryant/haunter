"use client";

import dynamic from "next/dynamic";
import { EditorBodySkeleton } from "./page-editor-skeleton";

export const loadPageBody = () => import("./editor/haunter-editor");

// Keep the literal import here so direct page loads can advertise the editor
// chunks during SSR. Navigation hints use the same module and import target.
export const LazyPageBody = dynamic(() => import("./editor/haunter-editor"), {
	ssr: true,
	loading: () => (
		<div className="py-2">
			<EditorBodySkeleton />
		</div>
	),
});
