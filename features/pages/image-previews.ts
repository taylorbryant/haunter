// Stable URL variants bound the number of representations of any one upload.
export const IMAGE_PREVIEW_WIDTHS = [
	160, 288, 480, 768, 1024, 1536, 2048,
] as const;
export type ImagePreviewWidth = (typeof IMAGE_PREVIEW_WIDTHS)[number];

export function parseImagePreviewWidth(value: string | null) {
	return IMAGE_PREVIEW_WIDTHS.find((width) => String(width) === value);
}
