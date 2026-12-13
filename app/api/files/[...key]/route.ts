import "@/server/startup-origin";
import { parseImagePreviewWidth } from "@/features/pages/image-previews";
import { readAttachmentResponse } from "@/features/pages/lib/attachment-response";
import { getServer } from "@/server";
import { timeFirstRequest } from "@/server/first-request";
import { observeImagePreview } from "@/server/preview-metrics";

/** Cookie and embedded sessions both pass through request context and auth hooks. */
async function readFile(
	req: Request,
	{ params }: { params: Promise<{ key: string[] }> },
) {
	const { key: segments } = await params;
	const key = segments.join("/");
	const server = await getServer();
	return server
		.rawRoute({
			name: "pageAttachment.read",
			method: "GET",
			path: "/api/files/*key",
		})
		.handle(async ({ ctx }) => {
			if (!ctx.auth?.user.id || !ctx.tenant?.id)
				return new Response(null, {
					status: 404,
					headers: { "cache-control": "private, no-store" },
				});
			const limit = await ctx.ports.rateLimit.hit({
				key: `files:${ctx.auth.user.id}`,
				limit: 600,
				windowSec: 60,
			});
			if (!limit.allowed)
				return new Response(null, {
					status: 429,
					headers: {
						"cache-control": "private, no-store",
						...(limit.retryAfterSeconds && {
							"retry-after": String(limit.retryAfterSeconds),
						}),
					},
				});
			const width = parseImagePreviewWidth(
				new URL(req.url).searchParams.get("width"),
			);
			return observeImagePreview(width, (mark) =>
				readAttachmentResponse(
					ctx,
					key,
					req.headers.get("if-none-match"),
					width,
					mark,
				),
			);
		})(req);
}

export const GET = timeFirstRequest("files", readFile);
