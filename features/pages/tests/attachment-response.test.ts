import { expect, spyOn, test } from "bun:test";
import { createMemoryStorage } from "@beignet/core/ports";
import { createRecordingBestEffortWork } from "@beignet/core/testing";
import sharp from "sharp";
import { documentFixture } from "@/features/documents/tests/helpers";
import type { ImagePreviewWidth } from "../image-previews";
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

test("display-sized previews preserve originals, authorize every hit and scope validators to the width", async () => {
	const f = await documentFixture();
	try {
		const store = createMemoryStorage();
		f.ctx.ports.storage = store;
		const key = `pages/${f.workspaceId}/${f.page.id}/${crypto.randomUUID()}`;
		const bytes = await sharp({
			create: { width: 640, height: 400, channels: 4, background: "#3685a988" },
		})
			.png()
			.toBuffer();
		await store.put(key, bytes, {
			contentType: "image/png",
			visibility: "private",
		});
		const phases: string[] = [];
		const read = (width?: ImagePreviewWidth, tag: string | null = null) => {
			phases.length = 0;
			return readAttachmentResponse(f.ctx, key, tag, width, (phase) =>
				phases.push(phase),
			);
		};
		const access = ["accessStartAtMs", "accessEndAtMs"];
		const readPhases = [...access, "storageGetStartAtMs", "storageGetEndAtMs"];
		const original = await read();
		expect(phases).toEqual(readPhases);
		expect(original.bodyUsed).toBe(false);
		expect(Buffer.from(await original.arrayBuffer())).toEqual(bytes);
		const preview = await read(160, original.headers.get("etag"));
		expect(phases).toEqual([
			...access,
			"previewLookupStartAtMs",
			"previewLookupEndAtMs",
			"storageGetStartAtMs",
			"storageGetEndAtMs",
			"previewReadStartAtMs",
			"previewReadEndAtMs",
			"previewDecodeStartAtMs",
			"previewResizeStartAtMs",
			"previewEndAtMs",
			"previewGeneratedAtMs",
		]);
		expect(preview.status).toBe(200);
		const scaled = Buffer.from(await preview.arrayBuffer());
		expect(preview.headers.get("content-length")).toBe(String(scaled.length));
		expect(scaled.length).toBeLessThan(bytes.length);
		expect(await sharp(scaled).metadata()).toMatchObject({
			width: 160,
			height: 100,
			format: "png",
			hasAlpha: true,
		});
		const etag = preview.headers.get("etag");
		expect(etag).toBeTruthy();
		expect(etag).not.toBe(original.headers.get("etag"));
		const get = spyOn(store, "get");
		expect((await read(160, etag)).status).toBe(304);
		expect(phases).toEqual([
			...access,
			"storageStatStartAtMs",
			"storageStatEndAtMs",
		]);
		expect(get).not.toHaveBeenCalled();
		expect((await read(288, etag)).status).toBe(200);
		expect(Buffer.from(await (await read(768)).arrayBuffer())).toEqual(bytes);
		await f.ctx.ports.pages.setDeletedByIds(
			f.scope,
			[f.page.id],
			new Date().toISOString(),
		);
		const stat = spyOn(store, "stat");
		expect((await read(160, etag)).status).toBe(404);
		expect(phases).toEqual(access);
		expect(stat).not.toHaveBeenCalled();
		await f.ctx.ports.pages.setDeletedByIds(f.scope, [f.page.id], null);
		await store.delete(key);
		expect((await read(160, etag)).status).toBe(404);
	} finally {
		await f.database.close();
	}
});

