import { z } from "zod";

const milliseconds = z.number().int().min(0).max(120_000);

// Keep the ingestion boundary closed to paths, free text and identifiers.
export const WorkspaceSampleSchema = z.strictObject({
	entry: z.enum(["home", "tasks", "page", "canvas", "canvases", "trash"]),
	viewport: z.enum(["narrow", "wide"]),
	ttfbMs: milliseconds,
	lcpMs: milliseconds.optional(),
	inpMs: milliseconds.optional(),
	cls: z.number().min(0).max(100).optional(),
	editableMs: milliseconds.optional(),
	canvasMs: milliseconds.optional(),
	blocks: z.enum(["under100", "100-999", "1000plus"]).optional(),
});

export type WorkspaceSample = z.infer<typeof WorkspaceSampleSchema>;
export const RecordedSchema = z.object({ recorded: z.literal(true) });
