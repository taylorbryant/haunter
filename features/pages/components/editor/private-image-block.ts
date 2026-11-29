import {
	createBlockSpec,
	createImageBlockConfig,
	imageParse,
	imageRender,
	imageToExternalHTML,
} from "@blocknote/core";
import { attachmentKey } from "../../attachments";
import { IMAGE_PREVIEW_WIDTHS } from "../../image-previews";

const renderImage = imageRender();

export const privateImageBlock = createBlockSpec(createImageBlockConfig({}), {
	meta: { fileBlockAccept: ["image/*"] },
	runsBefore: ["file"],
	parse: imageParse(),
	toExternalHTML: imageToExternalHTML(),
	render(block, editor) {
		const original = block.props.url;
		if (
			this.renderType !== "nodeView" ||
			!attachmentKey(original) ||
			!block.props.showPreview
		)
			return renderImage(block, editor);

		// The editor constructs node views before mounting them. Wait for layout
		// so even blocks without a saved width request the right file first.
		const dom = document.createElement("div");
		dom.style.display = "contents";
		let container: Element | null = null;
		let suppliedPixels = 0;
		let destroyImage: (() => void) | undefined;
		const resize = () => {
			const available = container?.clientWidth;
			if (!available) return;
			const pixels =
				Math.min(available, block.props.previewWidth || available) *
				(window.devicePixelRatio || 1);
			if (pixels <= suppliedPixels) return;
			const width = IMAGE_PREVIEW_WIDTHS.find(
				(candidate) => candidate >= pixels,
			);
			suppliedPixels = width ?? Infinity;
			// Project the URL into the displayed node only. BlockNote still uses
			// the canonical block for downloads, HTML serialization and editing.
			const url = width ? `${original}?width=${width}` : original;
			const image = renderImage(
				{ ...block, props: { ...block.props, url } },
				editor,
			);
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
