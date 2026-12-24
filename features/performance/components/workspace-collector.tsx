"use client";

import { useReportWebVitals } from "next/web-vitals";
import { useCallback } from "react";
import { addVital } from "../client/sample";
import type { WorkspaceSample } from "../schemas";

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
	return null;
}