test("a private preview is reusable only through the authorized original at the requested width", async () => {
	const f = await documentFixture();
	try {
		const store = createMemoryStorage();
		const work = createRecordingBestEffortWork();
		f.ctx.ports.storage = store;
		f.ctx.ports.bestEffortWork = work.bestEffortWork;
		const key = `pages/${f.workspaceId}/${f.page.id}/${crypto.randomUUID()}`;
		const bytes = await sharp({
			create: { width: 800, height: 400, channels: 3, background: "navy" },
		})
			.png()
			.toBuffer();
		await store.put(key, bytes, {
			contentType: "image/png",
			visibility: "private",
			metadata: { filename: "private map.png" },
		});
		const put = spyOn(store, "put");
		const first = await readAttachmentResponse(f.ctx, key, null, 160);
		const scaled = Buffer.from(await first.arrayBuffer());
		expect(scaled.length).toBeLessThan(bytes.length);
		expect(put).not.toHaveBeenCalled();
		expect(work.pending).toHaveLength(1);
		await work.flush();
		const cacheKey = put.mock.calls[0][0];
		expect(cacheKey).not.toStartWith("pages/");
		expect(await store.stat(cacheKey)).toMatchObject({
			contentType: "image/png",
			visibility: "private",
			size: scaled.length,
		});
		// Blob GET reports whole seconds even when the source stat includes milliseconds.
		const source = await store.stat(key);
		const cached = await store.get(cacheKey);
		if (!source || !cached) throw new Error("Missing stored image");
		source.lastModified.setTime(1750);
		cached.lastModified.setTime(1000);
		spyOn(store, "stat").mockResolvedValueOnce(source);
		const get = spyOn(store, "get").mockResolvedValueOnce(cached);
		const phases: string[] = [];
		const hit = await readAttachmentResponse(f.ctx, key, null, 160, (phase) =>
			phases.push(phase),
		);
		expect(phases).toContain("previewHitAtMs");
		expect(phases).not.toContain("previewDecodeStartAtMs");
		expect(get.mock.calls).toEqual([[cacheKey]]);
		expect(work.pending).toHaveLength(0);
		expect(hit.bodyUsed).toBe(false);
		expect(Buffer.from(await hit.arrayBuffer())).toEqual(scaled);
		expect([...hit.headers]).toEqual([...first.headers]);
		expect(hit.headers.get("content-disposition")).toContain(
			"private%20map.png",
		);
		expect(
			(await readAttachmentResponse(f.ctx, key, hit.headers.get("etag"), 160))
				.status,
		).toBe(304);
		expect(get).toHaveBeenCalledTimes(1);
		const wider = await readAttachmentResponse(f.ctx, key, null, 288);
		expect((await sharp(await wider.arrayBuffer()).metadata()).width).toBe(288);
		await work.flush();
		expect(put.mock.calls[1][0]).not.toBe(cacheKey);
		expect(
			Buffer.from(
				await (await readAttachmentResponse(f.ctx, key, null)).arrayBuffer(),
			),
		).toEqual(bytes);

		get.mockClear();
		expect((await readAttachmentResponse(f.ctx, cacheKey, null)).status).toBe(
			404,
		);
		await f.ctx.ports.pages.setDeletedByIds(
			f.scope,
			[f.page.id],
			new Date().toISOString(),
		);
		expect((await readAttachmentResponse(f.ctx, key, null, 160)).status).toBe(
			404,
		);
		expect(get).not.toHaveBeenCalled();
		await f.ctx.ports.pages.setDeletedByIds(f.scope, [f.page.id], null);
		await store.delete(key);
		const cachedObject = await store.get(cacheKey);
		get.mockResolvedValueOnce(cachedObject);
		const orphan = await readAttachmentResponse(f.ctx, key, null, 160);
		expect(orphan.status).toBe(404);
		expect(orphan.headers.get("cache-control")).toBe("private, no-store");
		expect(cachedObject?.bodyUsed).toBe(true);
	} finally {
		await f.database.close();
	}
});

