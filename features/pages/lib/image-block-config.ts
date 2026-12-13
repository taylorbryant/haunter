import { createImageBlockConfig } from "@blocknote/core";

const image = createImageBlockConfig({});

// Both BlockNote editors and the Yjs projection must retain these props.
// previewWidth is a user-controlled display size, independent of the source.
export const imageBlockConfig = {
	...image,
	propSchema: {
		...image.propSchema,
		imageWidth: { default: undefined, type: "number" },
		imageHeight: { default: undefined, type: "number" },
	},
} as const;
