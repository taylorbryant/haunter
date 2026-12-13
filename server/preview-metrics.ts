import type { ImagePreviewWidth } from "@/features/pages/image-previews";
import type { AttachmentPhase } from "@/features/pages/lib/attachment-response";
import { firstRequestMarker } from "./first-request";
import { emitStartupTelemetry, shouldLogStartup } from "./startup-origin";

/** Count warm reads too. Never include a storage key or consume the response. */
export async function observeImagePreview(
	width: ImagePreviewWidth | undefined,
	read: (mark?: (phase: AttachmentPhase) => void) => Promise<Response>,
) {
	const first = firstRequestMarker();
	if (!width || !shouldLogStartup()) return read(first);

	const start = Date.now();
	let outcome = "original";
	const response = await read((phase) => {
		first?.(phase);
		if (phase === "previewHitAtMs") outcome = "hit";
		if (phase === "previewGeneratedAtMs") outcome = "generated";
	});
	if (response.status === 304 || response.status === 200) {
		emitStartupTelemetry(() => {
			console.info(
				JSON.stringify({
					msg: "attachment.preview",
					width,
					outcome: response.status === 304 ? "revalidated" : outcome,
					durationMs: Date.now() - start,
				}),
			);
		});
	}
	return response;
}
