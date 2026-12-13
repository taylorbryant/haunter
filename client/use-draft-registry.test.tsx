import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "@testing-library/react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { installTestDom, uninstallTestDom } from "@/tests/setup-dom";
import { draftRegistry } from "./draft-registry";
import { useDraftRegistry } from "./use-draft-registry";

beforeEach(installTestDom);
afterEach(uninstallTestDom);

function Header() {
	const registry = useDraftRegistry();
	return (
		<header>
			{registry.entries().length > 0 && <span>Saving…</span>}
			<button type="button">Actions</button>
		</header>
	);
}

test("a draft registered before header hydration appears after the server snapshot", async () => {
	const container = document.createElement("div");
	container.innerHTML = renderToString(<Header />);
	const button = container.querySelector("button");
	// An editor can finish hydrating while the header still awaits its shell data.
	const unregister = draftRegistry.register({
		identity: {
			key: "draft",
			userId: "user",
			workspaceId: "workspace",
			resourceId: "page",
			resourceType: "page",
		},
		getSnapshot: () => ({
			value: "unsaved",
			serverValue: "",
			serverVersion: "v1",
			status: "pending",
			dirty: true,
			locallySaved: false,
			error: null,
			validationError: null,
		}),
		subscribe: () => () => {},
		pause() {},
		resume() {},
		flushLocal: async () => {},
		flushServer: async () => true,
	});
	let root: Root | undefined;
	let registered = true;
	const errors: unknown[] = [];
	try {
		await act(async () => {
			root = hydrateRoot(container, <Header />, {
				onRecoverableError: (error) => errors.push(error),
			});
		});
		expect(errors).toEqual([]);
		expect(container.querySelector("button")).toBe(button);
		expect(container.querySelector("span")?.textContent).toBe("Saving…");
		await act(async () => unregister());
		registered = false;
		expect(container.querySelector("span")).toBeNull();
	} finally {
		await act(async () => root?.unmount());
		if (registered) unregister();
	}
});
