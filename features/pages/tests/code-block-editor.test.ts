import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import type { BlockNoteEditor as BlockNoteEditorType } from "@blocknote/core";
import { act, waitFor, within } from "@testing-library/react/pure";
import userEvent from "@testing-library/user-event";
import * as Y from "yjs";
import { PAGE_BODY_FRAGMENT } from "@/features/documents/model";
import { installTestDom, uninstallTestDom } from "@/tests/setup-dom";

type EditorSchemaModule = typeof import("../components/editor/schema");
type Editor = BlockNoteEditorType<
	EditorSchemaModule["editorSchema"]["blockSchema"],
	EditorSchemaModule["editorSchema"]["inlineContentSchema"]
>;
let BlockNoteEditor: typeof import("@blocknote/core").BlockNoteEditor;
let blocksToYDoc: typeof import("@blocknote/core/yjs").blocksToYDoc;
let withCollaboration: typeof import("@blocknote/core/yjs").withCollaboration;
let editorSchema: EditorSchemaModule["editorSchema"];
const editors: Editor[] = [];
const docs: Y.Doc[] = [];

beforeAll(async () => {
	installTestDom();
	// Happy DOM has no layout hit testing for BlockNote's hover side menu.
	document.elementsFromPoint = () => [];
	// Match next.config.js: the editor and its plugins must share the same
	// ProseMirror view classes instead of Bun's nested dependency copies.
	const view = await import("prosemirror-view");
	await mock.module("@tiptap/pm/view", () => view);
	({ BlockNoteEditor } = await import("@blocknote/core"));
	({ blocksToYDoc, withCollaboration } = await import("@blocknote/core/yjs"));
	({ editorSchema } = await import("../components/editor/schema"));
});

afterEach(async () => {
	await act(async () => {
		for (const editor of editors.splice(0)) editor._tiptapEditor.destroy();
	});
	for (const doc of docs.splice(0)) doc.destroy();
	document.body.replaceChildren();
});
afterAll(uninstallTestDom);

function mountEditor(editor: Editor) {
	editors.push(editor);
	const container = document.createElement("div");
	document.body.append(container);
	editor.mount(container);
	return container;
}

function typeText(editor: Editor, text: string) {
	for (const character of text) {
		const view = editor.prosemirrorView;
		const { from, to } = view.state.selection;
		const insert = () => view.state.tr.insertText(character, from, to);
		const handled = view.someProp("handleTextInput", (handler) =>
			handler(view, from, to, character, insert),
		);
		if (!handled) view.dispatch(insert());
	}
}

function pressEnter(editor: Editor) {
	const view = editor.prosemirrorView;
	view.someProp("handleKeyDown", (handler) =>
		handler(view, new KeyboardEvent("keydown", { key: "Enter" })),
	);
}

function reopenDocument(source: Y.Doc) {
	const doc = new Y.Doc();
	docs.push(doc);
	Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
	const editor = BlockNoteEditor.create(
		withCollaboration({
			schema: editorSchema,
			collaboration: {
				fragment: doc.getXmlFragment(PAGE_BODY_FRAGMENT),
				user: { name: "Test", color: "#a78bfa" },
			},
		}),
	);
	return { doc, editor, container: mountEditor(editor) };
}

async function mountCodeMenuEditor(onlyCode = false) {
	const editor = BlockNoteEditor.create({
		schema: editorSchema,
		initialContent: [
			{ id: "code", type: "codeBlock", content: "SELECT 1;\nSELECT 2;" },
			...(onlyCode
				? []
				: [
						{ id: "following", type: "paragraph" as const, content: "Keep me" },
					]),
		],
	});
	await act(async () => {
		mountEditor(editor);
	});
	const user = userEvent.setup({ document });
	return { editor, user, ui: within(document.body) };
}

