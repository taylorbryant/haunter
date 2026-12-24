import {
	afterAll,
	afterEach,
	beforeAll,
	expect,
	mock,
	spyOn,
	test,
} from "bun:test";
import {
	QueryClient,
	QueryClientProvider,
	QueryObserver,
} from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CommandRegistryProvider } from "@/components/command-palette/registry";
import { DeviceTimeProvider } from "@/components/device-time-provider";
import { deviceTimeAt } from "@/lib/device-timezone";
import { installTestDom, uninstallTestDom } from "@/tests/setup-dom";
import {
	getEditorPageQueryOptions,
	listPagesQueryOptions,
} from "@/features/pages/client/queries";
import type { CreatePageOutput, PageMeta } from "@/features/pages/schemas";

const navigate = mock(() => {});
let workspaceRole = "owner";
await mock.module("next/navigation", () => ({
	usePathname: () => "/w/a/home",
	useSearchParams: () => new URLSearchParams(),
	useRouter: () => ({ push: navigate, prefetch() {} }),
}));
await mock.module("@/components/app-session-provider", () => ({
	useCurrentUser: () => ({
		id: "tester",
		name: "Tester",
		email: "test@example.com",
	}),
	useAppSession: () => ({ workspaceRole }),
}));

let SearchCommand: typeof import("@/components/search-command").SearchCommand;
let CreateDialogProvider: typeof import("@/components/create-dialog-provider").CreateDialogProvider;
let useCreateDialog: typeof import("@/components/create-dialog-provider").useCreateDialog;
let SidebarProvider: typeof import("@/components/ui/sidebar").SidebarProvider;
let Sidebar: typeof import("@/components/ui/sidebar").Sidebar;
let SidebarTrigger: typeof import("@/components/ui/sidebar").SidebarTrigger;
let AppCommands: typeof import("@/components/command-palette/app-commands").AppCommands;
let KeyboardShortcutsCommand: typeof import("@/components/command-palette/keyboard-shortcuts").KeyboardShortcutsCommand;
const clients: QueryClient[] = [];

beforeAll(async () => {
	installTestDom();
	({ SearchCommand } = await import("@/components/search-command"));
	({ CreateDialogProvider, useCreateDialog } =
		await import("@/components/create-dialog-provider"));
	({ SidebarProvider, Sidebar, SidebarTrigger } =
		await import("@/components/ui/sidebar"));
	({ AppCommands } = await import("@/components/command-palette/app-commands"));
	({ KeyboardShortcutsCommand } =
		await import("@/components/command-palette/keyboard-shortcuts"));
});
afterEach(() => {
	cleanup();
	clients.splice(0).forEach((client) => client.clear());
	mock.restore();
	navigate.mockReset();
	workspaceRole = "owner";
});
afterAll(uninstallTestDom);

function setup(width = 1024) {
	window.innerWidth = width;
	const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
		Object.assign(async () => Response.json({ favorites: [], recents: [] }), {
			preconnect: fetch.preconnect,
		}),
	);
	const client = new QueryClient({
		defaultOptions: { queries: { retry: false, gcTime: 0 } },
	});
	clients.push(client);
	const view = render(
		<QueryClientProvider client={client}>
			<CommandRegistryProvider>
				<AppCommands />
				<SidebarProvider>
					<KeyboardShortcutsCommand />
					<DeviceTimeProvider
						initialValue={deviceTimeAt(new Date(), "UTC")}
						persistCookie={false}
					>
						<CreateDialogProvider workspaceId="a">
							<CreationButtons />
							<SidebarTrigger />
							<SearchCommand>
								{(trigger) => (
									<Sidebar>
										<ul>{trigger}</ul>
									</Sidebar>
								)}
							</SearchCommand>
						</CreateDialogProvider>
					</DeviceTimeProvider>
				</SidebarProvider>
			</CommandRegistryProvider>
		</QueryClientProvider>,
	);
	return { ...view, client, fetchSpy };
}

