// Stable URL variants bound the number of representations of any one upload.
export const IMAGE_PREVIEW_WIDTHS = [
	160, 288, 480, 768, 1024, 1536, 2048,
] as const;
export type ImagePreviewWidth = (typeof IMAGE_PREVIEW_WIDTHS)[number];

export function parseImagePreviewWidth(value: string | null) {
	return IMAGE_PREVIEW_WIDTHS.find((width) => String(width) === value);
}

export function imageDimensions(props: {
	imageWidth?: unknown;
	imageHeight?: unknown;
}) {
	const { imageWidth, imageHeight } = props;
	if (
		typeof imageWidth !== "number" ||
		typeof imageHeight !== "number" ||
		!Number.isSafeInteger(imageWidth) ||
		!Number.isSafeInteger(imageHeight) ||
		imageWidth <= 0 ||
		imageHeight <= 0
	)
		return;
	return { imageWidth, imageHeight };
}