test("code menu deletes its whole block, preserves other selected blocks, and supports undo", async () => {
	const { editor, user, ui } = await mountCodeMenuEditor();
	const before = editor.document;
	editor.setSelection("code", "following");
	await user.click(ui.getByRole("button", { name: "Code block options" }));
	await user.click(ui.getByRole("menuitem", { name: "Delete" }));
	expect(editor.getBlock("code")).toBeUndefined();
	expect(editor.getBlock("following")).toEqual(before[1]);
	expect(ui.queryByRole("menu")).toBeNull();
	await act(async () => {
		editor.undo();
	});
	expect(editor.document).toEqual(before);
});

test("deleting the last code block leaves an editable paragraph", async () => {
	const { editor, user, ui } = await mountCodeMenuEditor(true);
	await user.click(ui.getByRole("button", { name: "Code block options" }));
	await user.click(ui.getByRole("menuitem", { name: "Delete" }));
	expect(editor.getBlock("code")).toBeUndefined();
	expect(editor.document[0]?.type).toBe("paragraph");
	typeText(editor, "New text");
	expect(editor.document[0]?.content).toEqual([
		{ type: "text", text: "New text", styles: {} },
	]);
});

test("code options support keyboard dismissal and disappear when editing is disabled", async () => {
	const { editor, user, ui } = await mountCodeMenuEditor();
	const trigger = ui.getByRole("button", { name: "Code block options" });
	trigger.focus();
	await user.keyboard("{Enter}");
	expect(ui.getByRole("menuitem", { name: "Delete" })).toBeDefined();
	await user.keyboard("{Escape}");
	expect(ui.queryByRole("menu")).toBeNull();
	expect(document.activeElement).toBe(trigger);
	await user.click(trigger);
	await act(async () => {
		editor.isEditable = false;
	});
	expect(ui.queryByRole("menu")).toBeNull();
	expect(ui.queryByRole("button", { name: "Code block options" })).toBeNull();
	expect(editor.getBlock("code")).toBeDefined();
	expect(ui.getByRole("button", { name: "Expand code" })).toBeDefined();
	await act(async () => {
		editor.isEditable = true;
	});
	expect(ui.getByRole("button", { name: "Code block options" })).toBeDefined();
});

test("removing a code block elsewhere cleans up its open menu", async () => {
	const { editor, user, ui } = await mountCodeMenuEditor();
	await user.click(ui.getByRole("button", { name: "Code block options" }));
	expect(ui.getByRole("menuitem", { name: "Delete" })).toBeDefined();
	await act(async () => {
		editor.removeBlocks(["code"]);
	});
	expect(ui.queryByRole("menu")).toBeNull();
	expect(editor.getBlock("following")).toBeDefined();
});

test.each([
	["", "text"],
	["bash", "shellscript"],
	["TS", "typescript"],
	["mermaid", "mermaid"],
	["bash```", "text"],
	["unknown-language", "text"],
])("code fence %p stays editable with Space and Enter", (label, language) => {
	for (const trigger of ["space", "enter"]) {
		const editor = BlockNoteEditor.create({
			schema: editorSchema,
			initialContent: [
				{ id: "fence", type: "paragraph", content: "" },
				{ id: "following", type: "paragraph", content: "Keep this text" },
			],
		});
		const container = mountEditor(editor);
		editor.setTextCursorPosition("fence", "start");
		typeText(editor, `\`\`\`${label}`);
		if (trigger === "space") typeText(editor, " ");
		else pressEnter(editor);
		expect(editor.getBlock("fence")).toMatchObject({
			type: "codeBlock",
			props: { language },
			content: [],
		});
		expect(container.querySelector("select")?.value).toBe(language);
		typeText(editor, "echo hello");
		expect(editor.getBlock("fence")?.content).toEqual([
			{ type: "text", text: "echo hello", styles: {} },
		]);
		editor.setTextCursorPosition("following", "end");
		typeText(editor, " too");
		expect(editor.getBlock("following")?.content).toEqual([
			{ type: "text", text: "Keep this text too", styles: {} },
		]);
	}
});

