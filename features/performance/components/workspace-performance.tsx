"use client";

import { useEffect, useState, type ReactElement } from "react";
import { sampleRate, workspaceEntry } from "../client/sample";
import type { WorkspaceSample } from "../schemas";

const rate = sampleRate(
	process.env.NEXT_PUBLIC_PERFORMANCE_SAMPLE_RATE,
	process.env.NEXT_PUBLIC_VERCEL_ENV === "production",
);
let considered = false;

/** Sample once per document. Only the entry route labels document-wide vitals. */
export function WorkspacePerformance() {
	const [collector, setCollector] = useState<ReactElement | null>(null);
	useEffect(() => {
		if (considered || !rate) return;
		considered = true;
		if (
			Math.random() >= rate ||
			document.visibilityState !== "visible" ||
			navigator.doNotTrack === "1" ||
			("globalPrivacyControl" in navigator && navigator.globalPrivacyControl) ||
			typeof performance.getEntriesByType !== "function"
		)
			return;
		const [navigation] = performance.getEntriesByType(
			"navigation",
		) as PerformanceNavigationTiming[];
		if (!navigation || navigation.responseStart > 120_000) return;
		const url = new URL(navigation.name);
		const entry = workspaceEntry(url.pathname);
		if (
			!entry ||
			url.pathname !== location.pathname ||
			url.searchParams.has("editorPerformance")
		)
			return;
		const sample: WorkspaceSample = {
			entry,
			viewport: window.innerWidth < 768 ? "narrow" : "wide",
			ttfbMs: Math.round(navigation.responseStart),
		};
		// A missing telemetry chunk must never take down the workspace.
		void import("./workspace-collector").then(
			({ default: Collector }) => {
				if (
					document.visibilityState === "visible" &&
					url.pathname === location.pathname
				) {
					setCollector(<Collector initial={sample} />);
				}
			},
			() => {},
		);
	}, []);
	return collector;
}