test("optional preview storage failures do not prevent delivery or a later retry", async () => {
	const f = await documentFixture();
	try {
		const store = createMemoryStorage();
		const work = createRecordingBestEffortWork();
		f.ctx.ports.storage = store;
		f.ctx.ports.bestEffortWork = work.bestEffortWork;
		const key = `pages/${f.workspaceId}/${f.page.id}/photo`;
		const bytes = await sharp({
			create: { width: 800, height: 400, channels: 3, background: "green" },
		})
			.jpeg()
			.toBuffer();
		await store.put(key, bytes, { contentType: "image/jpeg" });
		const get = spyOn(store, "get").mockRejectedValueOnce(
			new Error("lookup failed"),
		);
		const put = spyOn(store, "put").mockRejectedValueOnce(
			new Error("write failed"),
		);
		const first = await readAttachmentResponse(f.ctx, key, null, 160);
		expect(first.status).toBe(200);
		const scaled = Buffer.from(await first.arrayBuffer());
		expect(scaled.length).toBeLessThan(bytes.length);
		await expect(work.flush()).rejects.toThrow("write failed");
		const next = await readAttachmentResponse(f.ctx, key, null, 160);
		expect(Buffer.from(await next.arrayBuffer())).toEqual(scaled);
		await work.flush();
		expect(put).toHaveBeenCalledTimes(2);
		get.mockClear();
		const hit = await readAttachmentResponse(f.ctx, key, null, 160);
		expect(Buffer.from(await hit.arrayBuffer())).toEqual(scaled);
		expect(get).toHaveBeenCalledTimes(1);
		expect(work.pending).toHaveLength(0);
	} finally {
		await f.database.close();
	}
});

test("previews use the oriented JPEG dimensions and preserve animated WebP and GIF bytes", async () => {
	const f = await documentFixture();
	try {
		const store = createMemoryStorage();
		f.ctx.ports.storage = store;
		const key = `pages/${f.workspaceId}/${f.page.id}/${crypto.randomUUID()}`;
		const rotated = await sharp({
			create: { width: 120, height: 480, channels: 3, background: "purple" },
		})
			.jpeg()
			.withMetadata({ orientation: 6 })
			.toBuffer();
		await store.put(key, rotated, {
			contentType: "image/jpeg",
			visibility: "private",
		});
		const r = await readAttachmentResponse(f.ctx, key, null, 160);
		expect(await sharp(await r.arrayBuffer()).metadata()).toMatchObject({
			format: "jpeg",
			width: 160,
			height: 40,
		});
		for (const format of ["webp", "gif"] as const) {
			const frame = { width: 400, height: 100, channels: 3 as const };
			const frames = Buffer.concat([
				Buffer.alloc(400 * 100 * 3, 0),
				Buffer.alloc(400 * 100 * 3, 255),
			]);
			const animation = await sharp(frames, {
				raw: { ...frame, height: 200, pageHeight: 100 },
			})
				.toFormat(format, { delay: [100, 100] })
				.toBuffer();
			expect((await sharp(animation).metadata()).pages).toBe(2);
			const animationKey = `${key}.${format}`;
			await store.put(animationKey, animation, {
				contentType: `image/${format}`,
				visibility: "private",
			});
			expect(
				Buffer.from(
					await (
						await readAttachmentResponse(f.ctx, animationKey, null, 160)
					).arrayBuffer(),
				),
			).toEqual(animation);
		}
	} finally {
		await f.database.close();
	}
});

test("a preview cancels the source when streamed bytes exceed the advertised limit", async () => {
	const f = await documentFixture();
	try {
		const store = createMemoryStorage();
		f.ctx.ports.storage = store;
		const key = `pages/${f.workspaceId}/${f.page.id}/oversized.png`;
		await store.put(key, new Uint8Array([1]), {
			contentType: "image/png",
			visibility: "private",
		});
		const object = await store.get(key);
		if (!object) throw new Error("Missing image fixture");
		const chunk = new Uint8Array(64 * 1024);
		let cancelled = false;
		// The object reports one byte. The stream can provide more than 10 MiB.
		let chunksLeft = 170;
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (chunksLeft-- > 0) controller.enqueue(chunk);
				else controller.close();
			},
			cancel() {
				cancelled = true;
			},
		});
		spyOn(store, "get").mockResolvedValue({ ...object, stream: () => stream });
		const response = await readAttachmentResponse(f.ctx, key, null, 288);
		expect(response.status).toBe(413);
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(response.headers.get("etag")).toBeNull();
		expect(cancelled).toBe(true);
		expect(stream.locked).toBe(false);
	} finally {
		await f.database.close();
	}
});