test("fences wait for a delimiter and stay literal inside code", () => {
	const editor = BlockNoteEditor.create({
		schema: editorSchema,
		initialContent: [{ id: "fence", type: "paragraph", content: "" }],
	});
	mountEditor(editor);
	editor.setTextCursorPosition("fence", "start");
	typeText(editor, "```bash");
	expect(editor.getBlock("fence")?.type).toBe("paragraph");
	pressEnter(editor);
	typeText(editor, "```js");
	pressEnter(editor);
	expect(editor.getBlock("fence")).toMatchObject({
		type: "codeBlock",
		props: { language: "shellscript" },
		content: [{ type: "text", text: "```js\n", styles: {} }],
	});
});

test.each(["", "bash", "bash```", "unknown-language", "mermaid"])(
	"reopens a saved collaborative code block with language %p",
	(language) => {
		// Bypass JSON normalization, as an older client can persist these props
		// directly into the collaborative document.
		const sourceEditor = BlockNoteEditor.create({ schema: editorSchema });
		editors.push(sourceEditor);
		const source = blocksToYDoc(
			sourceEditor,
			[
				{
					id: "saved-code",
					type: "codeBlock",
					props: { language },
					content: "  echo hello\n\n\t# keep whitespace\n",
				},
				{ id: "following", type: "paragraph", content: "Keep this text" },
			],
			PAGE_BODY_FRAGMENT,
		);
		docs.push(source);
		const { editor, doc, container } = reopenDocument(source);
		// Rendering and highlighting must not rewrite the shared document.
		expect(editor.getBlock("saved-code")).toMatchObject({
			props: { language },
		});
		expect(container.querySelector("select")?.value).toBe(
			language === "bash"
				? "shellscript"
				: language === "mermaid"
					? "mermaid"
					: "text",
		);
		expect(
			editorSchema.blockSpecs.codeBlock.implementation.meta?.highlight?.({
				type: "codeBlock",
				props: { language },
			}),
		).toBe(
			language === "bash"
				? "shellscript"
				: language === "mermaid"
					? "mermaid"
					: "text",
		);
		expect(editor.getBlock("saved-code")?.content).toEqual([
			{
				type: "text",
				text: "  echo hello\n\n\t# keep whitespace\n",
				styles: {},
			},
		]);
		editor.setTextCursorPosition("following", "end");
		typeText(editor, " too");
		expect(editor.getBlock("following")?.content).toEqual([
			{ type: "text", text: "Keep this text too", styles: {} },
		]);
		const reloaded = reopenDocument(doc);
		expect(reloaded.editor.document).toEqual(editor.document);
		// The recovered language picker can persist a supported replacement.
		const select = reloaded.container.querySelector("select")!;
		select.value = "sql";
		select.dispatchEvent(new Event("change"));
		expect(reloaded.editor.getBlock("saved-code")).toMatchObject({
			props: { language: "sql" },
		});
	},
);

test("an unsupported language arriving over Yjs keeps the open page editable", () => {
	const sourceEditor = BlockNoteEditor.create({ schema: editorSchema });
	editors.push(sourceEditor);
	const source = blocksToYDoc(
		sourceEditor,
		[
			{
				id: "remote-code",
				type: "codeBlock",
				props: { language: "sql" },
				content: "select 1",
			},
		],
		PAGE_BODY_FRAGMENT,
	);
	docs.push(source);
	const { doc, editor, container } = reopenDocument(source);
	const codeNode = Array.from(
		source
			.getXmlFragment(PAGE_BODY_FRAGMENT)
			.createTreeWalker(
				(node) => node instanceof Y.XmlElement && node.nodeName === "codeBlock",
			),
	)[0] as Y.XmlElement;
	codeNode.setAttribute("language", "bash```");
	Y.applyUpdate(doc, Y.encodeStateAsUpdate(source, Y.encodeStateVector(doc)));
	expect(container.querySelector("select")?.value).toBe("text");
	editor.setTextCursorPosition("remote-code", "end");
	typeText(editor, ";");
	expect(editor.getBlock("remote-code")?.content).toEqual([
		{ type: "text", text: "select 1;", styles: {} },
	]);
});

