"use client";

import { createClient } from "@beignet/core/client";
import { useReportWebVitals } from "next/web-vitals";
import { useCallback, useEffect } from "react";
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

export default function WorkspaceCollector({
	getSample,
}: {
	getSample: () => WorkspaceSample;
}) {
	const record = useCallback(
		(metric: Parameters<typeof addVital>[1]) => addVital(getSample(), metric),
		[getSample],
	);
	useReportWebVitals(record);
	useEffect(() => {
		// pagehide can fire before Web Vitals finalizes CLS and INP on hidden.
		function onVisibility() {
			if (document.visibilityState !== "hidden") return;
			cleanup();
			queueMicrotask(() => {
				void client
					.endpoint(recordWorkspaceSample)
					.call({ body: getSample() })
					.catch(() => {});
			});
		}
		function cleanup() {
			document.removeEventListener("visibilitychange", onVisibility);
		}
		document.addEventListener("visibilitychange", onVisibility);
		return cleanup;
	}, [getSample]);
	return null;
}
