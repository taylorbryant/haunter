import { createHash } from "node:crypto";
import type { AppContext } from "@/app-context";
import { ATTACHMENT_CONTENT_TYPES, safeAttachmentName } from "../attachments";
import type { ImagePreviewWidth } from "../image-previews";
import { canReadAttachment } from "./attachment-access";
import {
	attachmentImageBody,
	type PreviewPhase,
} from "./resize-attachment-image";

function attachmentType(type?: string) {
	return type && ATTACHMENT_CONTENT_TYPES.includes(type)
		? type
		: "application/octet-stream";
}

const privateNoStore = { "cache-control": "private, no-store" };

export type AttachmentPhase =
	| "accessStartAtMs"
	| "accessEndAtMs"
	| "storageStatStartAtMs"
	| "storageStatEndAtMs"
	| "storageGetStartAtMs"
	| "storageGetEndAtMs"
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
	const tag = `"${createHash("sha256").update(representation).digest("base64url")}"`;
	const imageHeaders = {
		"cache-control": "private, no-cache",
		etag: `W/${tag}`,
		vary: "Cookie, Authorization",
	};
	if (
		ifNoneMatch?.trim() === "*" ||
		ifNoneMatch
			?.split(",")
			.some((entry) => entry.trim().replace(/^W\//, "") === tag)
	) {
		mark?.("storageStatStartAtMs");
		const metadata = await ctx.ports.storage.stat(key);
		mark?.("storageStatEndAtMs");
		if (!metadata)
			return new Response(null, { status: 404, headers: privateNoStore });
		if (attachmentType(metadata.contentType).startsWith("image/"))
			return new Response(null, { status: 304, headers: imageHeaders });
	}

	mark?.("storageGetStartAtMs");
	const object = await ctx.ports.storage.get(key);
	mark?.("storageGetEndAtMs");
	if (!object)
		return new Response(null, { status: 404, headers: privateNoStore });
	const mimeType = attachmentType(object.contentType);
	const image = mimeType.startsWith("image/");
	const name = safeAttachmentName(
		object.metadata?.filename ?? key.split("/").at(-1) ?? "attachment",
	);
	const content = await attachmentImageBody(object, width, mark);
	if (!content)
		return new Response(null, { status: 413, headers: privateNoStore });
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