test("Mermaid views preserve source, undo history, updates, and read-only access", async () => {
	const editor = BlockNoteEditor.create({
		schema: editorSchema,
		initialContent: [
			{ id: "intro", type: "paragraph", content: "Diagrams" },
			{
				id: "diagram",
				type: "codeBlock",
				props: { language: "mermaid" },
				content: "flowchart LR\n  A[Start] --> B[Done]",
			},
		],
	});
	let container!: HTMLElement;
	await act(async () => {
		container = mountEditor(editor);
	});
	const ui = within(container);
	const user = userEvent.setup({ document });
	const before = editor.document;
	expect(container.querySelector("pre")?.hidden).toBe(true);
	await waitFor(() =>
		expect(
			container.querySelector(".haunter-mermaid-diagram svg"),
		).not.toBeNull(),
	);
	await user.click(ui.getByRole("button", { name: "Source" }));
	expect(container.querySelector("pre")?.hidden).toBe(false);
	await user.click(ui.getByRole("button", { name: "Diagram" }));
	// Header keyboard navigation must not run the editor's Tab/Space shortcuts
	// against the source while the diagram is visible.
	await act(async () => {
		ui.getByRole("button", { name: "Diagram" }).focus();
	});
	await user.tab();
	expect(document.activeElement).toBe(
		ui.getByRole("button", { name: "Source" }),
	);
	await user.tab({ shift: true });
	expect(document.activeElement).toBe(
		ui.getByRole("button", { name: "Diagram" }),
	);
	await user.keyboard(" ");
	expect(editor.document).toEqual(before);
	await act(async () => {
		editor.undo();
	});
	expect(editor.document).toEqual(before);
	await act(async () => {
		editor.updateBlock("diagram", {
			content: "sequenceDiagram\n Alice->>Bob: Updated remotely",
		});
	});
	await waitFor(() =>
		expect(
			container.querySelector(".haunter-mermaid-diagram")?.textContent,
		).toContain("Updated remotely"),
	);
	await act(async () => {
		editor.isEditable = false;
	});
	const readOnlyBefore = editor.document;
	await user.click(ui.getByRole("button", { name: "Source" }));
	expect(container.querySelector("pre")?.hidden).toBe(false);
	await user.click(ui.getByRole("button", { name: "Diagram" }));
	expect(editor.document).toEqual(readOnlyBefore);
	await act(async () => {
		editor.isEditable = true;
	});
	await act(async () => {
		editor.setTextCursorPosition("intro", "end");
		editor.focus();
		expect(container.querySelector("pre")?.hidden).toBe(true);
		editor.setTextCursorPosition("diagram", "end");
	});
	expect(container.querySelector("pre")?.hidden).toBe(false);
});

test("invalid Mermaid remains editable and recovers when the source is fixed", async () => {
	const editor = BlockNoteEditor.create({
		schema: editorSchema,
		initialContent: [
			{
				id: "diagram",
				type: "codeBlock",
				props: { language: "mermaid" },
				content: "not a diagram",
			},
		],
	});
	let container!: HTMLElement;
	await act(async () => {
		container = mountEditor(editor);
	});
	await waitFor(() =>
		expect(container.textContent).toContain("Could not render diagram"),
	);
	expect(editor.getBlock("diagram")?.content).toEqual([
		{ type: "text", text: "not a diagram", styles: {} },
	]);
	await act(async () => {
		editor.updateBlock("diagram", { content: "flowchart LR\n A --> B" });
	});
	await waitFor(() =>
		expect(
			container.querySelector(".haunter-mermaid-diagram svg"),
		).not.toBeNull(),
	);
});

