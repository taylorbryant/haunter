import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	mock,
	test,
} from "bun:test";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { DurableDraftStorageProvider } from "@/client/durable-draft-storage-provider";
import type { DurableDraftStorage } from "@/client/durable-drafts";
import type { LocalDraft } from "@/client/local-drafts";
import { installTestDom, uninstallTestDom } from "@/tests/setup-dom";

const page = {
	id: "00000000-0000-4000-8000-000000000001",
	userId: "user_1",
	workspaceId: "workspace_1",
	parentPageId: null,
	title: "Server title",
	icon: null,
	position: 0,
	deletedAt: null,
	createdAt: "2026-09-03T00:00:00.000Z",
	updatedAt: "2026-09-03T00:00:00.000Z",
	contentUpdatedAt: "2026-09-03T00:00:00.000Z",
	content: [],
};

let storedDraft: LocalDraft<string> | null = null;
const draftWrites: Array<LocalDraft<string>> = [];
const titleUpdates: Array<{
	path: { id: string };
	body: { title: string; baseTitle?: string };
}> = [];

await mock.module("next/dynamic", () => ({
	default: () => () => null,
}));

await mock.module("@/features/tasks/client/use-task-refetch-options", () => ({
	useTaskRefetchOptions: () => ({}),
}));

await mock.module("@tanstack/react-query", () => ({
	useQueryClient: () => ({}),
	useQuery: () => ({ data: page, isPending: false }),
	useMutation: (options: { testKind?: string }) =>
		options.testKind === "update-title"
			? {
					isPending: false,
					mutateAsync: async (input: (typeof titleUpdates)[number]) => {
						titleUpdates.push(input);
						return {
							...page,
							title: input.body.title,
							updatedAt: "2026-09-03T00:00:01.000Z",
						};
					},
				}
			: {
					isPending: false,
					mutateAsync: async () => ({
						lastViewedAt: "2026-09-03T00:00:00.000Z",
					}),
				},
}));

await mock.module("@/components/app-session-provider", () => ({
	useCurrentUser: () => ({
		id: "user_1",
		name: "Taylor",
		email: "taylor@example.com",
		image: null,
	}),
}));

await mock.module("@/features/members/client/use-workspace-role", () => ({
	useCanEditWorkspace: () => true,
}));

await mock.module("@/features/pages/client/queries", () => ({
	getEditorPageQueryOptions: () => ({}),
	invalidatePage: () => Promise.resolve(),
	invalidatePages: () => Promise.resolve(),
	recordPageViewMutationOptions: () => ({ testKind: "record-view" }),
	setPageTitleInCache: (
		_queryClient: unknown,
		_pageId: string,
		title: string,
	) => {
		page.title = title;
	},
	syncRecordedPageViewInNavigationCache: () => {},
	updatePageMutationOptions: () => ({ testKind: "update-title" }),
}));

const storage: DurableDraftStorage<string> = {
	load: async () => storedDraft,
	persist: async (draft) => {
		draftWrites.push(draft);
		storedDraft = draft;
	},
	discard: async () => {
		storedDraft = null;
	},
	acknowledge: async (_key, savedWriteId, serverVersion) => {
		if (!storedDraft) return null;
		if (storedDraft.writeId === savedWriteId) {
			storedDraft = null;
			return null;
		}
		storedDraft = { ...storedDraft, baseVersion: serverVersion };
		return storedDraft;
	},
};

await mock.module("../components/editor/haunter-editor", () => ({
	default: () => null,
}));
await mock.module("@/features/documents/client/session", () => ({
	acquirePageDocument: () => ({ release() {} }),
}));
await mock.module("../components/backlinks", () => ({ Backlinks: () => null }));
await mock.module("../components/page-icon-picker", () => ({
	PageIconButton: () => null,
}));
await mock.module("../components/page-editor-skeleton", () => ({
	EditorBodySkeleton: () => null,
	PageEditorSkeleton: () => null,
}));

let PageEditor: ComponentType<{ pageId: string }>;

function renderPageEditor() {
	return render(
		<DurableDraftStorageProvider
			storage={storage as DurableDraftStorage<unknown>}
		>
			<PageEditor pageId={page.id} />
		</DurableDraftStorageProvider>,
	);
}

beforeAll(async () => {
	installTestDom();
	PageEditor = (await import("../components/page-editor")).PageEditor;
});

beforeEach(() => {
	page.title = "Server title";
	storedDraft = null;
	draftWrites.length = 0;
	titleUpdates.length = 0;
});

