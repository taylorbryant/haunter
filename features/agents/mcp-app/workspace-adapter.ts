import { createActor } from "xstate";
import { EditorOutputSchema, validateEditorOutput } from "./editor-schema";
import { type ContextSnapshot, createCompanionContext } from "./model-context";
import {
	parseWorkspacePath,
	WorkspaceBridgeMessageSchema,
	type WorkspaceTarget,
	workspaceTargetPath,
} from "./workspace-bridge";
import {
	prepareWorkspaceClose,
	workspaceCloseMachine,
} from "./workspace-close-machine";
import { OpenHaunterOutputSchema } from "./workspace-opener";

export type WorkspaceAdapterBridge = {
	callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
	openLink(url: string): Promise<void>;
	canUseContext(): boolean;
	setContext(snapshot: ContextSnapshot): Promise<{ updateId: string } | void>;
};

/** The MCP resource is only a host adapter. Haunter owns UI, requests and navigation. */
export function createWorkspaceAdapter(bridge: WorkspaceAdapterBridge) {
	const frame = document.querySelector<HTMLIFrameElement>("#real-editor")!;
	const message = document.querySelector<HTMLElement>("#connection-status")!;
	const origin = new URL(document.documentElement.dataset.appOrigin!).origin;
	const nonce = crypto.randomUUID();
	const context = createCompanionContext({ ...bridge, changed() {} });
	let frameStatus: "unmounted" | "loading" | "ready" = "unmounted";
	let theme: "dark" | "light" = "light";
	let pending: WorkspaceTarget | undefined;
	const close = createActor(workspaceCloseMachine, {
		input: {
			requestSave: (requestId) =>
				send({ type: "haunter/editor/flush", requestId, pause: true }),
			resume: () => send({ type: "haunter/editor/resume" }),
			clearContext: context.clearView,
		},
	}).start();
	const isOpen = () => close.getSnapshot().matches("open");
	function post(data: Record<string, unknown>) {
		if (!close.getSnapshot().matches("disposed"))
			frame.contentWindow?.postMessage({ ...data, nonce }, origin);
	}
	function send(data: Record<string, unknown>) {
		if (frameStatus === "ready") post(data);
	}
	const onMessage = async (event: MessageEvent) => {
		if (
			close.getSnapshot().matches("disposed") ||
			event.source !== frame.contentWindow ||
			event.origin !== origin ||
			event.data?.nonce !== nonce
		)
			return;
		const parsed = WorkspaceBridgeMessageSchema.safeParse(event.data);
		if (!parsed.success) return;
		const data = parsed.data;
		if (data.type === "haunter/workspace/authorize") {
			try {
				const handoff = await bridge.callTool("authorize_haunter_workspace", {
					workspaceId: data.workspaceId,
					challenge: data.challenge,
				});
				post({
					type: "haunter/editor/authorized",
					requestId: data.requestId,
					handoff,
				});
			} catch (error) {
				post({
					type: "haunter/editor/authorized",
					requestId: data.requestId,
					error: true,
					message:
						error instanceof Error
							? error.message.slice(0, 300)
							: "The host could not authorize Haunter. Try again.",
				});
			}
		} else if (data.type === "haunter/workspace/ready") {
			frameStatus = "ready";
			send({ type: "haunter/workspace/theme", theme });
			if (isOpen() && pending) {
				send({ type: "haunter/workspace/navigate", target: pending });
				pending = undefined;
			}
		} else if (data.type === "haunter/workspace/view") {
			if (!isOpen()) return;
			if (data.view) {
				const url = new URL(data.view.url);
				parseWorkspacePath(url.pathname + url.search);
				if (url.hash) return;
				if (
					url.origin !== origin ||
					url.pathname !==
						workspaceTargetPath({
							workspaceId: data.view.workspaceId,
							...(data.view.section ? { view: data.view.section } : {}),
							...(data.view.canvasId
								? { canvasId: data.view.canvasId }
								: data.view.pageId
									? { pageId: data.view.pageId }
									: {}),
						})
				)
					return;
			}
			context.setView(data.view ?? undefined);
		} else if (data.type === "haunter/editor/flushed") {
			close.send({
				type: "FLUSHED",
				requestId: data.requestId,
				locallySaved: data.locallySaved,
				saved: data.saved,
			});
		} else if (data.type === "haunter/workspace/open-web") {
			parseWorkspacePath(data.path);
			await bridge.openLink(new URL(data.path, origin).href);
		}
	};
	const listener = (event: MessageEvent) => {
		void onMessage(event).catch(() => {});
	};
	window.addEventListener("message", listener);
	async function initialize(value: unknown) {
		if (!isOpen()) return;
		let target: WorkspaceTarget;
		if (EditorOutputSchema.safeParse(value).success) {
			const output = validateEditorOutput(value);
			if (new URL(output.editorUrl).origin !== origin)
				throw new Error("Unexpected Haunter server.");
			target = {
				workspaceId: output.workspaceId,
				...(output.canvasId
					? { canvasId: output.canvasId }
					: { pageId: output.pageId! }),
			};
		} else {
			const list = OpenHaunterOutputSchema.parse(value);
			if (!list.workspaces.length) {
				showConnectionError(
					"No authorized workspaces. Update the Haunter connection to continue.",
				);
				return;
			}
			if (
				list.target &&
				!list.workspaces.some((item) => item.id === list.target?.workspaceId)
			)
				throw new Error("Unauthorized workspace destination.");
			target = list.target ?? { workspaceId: list.workspaces[0].id };
		}
		message.hidden = true;
		if (frameStatus !== "unmounted") {
			if (frameStatus === "ready")
				send({ type: "haunter/workspace/navigate", target });
			else pending = target;
			return;
		}
		const url = new URL("/embed/workspace", origin);
		url.searchParams.set("path", workspaceTargetPath(target));
		url.searchParams.set(
			"parentOrigin",
			window.location.origin === "null"
				? new URL(window.location.href).protocol +
						"//" +
						new URL(window.location.href).host
				: window.location.origin,
		);
		url.searchParams.set("nonce", nonce);
		frame.src = url.href;
		frame.hidden = false;
		frameStatus = "loading";
	}
	function showConnectionError(text: string) {
		if (!isOpen()) return;
		message.textContent = text;
		message.hidden = false;
	}
	return {
		initialize,
		showConnectionError,
		async reload() {
			if (isOpen()) await initialize(await bridge.callTool("open_haunter", {}));
		},
		applyTheme(next: "light" | "dark") {
			theme = next;
			document.documentElement.style.colorScheme = next;
			send({ type: "haunter/workspace/theme", theme });
		},
		syncContext: context.sync,
		prepareClose() {
			pending = undefined;
			return prepareWorkspaceClose(close, frameStatus === "ready");
		},
		dispose() {
			close.send({ type: "DISPOSE" });
			window.removeEventListener("message", listener);
			context.dispose();
		},
	};
}