test("Mermaid reveals source when content focus returns to the same block", async () => {
	const editor = BlockNoteEditor.create({
		schema: editorSchema,
		initialContent: [
			{
				id: "diagram",
				type: "codeBlock",
				props: { language: "mermaid" },
				content: "flowchart LR\n A --> B",
			},
		],
	});
	let container!: HTMLElement;
	await act(async () => {
		container = mountEditor(editor);
	});
	const ui = within(container);
	const user = userEvent.setup({ document });
	expect(editor.getTextCursorPosition().block.id).toBe("diagram");
	expect(container.querySelector("pre")?.hidden).toBe(true);
	// The page's body-focus action restores the existing selection.
	await act(async () => {
		editor.setTextCursorPosition("diagram", "start");
		editor.focus();
	});
	expect(editor.isFocused()).toBe(true);
	expect(container.querySelector("pre")?.hidden).toBe(false);
	await user.click(ui.getByRole("button", { name: "Diagram" }));
	expect(container.querySelector("pre")?.hidden).toBe(true);
	await user.tab();
	expect(document.activeElement).toBe(
		ui.getByRole("button", { name: "Source" }),
	);
	expect(container.querySelector("pre")?.hidden).toBe(true);
	// No selection transaction is needed to resume editing this block.
	await act(async () => editor.focus());
	expect(container.querySelector("pre")?.hidden).toBe(false);
	await act(async () => typeText(editor, "%% Note\n"));
	expect(editor.getBlock("diagram")?.content).toEqual([
		{ type: "text", text: "%% Note\nflowchart LR\n A --> B", styles: {} },
	]);
	// Some pointer interactions leave content focus in place. A local caret
	// change within this same block must also reveal its source.
	await act(async () => ui.getByRole("button", { name: "Diagram" }).click());
	expect(editor.isFocused()).toBe(true);
	expect(container.querySelector("pre")?.hidden).toBe(true);
	await act(async () => editor.setTextCursorPosition("diagram", "end"));
	expect(container.querySelector("pre")?.hidden).toBe(false);
});

test("remote Mermaid edits preserve Diagram even when they move the focused cursor", async () => {
	const sourceEditor = BlockNoteEditor.create({ schema: editorSchema });
	editors.push(sourceEditor);
	const source = blocksToYDoc(
		sourceEditor,
		[
			{
				id: "diagram",
				type: "codeBlock",
				props: { language: "mermaid" },
				content: "flowchart LR\n A --> B",
			},
		],
		PAGE_BODY_FRAGMENT,
	);
	docs.push(source);
	let local!: ReturnType<typeof reopenDocument>;
	let remote!: ReturnType<typeof reopenDocument>;
	await act(async () => {
		local = reopenDocument(source);
		remote = reopenDocument(source);
		local.editor.setTextCursorPosition("diagram", "end");
		local.editor.focus();
	});
	await act(async () => {
		within(local.container).getByRole("button", { name: "Diagram" }).click();
	});
	expect(local.editor.isFocused()).toBe(true);
	expect(local.container.querySelector("pre")?.hidden).toBe(true);
	const previousPosition = local.editor.prosemirrorView.state.selection.from;
	await act(async () => {
		remote.editor.updateBlock("diagram", {
			content: "flowchart LR\n A[Updated remotely] --> B",
		});
		Y.applyUpdate(
			local.doc,
			Y.encodeStateAsUpdate(remote.doc, Y.encodeStateVector(local.doc)),
		);
	});
	expect(local.editor.prosemirrorView.state.selection.from).not.toBe(
		previousPosition,
	);
	expect(local.container.querySelector("pre")?.hidden).toBe(true);
	await waitFor(() =>
		expect(
			local.container.querySelector(".haunter-mermaid-diagram")?.textContent,
		).toContain("Updated remotely"),
	);
	await act(async () => local.editor.setTextCursorPosition("diagram", "start"));
	expect(local.container.querySelector("pre")?.hidden).toBe(false);
});
