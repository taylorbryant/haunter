import { expect, spyOn, test } from "bun:test";
import { createMemoryStorage } from "@beignet/core/ports";
import sharp from "sharp";
import * as Y from "yjs";
import {
	documentFixture,
	paragraph,
	seedFixtureBody,
} from "@/features/documents/tests/helpers";
import { projectPageBody } from "@/infra/documents/codec";
import { backfillImageDimensions } from "@/scripts/backfill-image-dimensions";
import { imageDimensions } from "../image-previews";

test("invalid or partial dimensions don't force an aspect ratio", () => {
	for (const width of [undefined, 0, -1, 0.2, Number.NaN, Infinity, "320"]) {
		expect(
			imageDimensions({ imageWidth: width, imageHeight: 240 }),
		).toBeUndefined();
		expect(
			imageDimensions({ imageWidth: 240, imageHeight: width }),
		).toBeUndefined();
	}
});

function image(id: string, url: string) {
	return {
		id,
		type: "image",
		props: { url, previewWidth: 160, caption: "Photo" },
		children: [],
	};
}

async function rotatedPhoto() {
	return sharp({
		create: { width: 640, height: 480, channels: 3, background: "blue" },
	})
		.jpeg()
		.withMetadata({ orientation: 6 })
		.toBuffer();
}

test("backfill measures a private original once, preserves nested blocks and skips unrelated objects", async () => {
	const f = await documentFixture();
	try {
		const store = createMemoryStorage();
		f.ctx.ports.storage = store;
		const prefix = `pages/${f.workspaceId}/${f.page.id}/`;
		const key = `${prefix}photo.jpg`;
		const url = `/api/files/${key}`;
		await store.put(key, await rotatedPhoto(), {
			contentType: "image/jpeg",
			visibility: "private",
		});
		await store.put(`${prefix}broken`, new Uint8Array([1]), {
			contentType: "image/png",
			visibility: "private",
		});
		const get = spyOn(store, "get");
		const sized = image("sized", url);
		await seedFixtureBody(f, [
			{ ...paragraph("Parent"), children: [image("nested", url)] },
			image("copy", url),
			{ ...sized, props: { ...sized.props, imageWidth: 24, imageHeight: 16 } },
			image("external", "https://example.com/photo.jpg"),
			image("foreign", `/api/files/pages/elsewhere/${f.page.id}/photo.jpg`),
			image("missing", `/api/files/${prefix}missing`),
			image("corrupt", `/api/files/${prefix}broken`),
		]);
		const read = () => f.ctx.ports.documents.find(f.scope, f.page.id);
		const original = await read();
		expect(await backfillImageDimensions(f.ctx)).toEqual({
			images: 2,
			skipped: 2,
			pages: 1,
			updated: 0,
			conflicts: 0,
		});
		expect(await read()).toEqual(original);
		expect(get).toHaveBeenCalledTimes(3);
		expect(await backfillImageDimensions(f.ctx, true)).toMatchObject({
			updated: 1,
		});
		const saved = await read();
		if (!original || !saved) throw new Error("Missing fixture document");
		expect(saved.revision).toBe(original.revision + 1);
		expect(saved.generation).toBe(original.generation);
		const doc = new Y.Doc();
		try {
			Y.applyUpdate(doc, saved.state);
			const blocks = projectPageBody(doc);
			const expected = {
				url,
				imageWidth: 480,
				imageHeight: 640,
				previewWidth: 160,
				caption: "Photo",
			};
			expect(blocks[0]?.children[0]?.props).toMatchObject(expected);
			expect(blocks[1]?.props).toMatchObject(expected);
			expect(blocks[2]?.props).toMatchObject({
				imageWidth: 24,
				imageHeight: 16,
			});
			const page = await f.ctx.ports.pages.findById(f.scope, f.page.id);
			expect(page?.content).toEqual(JSON.parse(JSON.stringify(blocks)));
		} finally {
			doc.destroy();
		}
		expect(await backfillImageDimensions(f.ctx, true)).toMatchObject({
			images: 0,
			updated: 0,
		});
		expect(await read()).toEqual(saved);
	} finally {
		await f.database.close();
	}
});

test("backfill skips a page edited while its original is being read", async () => {
	const f = await documentFixture();
	try {
		const store = createMemoryStorage();
		f.ctx.ports.storage = store;
		const key = `pages/${f.workspaceId}/${f.page.id}/photo.jpg`;
		await store.put(key, await rotatedPhoto(), {
			contentType: "image/jpeg",
			visibility: "private",
		});
		await seedFixtureBody(f, [image("photo", `/api/files/${key}`)]);
		const get = store.get.bind(store);
		spyOn(store, "get").mockImplementationOnce(async (key) => {
			await f.ctx.ports.documents.patchBlockProps(f.scope, {
				pageId: f.page.id,
				blockId: "photo",
				blockType: "image",
				props: { caption: "Edited" },
			});
			return get(key);
		});
		expect(await backfillImageDimensions(f.ctx, true)).toMatchObject({
			conflicts: 1,
			updated: 0,
		});
		const page = await f.ctx.ports.pages.findById(f.scope, f.page.id);
		expect(page?.content[0]?.props.caption).toBe("Edited");
		expect(page?.content[0]?.props.imageWidth).toBeUndefined();
	} finally {
		await f.database.close();
	}
});
