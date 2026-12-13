import {
	createBlockSpec,
	imageParse,
	imageRender,
	imageToExternalHTML,
} from "@blocknote/core";
import { attachmentKey } from "../../attachments";
import { IMAGE_PREVIEW_WIDTHS, imageDimensions } from "../../image-previews";
import { imageBlockConfig } from "../../lib/image-block-config";

const renderImage = imageRender();
const exportImage = imageToExternalHTML();
// BlockNote types the stock helpers against exactly its built-in editor
// schema. Our image spec extends that schema with two optional attributes.
type StockImageEditor = Parameters<typeof renderImage>[1];

function reserveImageSpace(
	view: ReturnType<typeof renderImage>,
	width: number,
	aspectRatio: string,
) {
	const img = view.dom.querySelector("img");
	if (!img) return;
	// BlockNote's wrapper still controls live resizing. Keep the original
	// ratio even when the preview rounds its height to a whole pixel.
	view.dom.style.width = `${width}px`;
	view.dom.style.maxWidth = "100%";
	img.style.aspectRatio = aspectRatio;
	img.style.objectFit = "contain";
	img.style.background = "var(--muted)";
	const clear = () => {
		img.style.background = "";
	};
	img.addEventListener("load", clear, { once: true });
	img.addEventListener("error", clear, { once: true });
}

export const privateImageBlock = createBlockSpec(imageBlockConfig, {
	meta: { fileBlockAccept: ["image/*"] },
	runsBefore: ["file"],
	parse: imageParse(),
	toExternalHTML(block, editor) {
		return exportImage(block, editor as unknown as StockImageEditor);
	},
	render(block, editor) {
		const imageEditor = editor as unknown as StockImageEditor;
		const original = block.props.url;
		if (this.renderType !== "nodeView" || !original || !block.props.showPreview)
			return renderImage(block, imageEditor);

		const size = imageDimensions(block.props);
		const previewWidth = block.props.previewWidth || size?.imageWidth;
		const aspectRatio = size && `${size.imageWidth} / ${size.imageHeight}`;
		const preview = (url: string) => {
			const view = renderImage(
				{ ...block, props: { ...block.props, url } },
				imageEditor,
			);
			if (previewWidth && aspectRatio)
				reserveImageSpace(view, previewWidth, aspectRatio);
			return view;
		};
		// Shared pages retain dimensions but use their own URL and permissions.
		if (!attachmentKey(original)) return preview(original);

		// The editor constructs node views before mounting them. Wait for layout
		// so even blocks without a saved width request the right file first.
		const dom = document.createElement("div");
		dom.style.display = "contents";
		if (previewWidth && aspectRatio) {
			// Match BlockNote's wrapper and caption before the first measurement.
			const frame = document.createElement("figure");
			frame.className = "bn-file-block-content-wrapper";
			frame.style.width = `${previewWidth}px`;
			frame.style.maxWidth = "100%";
			const placeholder = document.createElement("div");
			Object.assign(placeholder.style, {
				aspectRatio,
				background: "var(--muted)",
				borderRadius: "4px",
			});
			frame.append(placeholder);
			if (block.props.caption) {
				const caption = document.createElement("figcaption");
				caption.className = "bn-file-caption";
				caption.textContent = block.props.caption;
				frame.append(caption);
			}
			dom.append(frame);
		}
		let container: Element | null = null;
		let suppliedPixels = 0;
		let destroyImage: (() => void) | undefined;
		const resize = () => {
			const available = container?.clientWidth;
			if (!available) return;
			const pixels =
				Math.min(available, previewWidth || available) *
				(window.devicePixelRatio || 1);
			if (pixels <= suppliedPixels) return;
			const width = IMAGE_PREVIEW_WIDTHS.find(
				(candidate) => candidate >= pixels,
			);
			suppliedPixels = width ?? Infinity;
			// Project the URL into the displayed node only. BlockNote still uses
			// the canonical block for downloads, HTML serialization and editing.
			const url = width ? `${original}?width=${width}` : original;
			const image = preview(url);
			destroyImage?.();
			dom.replaceChildren(image.dom);
			destroyImage = image.destroy;
		};
		const observer = new ResizeObserver(resize);
		const frame = requestAnimationFrame(() => {
			container =
				dom.closest(".bn-block-group") ??
				editor.domElement ??
				dom.parentElement;
			if (container) observer.observe(container);
			resize();
		});
		window.addEventListener("resize", resize);
		return {
			dom,
			destroy() {
				cancelAnimationFrame(frame);
				window.removeEventListener("resize", resize);
				observer.disconnect();
				destroyImage?.();
			},
		};
	},
})();
