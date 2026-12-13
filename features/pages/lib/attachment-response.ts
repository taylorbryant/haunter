import { createHash } from "node:crypto";
import type { StorageObject, StorageObjectBody } from "@beignet/core/ports";
import type { AppContext } from "@/app-context";
import { ATTACHMENT_CONTENT_TYPES, safeAttachmentName } from "../attachments";
import type { ImagePreviewWidth } from "../image-previews";
import { canReadAttachment } from "./attachment-access";
import {
	attachmentImageBody,
	canResizeImage,
	type ImageBody,
	type PreviewPhase,
} from "./resize-attachment-image";

function attachmentType(type?: string) {
	return type && ATTACHMENT_CONTENT_TYPES.includes(type)
		? type
		: "application/octet-stream";
}

const privateNoStore = { "cache-control": "private, no-store" };

function usablePreview(source: StorageObject, preview: StorageObjectBody) {
	return (
		preview.visibility === "private" &&
		preview.contentType === source.contentType &&
		canResizeImage(source) &&
		preview.size > 0 &&
		preview.size < source.size &&
		// Blob GET uses HTTP Last-Modified, which has only second precision.
		Math.floor(preview.lastModified.getTime() / 1000) >=
			Math.floor(source.lastModified.getTime() / 1000)
	);
}

export type AttachmentPhase =
	| "accessStartAtMs"
	| "accessEndAtMs"
	| "storageStatStartAtMs"
	| "storageStatEndAtMs"
	| "storageGetStartAtMs"
	| "storageGetEndAtMs"
	| "previewLookupStartAtMs"
	| "previewLookupEndAtMs"
	| "previewHitAtMs"
	| "previewGeneratedAtMs"
	| PreviewPhase;

export async function readAttachmentResponse(
	ctx: AppContext,
	key: string,
	ifNoneMatch: string | null,
	width?: ImagePreviewWidth,
	mark?: (phase: AttachmentPhase) => void,
) {
	mark?.("accessStartAtMs");
	const allowed = await canReadAttachment(ctx, key);
	mark?.("accessEndAtMs");
	if (!allowed)
		return new Response(null, { status: 404, headers: privateNoStore });

	// Every upload gets a new key, including extensionless agent uploads.
	const representation = width ? `${key}\0preview-v1-${width}` : key;
	const digest = createHash("sha256")
		.update(representation)
		.digest("base64url");
	const tag = `"${digest}"`;
	// The file route accepts only pages/<workspace>/<page>/<object>. Derivatives
	// have no public route, and the digest includes the source, version and width.
	const previewKey = width ? `attachment-previews/${digest}` : undefined;
	const imageHeaders = {
		"cache-control": "private, no-cache",
		etag: `W/${tag}`,
		vary: "Cookie, Authorization",
	};
	const revalidate =
		ifNoneMatch?.trim() === "*" ||
		ifNoneMatch
			?.split(",")
			.some((entry) => entry.trim().replace(/^W\//, "") === tag);
	const { storage, bestEffortWork } = ctx.ports;
	let preview: StorageObjectBody | null = null;
	if (previewKey && !revalidate) {
		mark?.("previewLookupStartAtMs");
		preview = await storage.get(previewKey).catch(() => null);
		mark?.("previewLookupEndAtMs");
	}

	// Even a private cached response needs a live source and its original name.
	if (revalidate || preview) {
		try {
			mark?.("storageStatStartAtMs");
			const source = await storage.stat(key);
			mark?.("storageStatEndAtMs");
			if (!source)
				return new Response(null, { status: 404, headers: privateNoStore });
			if (revalidate && attachmentType(source.contentType).startsWith("image/"))
				return new Response(null, { status: 304, headers: imageHeaders });
			if (preview && usablePreview(source, preview)) {
				mark?.("previewHitAtMs");
				return fileResponse(
					source,
					{ body: preview.stream(), size: preview.size },
					imageHeaders,
				);
			}
		} finally {
			if (preview && !preview.bodyUsed) await preview.cancel().catch(() => {});
		}
	}

	mark?.("storageGetStartAtMs");
	const object = await storage.get(key);
	mark?.("storageGetEndAtMs");
	if (!object)
		return new Response(null, { status: 404, headers: privateNoStore });
	const content = await attachmentImageBody(object, width, mark);
	if (!content)
		return new Response(null, { status: 413, headers: privateNoStore });
	if (previewKey && content.resized) {
		mark?.("previewGeneratedAtMs");
		const { body } = content;
		const { contentType } = object;
		bestEffortWork.defer(async () => {
			await storage.put(previewKey, body, {
				contentType,
				visibility: "private",
				cacheControl: "private, max-age=31536000, immutable",
			});
		});
	}
	return fileResponse(object, content, imageHeaders);
}

function fileResponse(
	source: StorageObject,
	content: ImageBody,
	imageHeaders: Record<string, string>,
) {
	const mimeType = attachmentType(source.contentType);
	const image = mimeType.startsWith("image/");
	const name = safeAttachmentName(
		source.metadata?.filename ?? source.key.split("/").at(-1) ?? "attachment",
	);
	const { body, size, retry } = content;
	return new Response(body, {
		headers: {
			...(image && !retry ? imageHeaders : privateNoStore),
			"content-type": mimeType,
			"content-length": String(size),
			"content-disposition": `${image ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(name).replace(/'/g, "%27")}`,
			"x-content-type-options": "nosniff",
			"content-security-policy": "sandbox; default-src 'none'",
		},
	});
}
