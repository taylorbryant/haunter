"use client";

import { useEffect, useRef, useState, type ReactElement } from "react";
import { sampleRate, workspaceEntry } from "../client/sample";
import { watchContent } from "../client/watch-content";
import type { WorkspaceSample } from "../schemas";

const rate = sampleRate(
	process.env.NEXT_PUBLIC_PERFORMANCE_SAMPLE_RATE,
	process.env.NEXT_PUBLIC_VERCEL_ENV === "production",
);
let considered = false;

function selectSample(): WorkspaceSample | null {
	if (considered || !rate) return null;
	considered = true;
	if (
		Math.random() >= rate ||
		document.visibilityState !== "visible" ||
		navigator.doNotTrack === "1" ||
		("globalPrivacyControl" in navigator && navigator.globalPrivacyControl) ||
		typeof performance.getEntriesByType !== "function"
	)
		return null;
	const [navigation] = performance.getEntriesByType(
		"navigation",
	) as PerformanceNavigationTiming[];
	if (!navigation || navigation.responseStart > 120_000) return null;
	const url = new URL(navigation.name);
	const entry = workspaceEntry(url.pathname);
	if (
		!entry ||
		url.pathname !== location.pathname ||
		url.searchParams.has("editorPerformance")
	)
		return null;
	return {
		entry,
		viewport: window.innerWidth < 768 ? "narrow" : "wide",
		ttfbMs: Math.round(navigation.responseStart),
	};
}

/** Sample once per document. Only the entry route labels document-wide vitals. */
export function WorkspacePerformance() {
	const [collector, setCollector] = useState<ReactElement | null>(null);
	const selected = useRef<WorkspaceSample | null>(null);
	useEffect(() => {
		selected.current ??= selectSample();
		const sample = selected.current;
		if (!sample) return;
		const path = location.pathname;
		// Start timing before fetching the collector. Either can finish first.
		const stop = watchContent(sample);
		let active = true;
		function cleanup() {
			active = false;
			stop?.();
			document.removeEventListener("visibilitychange", onVisibility);
		}
		function onVisibility() {
			if (document.visibilityState === "hidden") cleanup();
		}
		document.addEventListener("visibilitychange", onVisibility);
		void import("./workspace-collector").then(({ default: Collector }) => {
			if (!active || location.pathname !== path) return cleanup();
			setCollector(<Collector getSample={() => sample} />);
		}, cleanup);
		return cleanup;
	}, []);
	return collector;
}
