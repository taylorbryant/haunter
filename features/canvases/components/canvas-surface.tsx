"use client";
import "tldraw/tldraw.css";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useSync, type UseSyncConnectFn } from "@tldraw/sync";
import { AuthenticatedCanvasSocket } from "../client/authenticated-socket";
import {
	atom,
	react,
	createTLCurrentUser,
	UserRecordType,
	inlineBase64AssetStore,
	type Editor,
	type TLStoreSnapshot,
	type TLUserPreferences,
} from "tldraw";
import { invalidateWorkspaceSearch } from "@/features/search/client/queries";
import { apiClient } from "@/client";
import { draftRegistry } from "@/client/draft-registry";
import { getBrowserSessionRecovery } from "@/client/session-recovery";
import { useProtectedRequestsEnabled } from "@/components/session-recovery-provider";
import { useCurrentUser } from "@/components/app-session-provider";
import { Button } from "@/components/ui/button";
import { useDurableDraftStorage } from "@/client/durable-draft-storage-provider";
import { listLocalCanvasDrafts, type LocalDraft } from "@/client/local-drafts";
import { downloadRecoveryDrafts } from "@/client/draft-export";
import {
	getCanvasMetadataQueryOptions,
	invalidateCanvases,
	invalidateCanvasNavigation,
} from "../client/queries";
import {
	registerCanvasSaveFlusher,
	type CanvasSaveState,
} from "../client/save-state";
import { CanvasSyncRecovery } from "../client/sync-recovery";
import { useCanvasConnectionWarning } from "../client/use-connection-warning";
import { CANVAS_LIBRARY_COMPONENTS } from "./canvas-library";
import SharedCanvasSurface from "./shared-canvas-surface";
import { TldrawWithFonts } from "./tldraw-with-fonts";
import { useCanvasTheme } from "./use-canvas-theme";
import { haunterShapeUtils } from "../lib/shape-utils";
import { canvasFingerprint } from "../lib/document";
import { TLDRAW_LICENSE_KEY } from "../lib/tldraw-license";
import { useCanEditWorkspace } from "@/features/members/client/use-workspace-role";
import { useSharedPageToken } from "@/features/shares/components/shared-page-context";
import { openCanvasSession } from "@/features/documents/contracts";
import { importRecoveryFile } from "@/features/documents/client/import-recovery-file";
import { useDraftSafeRouter as useRouter } from "@/client/use-draft-safe-router";
import {
	WorkspaceNavigationContext,
	useWorkspaceSearchParams,
} from "@/client/workspace-navigation";
import { useLiveContext } from "@/features/live-context/client/provider";
import { observeCanvasSearchResult } from "../client/search-focus";
import { observeCanvasContext } from "../client/live-context";
import { AGENT_HIGHLIGHT_OVERLAYS } from "../client/agent-highlights";
import { CanvasAgentActivity } from "./canvas-agent-activity";
import type { CanvasSelection } from "@/features/agents/mcp-app/editor-schema";
export type { CanvasSaveState } from "../client/save-state";
type Props = {
	canvasId: string;
	onSaveStateChange?: (state: CanvasSaveState) => void;
	layoutKey?: string;
	embedded?: boolean;
	onEditorChange?: (editor: Editor | null) => void;
	onSelectionChange?: (canvasId: string, selection: CanvasSelection) => void;
};
export default function CanvasSurface(props: Props) {
	const shareToken = useSharedPageToken();
	if (shareToken)
		return (
			<SharedCanvasSurface
				token={shareToken}
				canvasId={props.canvasId}
				layoutKey={props.layoutKey}
			/>
		);
	return <MemberCanvasSurface {...props} />;
}
function MemberCanvasSurface(props: Props) {
	const [retryKey, setRetryKey] = useState(0);
	const canvasQuery = useQuery(getCanvasMetadataQueryOptions(props.canvasId));
	const currentUser = useCurrentUser();
	const canEdit = useCanEditWorkspace();
	if (canvasQuery.isPending) return <CanvasLoading />;
	if (!canvasQuery.data || !currentUser)
		return (
			<div className="flex h-full flex-col items-center justify-center gap-3 text-sm">
				<p>This canvas could not be loaded.</p>
				<Button onClick={() => void canvasQuery.refetch()}>Try again</Button>
			</div>
		);
	return (
		<CollaborativeCanvasSurface
			key={`${currentUser.id}:${props.canvasId}:${retryKey}`}
			onRestart={() => setRetryKey((key) => key + 1)}
			{...props}
			workspaceId={canvasQuery.data.workspaceId}
			pageId={canvasQuery.data.pageId}
			user={currentUser}
			editable={canEdit}
		/>
	);
}
function CanvasLoading() {
	return (
		<div className="flex h-full items-center justify-center text-muted-foreground text-sm">
			Loading canvas…
		</div>
	);
}
function CollaborativeCanvasSurface({
	canvasId,
	pageId,
	workspaceId,
	user,
	editable,
	layoutKey,
	embedded = false,
	onEditorChange,
	onSelectionChange,
	onSaveStateChange,
	onRestart,
}: Props & {
	onRestart: () => void;
	pageId: string | null;
	workspaceId: string;
	user: { id: string; name: string };
	editable: boolean;
}) {
	const liveContext = useLiveContext();
	const queryClient = useQueryClient();
	const searchParams = useWorkspaceSearchParams();
	const focusedCanvasId = searchParams.get("canvasId");
	const focusedShapeId = searchParams.get("shapeId");
	const [contextEditor, setContextEditor] = useState<Editor | null>(null);
	useEffect(() => {
		if (
			!contextEditor ||
			!focusedShapeId ||
			(pageId && focusedCanvasId !== canvasId)
		)
			return;
		return observeCanvasSearchResult(contextEditor, focusedShapeId);
	}, [contextEditor, canvasId, pageId, focusedCanvasId, focusedShapeId]);
	useEffect(() => {
		if (!contextEditor || !liveContext) return;
		return observeCanvasContext(contextEditor, liveContext, {
			workspaceId,
			pageId,
			canvasId,
		});
	}, [contextEditor, liveContext, workspaceId, pageId, canvasId]);
	useEffect(() => {
		onEditorChange?.(contextEditor);
	}, [contextEditor, onEditorChange]);
	useEffect(() => {
		if (!contextEditor || !onSelectionChange) return;
		let previous = "";
		return react("Inline canvas selection", () => {
			if (!contextEditor.getInstanceState().isFocused) {
				previous = "";
				return;
			}
			const ids = contextEditor.getSelectedShapeIds();
			const selection = {
				canvasPageId: contextEditor.getCurrentPageId(),
				selectedShapeIds: [...ids].slice(0, 100),
				selectionCount: ids.length,
				selectionComplete: ids.length <= 100,
			};
			const signature = JSON.stringify(selection);
			if (signature === previous) return;
			previous = signature;
			onSelectionChange(canvasId, selection);
		});
	}, [canvasId, contextEditor, onSelectionChange]);
	const { forcedTheme, resolvedTheme } = useTheme();
	const syncTheme = useCanvasTheme(forcedTheme ?? resolvedTheme);
	// The host's theme must not overwrite the regular web canvas's preferences.
	const [embeddedUser] = useState(() => {
		if (!embedded) return undefined;
		const preferences = atom<TLUserPreferences>("embedded canvas preferences", {
			id: user.id,
			name: user.name,
			color: "#8b5cf6",
		});
		return createTLCurrentUser({
			userPreferences: preferences,
			setUserPreferences: (next) => preferences.set(next),
		});
	});
	const storage = useDurableDraftStorage<TLStoreSnapshot>();
	const requestsEnabled = useProtectedRequestsEnabled();
	const adapter = useRef<AuthenticatedCanvasSocket | null>(null);
	const recovery = useRef<CanvasSyncRecovery | null>(null);
	const receipt = useRef<string | null>(null);
	const [initialFingerprint, setInitialFingerprint] = useState<string | null>(
		null,
	);
	const [saveState, setSaveState] = useState<CanvasSaveState>("saved");
	const [localError, setLocalError] = useState(false);
	const [locallySaved, setLocallySaved] = useState(true);

	const [users] = useState(() => ({
		currentUser: atom(
			"canvas user",
			UserRecordType.create({
				id: UserRecordType.createId(user.id),
				name: user.name,
				color: "#8b5cf6",
			}),
		),
	}));
	const connect = useCallback<UseSyncConnectFn>(
		(query) => {
			const socket = new AuthenticatedCanvasSocket(async () => {
				const session = getBrowserSessionRecovery();
				if (session?.userId !== user.id || session.getSnapshot().blocked)
					throw new Error("Sign in to resume canvas sync");
				const epoch = session.epoch;
				const result = await apiClient
					.endpoint(openCanvasSession)
					.call({ path: { id: canvasId }, body: {} });
				if (
					getBrowserSessionRecovery() !== session ||
					session.epoch !== epoch ||
					session.getSnapshot().blocked
				)
					throw new Error("Session changed");
				const url = new URL(process.env.NEXT_PUBLIC_COLLABORATION_URL!);
				url.pathname = `/canvas/${canvasId}`;
				url.search = "";
				url.searchParams.set("token", result.token);
				url.searchParams.set("sessionId", query.sessionId);
				url.searchParams.set("storeId", query.storeId);
				return url.toString();
			}, getBrowserSessionRecovery()?.getSnapshot().blocked);
			adapter.current = socket;
			return socket;
		},
		[canvasId, user.id],
	);
	const synced = useSync({
		connect,
		assets: inlineBase64AssetStore,
		shapeUtils: haunterShapeUtils,
		users,
		onCustomMessageReceived(message) {
			if (
				message &&
				typeof message === "object" &&
				"type" in message &&
				message.type === "canvas-saved" &&
				"fingerprint" in message &&
				typeof message.fingerprint === "string"
			) {
				setInitialFingerprint(
					(previous) => previous ?? (message.fingerprint as string),
				);
				receipt.current = message.fingerprint;
				recovery.current?.acknowledge(message.fingerprint);
				void invalidateWorkspaceSearch(queryClient, workspaceId);
			}
		},
	});
	useEffect(() => {
		const session = getBrowserSessionRecovery();
		adapter.current?.setSessionPaused(
			session?.getSnapshot().blocked ?? !requestsEnabled,
		);
		if (!session) return;
		let epoch = session.epoch,
			blocked = session.getSnapshot().blocked;
		return session.subscribe(() => {
			const next = session.getSnapshot().blocked;
			if (blocked !== next) adapter.current?.setSessionPaused(next);
			else if (!next && epoch !== session.epoch) adapter.current?.retry();
			epoch = session.epoch;
			blocked = next;
		});
	}, [requestsEnabled]);
	const store = synced.status === "synced-remote" ? synced.store : null;
	const connected =
		synced.status === "synced-remote" && synced.connectionStatus === "online";
	const showConnectionWarning = useCanvasConnectionWarning(connected);
	useEffect(() => {
		if (!store) return;
		const controller = new CanvasSyncRecovery(
			store,
			{ userId: user.id, workspaceId, resourceId: canvasId },
			storage,
			(paused) => adapter.current?.setSessionPaused(paused),
		);
		recovery.current = controller;
		if (receipt.current) controller.acknowledge(receipt.current);
		const update = () => {
			const state = controller.getSnapshot();
			setSaveState(
				state.error
					? "error"
					: state.remotePaused
						? "paused"
						: state.dirty
							? "saving"
							: "saved",
			);
			setLocalError(!!state.error);
			setLocallySaved(state.locallySaved !== false);
		};
		const unsubscribe = controller.subscribe(update),
			unregister = draftRegistry.register(controller),
			unflush = registerCanvasSaveFlusher(canvasId, controller.flushServer);
		const flush = () => void controller.flushLocal().catch(() => {});
		window.addEventListener("pagehide", flush);
		window.addEventListener("beforeunload", flush);
		update();
		return () => {
			controller.dispose();
			unsubscribe();
			unregister();
			unflush();
			window.removeEventListener("pagehide", flush);
			window.removeEventListener("beforeunload", flush);
			if (recovery.current === controller) recovery.current = null;
		};
	}, [store, canvasId, workspaceId, user.id, storage]);
	useEffect(() => {
		onSaveStateChange?.(
			synced.status === "error"
				? "unavailable"
				: synced.status === "loading"
					? "loading"
					: saveState,
		);
	}, [saveState, synced.status, onSaveStateChange]);
	const editor = useRef<Editor | null>(null);
	useEffect(() => {
		const value = editor.current;
		value?.updateInstanceState({
			isReadonly:
				!editable ||
				value.store.props.collaboration?.mode?.get() === "readonly",
		});
	}, [editable]);
	const error =
		synced.status === "error"
			? "Canvas sync could not connect. Your recovery copies are still available."
			: localError
				? "Browser recovery storage is unavailable. Keep this tab open until saved, or download a copy."
				: null;
	return (
		<div
			className="haunter-canvas relative h-full w-full"
			data-canvas-layout={layoutKey}
		>
			<CanvasRecoveryCopies
				canvasId={canvasId}
				workspaceId={workspaceId}
				userId={user.id}
				initialFingerprint={initialFingerprint}
				embedded={embedded}
			/>
			{store ? (
				<TldrawWithFonts
					user={embeddedUser}
					overlayUtils={AGENT_HIGHLIGHT_OVERLAYS}
					components={editable ? CANVAS_LIBRARY_COMPONENTS : undefined}
					getDocumentSnapshot={() => store.getStoreSnapshot()}
					layoutKey={layoutKey}
					licenseKey={TLDRAW_LICENSE_KEY}
					shapeUtils={haunterShapeUtils}
					store={synced}
					onMount={(value) => {
						editor.current = value;
						setContextEditor(value);
						value.user.updateUserPreferences({
							id: user.id,
							name: user.name,
							color: "#8b5cf6",
						});
						syncTheme(value);
						value.updateInstanceState({
							isReadonly:
								!editable ||
								value.store.props.collaboration?.mode?.get() === "readonly",
						});
						return () => {
							editor.current = null;
							setContextEditor(null);
						};
					}}
				>
					{!embedded && (
						<CanvasAgentActivity
							userId={user.id}
							workspaceId={workspaceId}
							canvasId={canvasId}
						/>
					)}
				</TldrawWithFonts>
			) : (
				<CanvasLoading />
			)}
			<span
				className="sr-only"
				role="status"
				data-testid="canvas-document-status"
			>
				{error ??
					(!store
						? "Connecting to canvas…"
						: saveState === "saved"
							? "Saved"
							: !connected && locallySaved
								? "Saved in this browser · Offline"
								: "Saving…")}
			</span>
			{(error || showConnectionWarning) && (
				<div
					role={error ? "alert" : "status"}
					className="absolute inset-x-2 bottom-14 z-[310] flex flex-wrap items-center gap-2 rounded border bg-background/95 px-3 py-2 text-xs shadow sm:left-auto sm:max-w-md"
				>
					<span>
						{error ??
							(store
								? "Reconnecting… Keep this tab open to sync automatically. After a reload, use the recovery copy."
								: "Connecting to canvas…")}
					</span>
					<Button
						size="sm"
						variant="outline"
						onClick={() => {
							if (synced.status === "error") onRestart();
							else adapter.current?.retry();
						}}
					>
						Retry
					</Button>
					{store && (
						<Button
							size="sm"
							variant="outline"
							onClick={() => downloadRecoveryDrafts(user.id)}
						>
							Download copy
						</Button>
					)}
				</div>
			)}
		</div>
	);
}
function CanvasRecoveryCopies({
	canvasId,
	workspaceId,
	userId,
	initialFingerprint,
	embedded,
}: {
	canvasId: string;
	workspaceId: string;
	userId: string;
	initialFingerprint: string | null;
	embedded: boolean;
}) {
	const storage = useDurableDraftStorage<TLStoreSnapshot>();
	const router = useRouter();
	const queryClient = useQueryClient();
	const workspaceNavigation = useContext(WorkspaceNavigationContext);
	const canEdit = useCanEditWorkspace();
	const canRecover = canEdit && (!embedded || workspaceNavigation !== null);
	const [copies, setCopies] = useState<LocalDraft<TLStoreSnapshot>[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [requestId] = useState(() => crypto.randomUUID());
	useEffect(() => {
		let active = true;
		void listLocalCanvasDrafts<TLStoreSnapshot>(userId, workspaceId, canvasId)
			.then((rows) => {
				if (active)
					setCopies(
						rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
					);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [userId, workspaceId, canvasId]);
	useEffect(() => {
		if (!initialFingerprint || !copies.length) return;
		let active = true;
		void Promise.all(
			copies.map(async (copy) => {
				if ((await canvasFingerprint(copy.payload)) !== initialFingerprint)
					return copy;
				await storage.discard(copy.key);
				return null;
			}),
		)
			.then((rows) => {
				if (active && rows.some((row) => row === null))
					setCopies(
						rows.filter(
							(row): row is LocalDraft<TLStoreSnapshot> => row !== null,
						),
					);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [copies, initialFingerprint, storage]);
	if (!copies.length) return null;
	const copy = copies[0]!;
	const file = JSON.stringify({
		format: "haunter-draft-recovery",
		version: 1,
		pages: [],
		canvases: [{ id: canvasId, snapshot: copy.payload }],
	});
	return (
		<div
			role="alert"
			className="absolute inset-x-2 top-2 z-[310] flex flex-wrap items-center gap-2 rounded border bg-background/95 p-2 text-xs shadow"
		>
			<span>
				{error ??
					`An unsynced drawing copy from ${new Date(copy.updatedAt).toLocaleString()} is saved in this browser.${copies.length > 1 ? ` ${copies.length} copies are available, newest first.` : ""} ${canRecover ? "Recover it as a separate canvas to keep both versions." : "Download a copy to recover it in Haunter."}`}
			</span>
			<Button
				size="sm"
				disabled={busy}
				hidden={!canRecover}
				onClick={async () => {
					setBusy(true);
					setError(null);
					try {
						const result = await importRecoveryFile({
							idempotencyKey: `${requestId}:${await canvasFingerprint(copy.payload)}`,
							body: { workspaceId, filename: "canvas-recovery.json", file },
						});
						if (!result.canvasIds[0])
							throw new Error("No recovery canvas returned");
						await storage.discard(copy.key);
						setCopies((rows) => rows.filter((row) => row.key !== copy.key));
						await Promise.all([
							invalidateCanvases(queryClient),
							invalidateCanvasNavigation(queryClient, workspaceId),
						]);
						router.push(`/w/${workspaceId}/c/${result.canvasIds[0]}`);
					} catch {
						setError(
							"Recovery could not finish. Your browser copy is still here.",
						);
					} finally {
						setBusy(false);
					}
				}}
			>
				Recover as new canvas
			</Button>
			<Button
				size="sm"
				variant="outline"
				onClick={() => {
					const url = URL.createObjectURL(
						new Blob([file], { type: "application/json" }),
					);
					const a = document.createElement("a");
					a.href = url;
					a.download = "canvas-recovery.json";
					a.click();
					setTimeout(() => URL.revokeObjectURL(url), 1000);
				}}
			>
				Download copy
			</Button>
			<Button
				size="sm"
				variant="ghost"
				disabled={busy}
				onClick={async () => {
					try {
						await storage.discard(copy.key);
						setCopies((rows) => rows.filter((row) => row.key !== copy.key));
					} catch {
						setError("The copy could not be discarded.");
					}
				}}
			>
				Discard copy
			</Button>
		</div>
	);
}
