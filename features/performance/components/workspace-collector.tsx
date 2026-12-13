"use client";

import { createClient } from "@beignet/core/client";
import { useReportWebVitals } from "next/web-vitals";
import { useCallback, useEffect, useRef } from "react";
import { addVital } from "../client/sample";
import { recordWorkspaceSample } from "../contracts";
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

function watchContent(sample: WorkspaceSample) {
	const selector =
		sample.entry === "page"
			? '.bn-editor[contenteditable="true"]'
			: sample.entry === "canvas"
				? ".tl-canvas"
				: null;
	if (!selector || typeof MutationObserver === "undefined") return;
	const startPath = location.pathname;
	let frame = 0;
	const observer = new MutationObserver(check);
	const timer = setTimeout(stop, 30_000);
	function stop() {
		clearTimeout(timer);
		observer.disconnect();
		cancelAnimationFrame(frame);
	}
	function check() {
		if (location.pathname !== startPath) return stop();
		if (frame || !selector) return;
		frame = requestAnimationFrame(() => {
			frame = 0;
			const element = document.querySelector(selector);
			if (!element || !element.getClientRects().length) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				if (location.pathname !== startPath) return stop();
				if (!element.isConnected) return check();
				stop();
				const ms = Math.round(performance.now());
				if (ms > 120_000) return;
				if (sample.entry === "page") {
					sample.editableMs = ms;
					const count = element.querySelectorAll(".bn-block-outer").length;
					sample.blocks =
						count < 100 ? "under100" : count < 1_000 ? "100-999" : "1000plus";
				} else {
					sample.canvasMs = ms;
				}
			});
		});
	}
	observer.observe(document.body, {
		childList: true,
		subtree: true,
		attributes: true,
		attributeFilter: ["contenteditable"],
	});
	check();
	return stop;
}

export default function WorkspaceCollector({
	initial,
}: {
	initial: WorkspaceSample;
}) {
	const current = useRef({ ...initial });
	const record = useCallback(
		(metric: Parameters<typeof addVital>[1]) =>
			addVital(current.current, metric),
		[],
	);
	useReportWebVitals(record);
	useEffect(() => {
		const sample = current.current;
		const stop = watchContent(sample);
		// pagehide can fire before Web Vitals finalizes CLS and INP on hidden.
		function onVisibility() {
			if (document.visibilityState !== "hidden") return;
			cleanup();
			queueMicrotask(() => {
				void client
					.endpoint(recordWorkspaceSample)
					.call({ body: sample })
					.catch(() => {});
			});
		}
		function cleanup() {
			stop?.();
			document.removeEventListener("visibilitychange", onVisibility);
		}
		document.addEventListener("visibilitychange", onVisibility);
		return cleanup;
	}, []);
	return null;
}
