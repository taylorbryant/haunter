import "@beignet/core/server-only";
import type { StorageObject, StorageObjectBody } from "@beignet/core/ports";
import { MAX_ATTACHMENT_BYTES } from "../attachments";
import type { ImagePreviewWidth } from "../image-previews";
import { readAttachmentBytes } from "./read-attachment-bytes";

// Limit the number of source buffers and native decodes held by one function instance.
const waiting: Array<() => void> = [];
let active = 0;
const MAX_ACTIVE = 3;

export type PreviewPhase =
	| "previewReadStartAtMs"
	| "previewReadEndAtMs"
	| "previewDecodeStartAtMs"
	| "previewResizeStartAtMs"
	| "previewEndAtMs";

export type ImageBody =
	| { body: BodyInit; size: number; retry?: boolean; resized?: false }
	| { body: Buffer<ArrayBuffer>; size: number; resized: true; retry?: never };

export function canResizeImage({ contentType, size }: StorageObject) {
	return (
		size <= MAX_ATTACHMENT_BYTES &&
		(contentType === "image/jpeg" ||
			contentType === "image/png" ||
			contentType === "image/webp")
	);
}

export async function attachmentImageBody(
	object: StorageObjectBody,
	width: ImagePreviewWidth | undefined,
	mark?: (phase: PreviewPhase) => void,
): Promise<ImageBody | null> {
	const original = () => ({ body: object.stream(), size: object.size });
	const type = object.contentType;
	if (!width || !canResizeImage(object)) return original();

	// Under sustained load, stream the original and allow a later request to retry.
	if (waiting.length >= 12) return { ...original(), retry: true };
	if (active === MAX_ACTIVE)
		await new Promise<void>((resolve) => waiting.push(resolve));
	else active++;
	try {
		mark?.("previewReadStartAtMs");
		const source = await readAttachmentBytes(
			object,
			MAX_ATTACHMENT_BYTES,
			"reject",
		);
		mark?.("previewReadEndAtMs");
		if (!source) return null;
		const { bytes } = source;
		const fallback = { body: bytes, size: bytes.byteLength };
		// Only send recognized raster data to the native decoder. APNG retains animation.
		const raster =
			(type === "image/jpeg" &&
				bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) ||
			(type === "image/png" &&
				bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" &&
				!bytes.includes("acTL")) ||
			(type === "image/webp" &&
				bytes.toString("ascii", 0, 4) === "RIFF" &&
				bytes.toString("ascii", 8, 12) === "WEBP");
		if (!raster) return fallback;
		mark?.("previewDecodeStartAtMs");
		try {
			const { default: sharp } = await import("sharp");
			const image = sharp(bytes, {
				limitInputPixels: 16_000_000,
				failOn: "warning",
			});
			const info = await image.metadata();
			if ((info.pages ?? 1) > 1 || info.autoOrient.width <= width)
				return fallback;
			mark?.("previewResizeStartAtMs");
			const resized = await image
				.autoOrient()
				.resize({ width, withoutEnlargement: true })
				.timeout({ seconds: 5 })
				.toBuffer();
			return resized.byteLength < bytes.byteLength
				? { body: resized, size: resized.byteLength, resized: true }
				: fallback;
		} catch {
			// Ordinary image reads still work when a decoder cannot produce a preview.
			return { ...fallback, retry: true };
		} finally {
			mark?.("previewEndAtMs");
		}
	} finally {
		const next = waiting.shift();
		if (next) next();
		else active--;
	}
}