test("creating a page from the command menu warms the editor before opening without waiting for the list", async () => {
	const view = setup();
	const user = userEvent.setup({ document });
	const created: CreatePageOutput = {
		id: "00000000-0000-4000-8000-000000000001",
		workspaceId: "a",
		userId: "tester",
		parentPageId: null,
		title: "Quick note",
		icon: null,
		position: 1,
		deletedAt: null,
		createdAt: "2026-10-15T12:00:00.000Z",
		updatedAt: "2026-10-15T12:00:00.000Z",
		contentUpdatedAt: "2026-10-15T12:00:00.000Z",
		parentContentUpdatedAt: null,
	};
	const listKey = listPagesQueryOptions("a").queryKey;
	view.client.setQueryData(listKey, { items: [] });
	const refreshed = Promise.withResolvers<{ items: PageMeta[] }>();
	const observer = new QueryObserver(view.client, {
		queryKey: listKey,
		staleTime: Infinity,
		queryFn: () => refreshed.promise,
	});
	const unsubscribe = observer.subscribe(() => {});
	try {
		await openSearch(view, user);
		await user.type(await view.findByRole("combobox"), ">create page");
		await user.keyboard("{Enter}");
		await user.type(
			await view.findByRole("textbox", { name: "Title" }),
			created.title,
		);
		view.fetchSpy.mockImplementation(
			Object.assign(
				async (_input: RequestInfo | URL, init?: RequestInit) =>
					Response.json(
						init?.method === "POST" ? created : { favorites: [], recents: [] },
						{ status: init?.method === "POST" ? 201 : 200 },
					),
				{ preconnect: fetch.preconnect },
			),
		);
		navigate.mockImplementationOnce(() => {
			expect(
				view.client.getQueryData(
					getEditorPageQueryOptions(created.id).queryKey,
				),
			).toEqual(created);
		});
		await user.click(view.getByRole("button", { name: "Create page" }));
		await waitFor(() => {
			expect(view.queryByRole("alert")?.textContent).toBeUndefined();
			expect(navigate).toHaveBeenCalledWith(`/w/a/p/${created.id}`);
		});
		expect(view.client.getQueryState(listKey)?.fetchStatus).toBe("fetching");
	} finally {
		refreshed.resolve({ items: [created] });
		unsubscribe();
	}
});

async function openSearch(
	view: ReturnType<typeof setup>,
	user: ReturnType<typeof userEvent.setup>,
	width = 1024,
) {
	if (width < 768) {
		await user.click(view.getByRole("button", { name: "Toggle Sidebar" }));
		await view.findByRole("dialog", { name: "Sidebar" });
	}
	const launcher = view.getByRole("button", { name: /^Search/ });
	await user.click(launcher);
	await view.findByRole("combobox");
	return launcher;
}

test("the keyboard shortcut opens search with the mobile sidebar closed", async () => {
	const view = setup(390);
	const user = userEvent.setup({ document });
	expect(view.queryByRole("dialog", { name: "Sidebar" })).toBeNull();
	await user.keyboard("{Control>}k{/Control}");
	expect(
		await view.findByRole("combobox", { name: "Search workspace" }),
	).toBeTruthy();
	await user.keyboard("{Escape}");
	await waitFor(() => expect(view.queryByRole("combobox")).toBeNull());
});

test("viewers can open keyboard shortcuts without unavailable creation commands", async () => {
	workspaceRole = "viewer";
	const view = setup();
	const user = userEvent.setup({ document });
	await openSearch(view, user);
	await user.type(await view.findByRole("combobox"), ">keyboard shortcuts");
	await user.keyboard("{Enter}");
	const dialog = within(
		await view.findByRole("dialog", { name: "Keyboard shortcuts" }),
	);
	expect(dialog.getByRole("heading", { name: "General" })).toBeDefined();
	expect(dialog.queryByRole("heading", { name: "Create" })).toBeNull();
	expect(dialog.queryByText("Create page")).toBeNull();
	expect(dialog.queryByText("Create task")).toBeNull();
});

for (const width of [1024, 390]) {
	for (const method of ["keyboard", "pointer"] as const) {
		test(`keyboard shortcuts opens from search and returns focus (${method}, ${width}px)`, async () => {
			const view = setup(width);
			const user = userEvent.setup({ document });
			const launcher = await openSearch(view, user, width);
			await user.type(
				await view.findByRole("combobox"),
				method === "keyboard" ? ">keyboard shortcuts" : ">hotkeys",
			);
			if (method === "keyboard") await user.keyboard("{Enter}");
			else
				await user.click(
					view.getByRole("option", { name: "Keyboard shortcuts" }),
				);
			const dialog = await view.findByRole("dialog", {
				name: "Keyboard shortcuts",
			});
			await waitFor(() => {
				expect(view.queryByRole("combobox")).toBeNull();
				expect(view.queryByRole("dialog", { name: "Sidebar" })).toBeNull();
				expect(dialog.contains(document.activeElement)).toBe(true);
			});
			const shortcuts = within(dialog);
			expect(
				shortcuts.getByText("Use ⌘ on Mac or Ctrl on Windows and Linux."),
			).toBeDefined();
			for (const label of [
				"Create page",
				"Create task",
				"Bold",
				"Draw",
				"Save and close",
			]) {
				expect(shortcuts.getByText(label)).toBeDefined();
			}
			await user.tab();
			expect(dialog.contains(document.activeElement)).toBe(true);
			if (method === "keyboard") await user.keyboard("{Escape}");
			else await user.click(shortcuts.getByRole("button", { name: "Done" }));
			await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
			await waitFor(() =>
				expect(
					document.activeElement ===
						(width < 768
							? view.getByRole("button", { name: "Toggle Sidebar" })
							: launcher),
				).toBe(true),
			);
		});
	}

	for (const method of ["keyboard", "pointer"] as const) {
		for (const [kind, name] of [
			["canvas", "Title"],
			["task", "Task name"],
			["page", "Title"],
		] as const) {
			test(`${kind} command accepts typing immediately (${method}, ${width}px)`, async () => {
				const view = setup(width);
				const user = userEvent.setup({ document });
				const launcher = await openSearch(view, user, width);
				await user.type(await view.findByRole("combobox"), `>create ${kind}`);
				if (method === "keyboard") await user.keyboard("{Enter}");
				else
					await user.click(
						view.getByRole("option", { name: new RegExp(`Create ${kind}`) }),
					);
				const input = await view.findByRole("textbox", { name });
				if (width < 768)
					await waitFor(() =>
						expect(view.queryByRole("dialog", { name: "Sidebar" })).toBeNull(),
					);
				await waitFor(() =>
					expect(document.activeElement === input).toBe(true),
				);
				await user.keyboard("A new item");
				expect((input as HTMLInputElement).value).toBe("A new item");
				const dialog = view.getByRole("dialog");
				await user.tab();
				expect(dialog.contains(document.activeElement)).toBe(true);
				await user.tab({ shift: true });
				expect(document.activeElement).toBe(input);
				await user.keyboard("{Escape}");
				await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
				await waitFor(() =>
					expect(
						document.activeElement ===
							(width < 768
								? view.getByRole("button", { name: "Toggle Sidebar" })
								: launcher),
					).toBe(true),
				);
			});
		}
	}
}

