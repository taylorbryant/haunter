import { sessionFetch } from "@/client/session-recovery";
// Type-only: the upload definition itself stays server-side.
import type { pageUploads } from "@/features/pages/uploads";
import {
	ATTACHMENT_CONTENT_TYPES,
	ATTACHMENT_TYPES,
	MAX_ATTACHMENT_BYTES,
} from "../attachments";
import { imageDimensions } from "../image-previews";
import { beginPageUpload } from "./save-state";

// Read the browser's oriented dimensions from the local file while it uploads.
// A file the browser cannot decode can still be attached and downloaded.
async function measureImage(file: File) {
	const url = URL.createObjectURL(file);
	try {
		const image = new Image();
		await new Promise<void>((resolve, reject) => {
			image.onload = () => resolve();
			image.onerror = reject;
			image.src = url;
		});
		return imageDimensions({
			imageWidth: image.naturalWidth,
			imageHeight: image.naturalHeight,
		});
	} finally {
		URL.revokeObjectURL(url);
	}
}

/**
 * Upload an attachment and return a URL or a BlockNote block update.
 * Used as BlockNote's `uploadFile` handler (file picker, paste, and drop).
 */
export async function uploadPageAttachment(
	pageId: string,
	file: File,
	embedded = false,
) {
	const type =
		file.type && file.type !== "application/octet-stream"
			? file.type
			: ATTACHMENT_TYPES[file.name.split(".").at(-1)?.toLowerCase() ?? ""];
	if (!type || !ATTACHMENT_CONTENT_TYPES.includes(type))
		throw new Error(
			"Choose a PNG, JPEG, GIF, WebP, PDF, text, Markdown, CSV, JSON, or Office document.",
		);
	if (file.size > MAX_ATTACHMENT_BYTES)
		throw new Error("Files must be 10 MB or smaller.");
	const finish = beginPageUpload(pageId);
	try {
		const { createUploadClient } = await import("@beignet/core/uploads/client");
		const uploadClient = createUploadClient<typeof pageUploads>({
			fetch: sessionFetch,
		});
		const source =
			file.type === type ? file : new File([file], file.name, { type });
		const [completed, dimensions] = await Promise.all([
			uploadClient.upload("pages.attachment", {
				metadata: { pageId },
				files: [source],
				strategy: embedded ? "server" : "auto",
			}),
			type.startsWith("image/")
				? measureImage(source).catch(() => undefined)
				: undefined,
		]);

		const url =
			completed.result?.urls?.[0] ??
			(completed.files[0] ? `/api/files/${completed.files[0].key}` : null);
		if (!url) {
			throw new Error("Upload did not return a file URL.");
		}
		return dimensions
			? { props: { name: file.name, url, ...dimensions } }
			: url;
	} finally {
		// BlockNote inserts the resulting URL after its upload promise resolves.
		// Let that document transaction run before a navigation flush proceeds.
		setTimeout(finish, 0);
	}
}
