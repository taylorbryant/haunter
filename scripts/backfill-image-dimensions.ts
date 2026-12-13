import { parseArgs } from "node:util";
import {
	assertValidStorageKey,
	requireTenantScope,
	tenantScopeId,
} from "@beignet/core/ports";
import sharp from "sharp";
import * as Y from "yjs";
import type { AppContext } from "@/app-context";
import { PAGE_BODY_FRAGMENT } from "@/features/documents/model";
import {
	attachmentKey,
	MAX_ATTACHMENT_BYTES,
} from "@/features/pages/attachments";
import { imageDimensions } from "@/features/pages/image-previews";
import { checkpointPageBeforeWrite } from "@/features/pages/lib/checkpoint-page";
import { extractPageSearchText } from "@/features/pages/lib/extract-page-text";
import { readAttachmentBytes } from "@/features/pages/lib/read-attachment-bytes";
import { validateDocumentState } from "@/infra/documents/validate-update";

async function measureOriginal(ctx: AppContext, key: string) {
	assertValidStorageKey(key);
	const object = await ctx.ports.storage.get(key);
	if (
		object?.visibility !== "private" ||
		!object.contentType?.startsWith("image/") ||
		object.size > MAX_ATTACHMENT_BYTES
	)
		return;
	const file = await readAttachmentBytes(
		object,
		MAX_ATTACHMENT_BYTES,
		"reject",
	);
	if (!file) return;
	const { autoOrient } = await sharp(file.bytes).metadata();
	return imageDimensions({
		imageWidth: autoOrient.width,
		imageHeight: autoOrient.height,
	});
}

// Operator-only, one workspace at a time. Never fetch remote URLs or rewrite
// the whole document from its JSON projection. Original upload keys are immutable.
export async function backfillImageDimensions(ctx: AppContext, apply = false) {
	const scope = requireTenantScope(ctx);
	const prefix = `pages/${tenantScopeId(scope)}/`;
	const pages = await ctx.ports.pages.listMetaByWorkspace(scope);
	const live = new Set(pages.map((page) => page.id));
	const sizes = new Map<string, ReturnType<typeof imageDimensions>>();
	const stats = { images: 0, skipped: 0, pages: 0, updated: 0, conflicts: 0 };
	for (const { id: pageId } of pages) {
		const stored = await ctx.ports.documents.find(scope, pageId);
		if (!stored) continue;
		const doc = new Y.Doc();
		try {
			Y.applyUpdate(doc, stored.state);
			let changed = false;
			for (const node of doc
				.getXmlFragment(PAGE_BODY_FRAGMENT)
				.createTreeWalker(() => true)) {
				if (!(node instanceof Y.XmlElement) || node.nodeName !== "image")
					continue;
				const image: Y.XmlElement<Record<string, string | number>> = node;
				const props = image.getAttributes();
				if (imageDimensions(props) || typeof props.url !== "string") continue;
				const key = attachmentKey(props.url);
				if (!key?.startsWith(prefix)) continue;
				const [source, object, ...extra] = key.slice(prefix.length).split("/");
				if (!source || !live.has(source) || !object || extra.length) continue;
				if (!sizes.has(key))
					sizes.set(
						key,
						await measureOriginal(ctx, key).catch(() => undefined),
					);
				const size = sizes.get(key);
				if (!size) {
					stats.skipped++;
					continue;
				}
				image.setAttribute("imageWidth", size.imageWidth);
				image.setAttribute("imageHeight", size.imageHeight);
				stats.images++;
				changed = true;
			}
			if (!changed) continue;
			const state = Y.encodeStateAsUpdate(doc);
			const content = validateDocumentState(doc, state);
			stats.pages++;
			if (!apply) continue;
			// Storage reads happen outside the transaction. Skip any page
			// edited, restored or trashed while we measured its images.
			const updated = await ctx.ports.uow.transaction(async (tx) => {
				const page = await tx.pages.findMetaById(scope, pageId);
				const current = await tx.documents.find(scope, pageId);
				if (
					page?.deletedAt !== null ||
					current?.revision !== stored.revision ||
					current.generation !== stored.generation
				)
					return false;
				await checkpointPageBeforeWrite(tx, scope, pageId, null);
				await tx.documents.commit(scope, {
					pageId,
					baseRevision: stored.revision,
					generation: stored.generation,
					state,
					contentJson: JSON.stringify(content),
					searchText: extractPageSearchText(content),
				});
				return true;
			});
			if (updated) stats.updated++;
			else stats.conflicts++;
		} finally {
			doc.destroy();
		}
	}
	return stats;
}

if (import.meta.main) {
	const { values } = parseArgs({
		args: Bun.argv.slice(2),
		options: {
			workspace: { type: "string" },
			apply: { type: "boolean", default: false },
		},
	});
	if (!values.workspace)
		throw new Error("Specify --workspace <workspace-id> [--apply]");
	const { getServer } = await import("@/server");
	const app = await getServer();
	try {
		const ctx = await app.createServiceContext({ tenantId: values.workspace });
		console.log({
			dryRun: !values.apply,
			...(await backfillImageDimensions(ctx, values.apply)),
		});
	} finally {
		await app.stop();
	}
}