for (const width of [1024, 390]) {
	for (const method of ["keyboard", "pointer"] as const) {
		for (const destination of ["Home", "Tasks"]) {
			test(`navigation to ${destination} restores search focus (${method}, ${width}px)`, async () => {
				const view = setup(width);
				const user = userEvent.setup({ document });
				const launcher = await openSearch(view, user, width);
				await user.type(
					await view.findByRole("combobox"),
					`>go to ${destination}`,
				);
				if (method === "keyboard") await user.keyboard("{Enter}");
				else
					await user.click(
						view.getByRole("option", { name: `Go to ${destination}` }),
					);
				await waitFor(() => expect(view.queryByRole("combobox")).toBeNull());
				expect(navigate).toHaveBeenCalledWith(
					`/w/a/${destination.toLowerCase()}`,
				);
				await waitFor(() =>
					expect(document.activeElement === launcher).toBe(true),
				);
				if (width < 768) {
					const sidebar = view.getByRole("dialog", { name: "Sidebar" });
					expect(within(sidebar).getByRole("button", { name: /^Search/ })).toBe(
						launcher,
					);
					await user.keyboard("{Escape}");
					await waitFor(() =>
						expect(view.queryByRole("dialog") === null).toBe(true),
					);
					await waitFor(() =>
						expect(
							document.activeElement ===
								view.getByRole("button", { name: "Toggle Sidebar" }),
						).toBe(true),
					);
				}
			});
		}
	}
}

test("dismissing the palette still returns focus after a command was run", async () => {
	const view = setup();
	const user = userEvent.setup({ document });
	const launcher = view.getByRole("button", { name: /^Search/ });
	await user.click(launcher);
	await user.type(await view.findByRole("combobox"), ">create canvas");
	await user.keyboard("{Enter}");
	await view.findByRole("textbox", { name: "Title" });
	await user.keyboard("{Escape}");
	await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
	await user.click(launcher);
	await view.findByRole("combobox");
	await user.keyboard("{Escape}");
	await waitFor(() => expect(document.activeElement === launcher).toBe(true));
});

function CreationButtons() {
	const { openCreateCanvas, openCreatePage, openCreateTask } =
		useCreateDialog();
	return (
		<>
			<button type="button" onClick={openCreateCanvas}>
				New canvas
			</button>
			<button type="button" onClick={openCreatePage}>
				New page
			</button>
			<button type="button" onClick={openCreateTask}>
				New task
			</button>
		</>
	);
}
for (const width of [1024, 390]) {
	for (const kind of ["canvas", "page", "task"]) {
		test(`closing ${kind} creation returns to its own button after using another popup (${width}px)`, async () => {
			const view = setup(width);
			const user = userEvent.setup({ document });
			// Prime Base UI's previous-focus history with an unrelated launcher.
			const search = await openSearch(view, user, width);
			await user.keyboard("{Escape}");
			await waitFor(() => expect(document.activeElement === search).toBe(true));
			if (width < 768) await user.keyboard("{Escape}");
			await waitFor(() =>
				expect(view.queryByRole("dialog") === null).toBe(true),
			);
			const launcher = view.getByRole("button", { name: `New ${kind}` });
			await user.click(launcher);
			const input = await view.findByRole("textbox", {
				name: kind === "task" ? "Task name" : "Title",
			});
			await waitFor(() => expect(document.activeElement).toBe(input));
			await user.keyboard("{Escape}");
			await waitFor(() => expect(document.activeElement).toBe(launcher));
		});
	}
}
