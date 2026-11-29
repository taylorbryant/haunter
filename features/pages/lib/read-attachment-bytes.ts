import "@beignet/core/server-only";
import type { StorageObjectBody } from "@beignet/core/ports";

/** Enforce the byte budget on the stream even if storage metadata is stale. */
export async function readAttachmentBytes(
	object: StorageObjectBody,
	limit: number,
	overflow: "reject" | "truncate",
) {
	const reader = object.stream().getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) return { bytes: Buffer.concat(chunks, size), truncated: false };
			const remaining = limit - size;
			if (value.byteLength > remaining) {
				if (overflow === "reject") return null;
				chunks.push(value.subarray(0, remaining));
				return { bytes: Buffer.concat(chunks, limit), truncated: true };
			}
			if (value.byteLength) chunks.push(value);
			size += value.byteLength;
		}
	} finally {
		try {
			await reader.cancel();
		} finally {
			reader.releaseLock();
		}
	}
}
