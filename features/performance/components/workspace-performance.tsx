"use client";

import { createClient } from "@beignet/core/client";
import { recordWorkspaceSample } from "../contracts";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { sampleRate, workspaceEntry } from "../client/sample";
import { watchContent } from "../client/watch-content";
import type { WorkspaceSample } from "../schemas";

// Never trigger interactive session recovery or include the document URL.
const client = createClient({
	fetch: ((input, options) =>
		fetch(input, {
			...options,
			credentials: "same-origin",
			keepalive: true,
			referrerPolicy: "no-referrer",
		})) as typeof fetch,
});

let considered = false;

function selectSample(rate: number): WorkspaceSample | null {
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
export function WorkspacePerformance({
	production = process.env.NEXT_PUBLIC_VERCEL_ENV === "production",
}: { production?: boolean } = {}) {
	const rate = sampleRate(
		process.env.NEXT_PUBLIC_PERFORMANCE_SAMPLE_RATE,
		production,
	);
	const [collector, setCollector] = useState<ReactElement | null>(null);
	const selected = useRef<WorkspaceSample | null>(null);
	useEffect(() => {
		selected.current ??= selectSample(rate);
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
		const onVisibility = () => {
			if (document.visibilityState !== "hidden") return;
			cleanup();
			// Send once, even if the vitals chunk is still downloading. Allow
			// metrics finalized on visibilitychange to be included.
			queueMicrotask(() => {
				void client
					.endpoint(recordWorkspaceSample)
					.call({ body: sample })
					.catch(() => {});
			});
		};
		document.addEventListener("visibilitychange", onVisibility);
		void import("./workspace-collector").then(
			({ default: Collector }) => {
				if (!active || location.pathname !== path) return;
				setCollector(<Collector getSample={() => sample} />);
			},
			() => {
				/* Content timing remains available without Web Vitals. */
			},
		);
		return cleanup;
	}, [rate]);
	return collector;
}
