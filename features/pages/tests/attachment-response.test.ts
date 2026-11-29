import { expect, spyOn, test } from "bun:test";
import { createMemoryStorage } from "@beignet/core/ports";
import { documentFixture } from "@/features/documents/tests/helpers";
import { readAttachmentResponse } from "../lib/attachment-response";

test("private images revalidate by immutable key without opening the body", async () => {
	const f = await documentFixture();
	try {
		const store = createMemoryStorage();
		f.ctx.ports.storage = store;
		const prefix = `pages/${f.workspaceId}/${f.page.id}/`;
		const key = prefix + crypto.randomUUID();
		const other = prefix + crypto.randomUUID();
		const bytes = new Uint8Array([1, 2, 3]);
		for (const path of [key, other])
			await store.put(path, bytes, {
				contentType: "image/png",
				visibility: "private",
				metadata: { filename: "Private image.png" },
			});
		const get = spyOn(store, "get");
		const stat = spyOn(store, "stat");
		const first = await readAttachmentResponse(f.ctx, key, null);
		expect(first.status).toBe(200);
		expect(new Uint8Array(await first.arrayBuffer())).toEqual(bytes);
		expect(first.headers.get("content-disposition")).toContain("inline;");
		expect(first.headers.get("content-type")).toBe("image/png");
		expect(first.headers.get("cache-control")).toBe("private, no-cache");
		expect(first.headers.get("vary")).toBe("Cookie, Authorization");
		expect(get).toHaveBeenCalledTimes(1);
		expect(stat).not.toHaveBeenCalled();
		const etag = first.headers.get("etag");
		if (!etag) throw new Error("Missing private image validator");
		for (const match of [etag, `"other", ${etag.replace(/^W\//, "")}`, "*"]) {
			const hit = await readAttachmentResponse(f.ctx, key, match);
			expect(hit.status).toBe(304);
			expect(hit.body).toBeNull();
			for (const header of ["etag", "cache-control", "vary"])
				expect(hit.headers.get(header)).toBe(first.headers.get(header));
		}
		expect(stat).toHaveBeenCalledTimes(3);
		expect(get).toHaveBeenCalledTimes(1);

		const miss = await readAttachmentResponse(f.ctx, other, etag);
		expect(miss.status).toBe(200);
		expect(miss.headers.get("etag")).not.toBe(etag);
		expect(new Uint8Array(await miss.arrayBuffer())).toEqual(bytes);
		expect(stat).toHaveBeenCalledTimes(3);

		await store.delete(key);
		const missing = await readAttachmentResponse(f.ctx, key, etag);
		expect(missing.status).toBe(404);
		expect(missing.headers.get("cache-control")).toBe("private, no-store");
		expect(missing.headers.get("etag")).toBeNull();
	} finally {
		await f.database.close();
	}
});

test("the stored MIME type determines which attachments can be cached inline", async () => {
	const f = await documentFixture();
	try {
		const store = createMemoryStorage();
		f.ctx.ports.storage = store;
		for (const contentType of ["application/pdf", "image/svg+xml"]) {
			const key = `pages/${f.workspaceId}/${f.page.id}/${crypto.randomUUID()}.png`;
			await store.put(key, new Uint8Array([1]), {
				contentType,
				visibility: "private",
			});
			const response = await readAttachmentResponse(f.ctx, key, "*");
			expect(response.status).toBe(200);
			expect(response.headers.get("content-disposition")).toContain(
				"attachment;",
			);
			expect(response.headers.get("cache-control")).toBe("private, no-store");
			expect(response.headers.get("etag")).toBeNull();
		}
	} finally {
		await f.database.close();
	}
});