afterEach(async () => {
	await act(async () => {
		cleanup();
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
});

afterAll(uninstallTestDom);

test("keeps the title element, focus and selection while draft storage loads", async () => {
	const load = storage.load;
	const pending = Promise.withResolvers<LocalDraft<string> | null>();
	storage.load = () => pending.promise;
	try {
		const view = renderPageEditor();
		const input = view.getByRole("textbox", {
			name: "Page title",
		}) as HTMLTextAreaElement;
		input.focus();
		input.setSelectionRange(2, 6);
		expect(document.activeElement === input).toBe(true);
		await act(async () => pending.resolve(null));
		await waitFor(() =>
			expect(
				(
					view.getByRole("textbox", {
						name: "Page title",
					}) as HTMLTextAreaElement
				).readOnly,
			).toBe(false),
		);
		expect(view.getByRole("textbox", { name: "Page title" }) === input).toBe(
			true,
		);
		expect(document.activeElement === input).toBe(true);
		expect([input.selectionStart, input.selectionEnd]).toEqual([2, 6]);
	} finally {
		pending.resolve(null);
		storage.load = load;
	}
});

test("stores each title locally before its debounced server save", async () => {
	const user = userEvent.setup({ document });
	const view = renderPageEditor();
	// Editing waits for local draft recovery to finish.
	const titleInput = await waitFor(() => {
		const input = view.getByRole("textbox", {
			name: "Page title",
		}) as HTMLTextAreaElement;
		expect(input.readOnly).toBe(false);
		return input;
	});
	await user.clear(titleInput);
	await user.type(titleInput, "A sentence worth keeping");
	expect((titleInput as HTMLTextAreaElement).value).toBe(
		"A sentence worth keeping",
	);

	await waitFor(() => {
		expect(draftWrites.at(-1)).toMatchObject({
			userId: "user_1",
			workspaceId: "workspace_1",
			resourceType: "page-title",
			resourceId: page.id,
			payload: "A sentence worth keeping",
			status: "unsaved",
		});
	});
});

test("flushes a title safely when the editor unmounts before the debounce", async () => {
	const user = userEvent.setup({ document });
	const first = renderPageEditor();
	// Editing waits for local draft recovery to finish.
	const input = await waitFor(() => {
		const input = first.getByRole("textbox", {
			name: "Page title",
		}) as HTMLTextAreaElement;
		expect(input.readOnly).toBe(false);
		return input;
	});
	await user.clear(input);
	await user.type(input, "Survives navigation");
	await waitFor(() => {
		expect(draftWrites.at(-1)?.payload).toBe("Survives navigation");
	});
	await act(async () => {
		first.unmount();
		await waitFor(() => {
			expect(titleUpdates).toHaveLength(1);
		});
	});

	await waitFor(() => {
		expect(titleUpdates).toContainEqual({
			path: { id: page.id },
			body: { title: "Survives navigation", baseTitle: "Server title" },
		});
	});
	expect(storedDraft).toBeNull();

	const remounted = renderPageEditor();
	await waitFor(() => {
		const remountedInput = remounted.getByRole("textbox", {
			name: "Page title",
		}) as HTMLTextAreaElement;
		expect(remountedInput.value).toBe("Survives navigation");
		expect(remountedInput.readOnly).toBe(false);
	});
});

test("restores and syncs a same-version title draft after remount", async () => {
	storedDraft = {
		key: JSON.stringify(["user_1", "page-title", page.id]),
		userId: "user_1",
		workspaceId: "workspace_1",
		resourceType: "page-title",
		resourceId: page.id,
		baseVersion: page.updatedAt,
		payload: "Recovered after reload",
		status: "unsaved",
		updatedAt: "2026-09-03T00:00:00.000Z",
	};

	renderPageEditor();

	await waitFor(() => {
		expect(titleUpdates).toContainEqual({
			path: { id: page.id },
			body: { title: "Recovered after reload", baseTitle: "Server title" },
		});
	});
	expect(storedDraft).toBeNull();
});

test("requires confirmation before a recovered title replaces a newer title", async () => {
	storedDraft = {
		key: JSON.stringify(["user_1", "page-title", page.id]),
		userId: "user_1",
		workspaceId: "workspace_1",
		resourceType: "page-title",
		resourceId: page.id,
		baseVersion: "2026-09-02T23:59:59.000Z",
		payload: "Recovered older title",
		status: "unsaved",
		updatedAt: "2026-09-03T00:00:00.000Z",
	};
	const user = userEvent.setup({ document });
	const view = renderPageEditor();

	const keepButton = await view.findByRole("button", {
		name: "Keep my title",
	});
	expect(titleUpdates).toEqual([]);
	expect(view.getByText(/latest title is “Server title”/)).not.toBeNull();

	await user.click(keepButton);
	await waitFor(() => {
		expect(titleUpdates).toContainEqual({
			path: { id: page.id },
			body: { title: "Recovered older title", baseTitle: "Server title" },
		});
	});
	expect(storedDraft).toBeNull();
});
