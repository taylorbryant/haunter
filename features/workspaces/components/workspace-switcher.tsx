"use client";

import {
	CheckIcon,
	PencilIcon,
	PlusIcon,
	Trash2Icon,
	UsersIcon,
} from "lucide-react";
import dynamic from "next/dynamic";
import {
	useDraftSafeRouter as useRouter,
	navigateWithDrafts,
} from "@/client/use-draft-safe-router";
import { use, useRef, useState, useTransition } from "react";
import { authClient } from "@/client/auth-client";
import { authErrorMessage, reportUserError } from "@/client/error-feedback";
import { useAppSession } from "@/components/app-session-provider";
import {
	CommandRegistration,
	useCommand,
} from "@/components/command-palette/registry";
import { DestructiveConfirmationDialog } from "@/components/destructive-confirmation-dialog";
import {
	ResponsiveDialog,
	ResponsiveDialogFooter,
} from "@/components/responsive-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useSidebar } from "@/components/ui/sidebar";
import {
	useWorkspaces,
	type WorkspaceSummary,
} from "@/features/workspaces/client/use-workspaces";
import { canManageMembers } from "@/lib/org-roles";
import {
	WorkspacePicker,
	type WorkspacePickerAction,
} from "./workspace-picker";

const MembersDialog = dynamic(
	() =>
		import("@/features/members/components/members-dialog").then(
			(mod) => mod.MembersDialog,
		),
	{ ssr: false },
);

const WorkspaceIconPicker = dynamic(
	() =>
		import("./workspace-icon-picker").then((mod) => ({
			default: mod.WorkspaceIconPicker,
		})),
	{
		ssr: false,
		loading: () => (
			<Button
				type="button"
				variant="outline"
				size="icon"
				disabled
				aria-hidden
			/>
		),
	},
);

// A "workspace" is a Better Auth organization; its emoji lives in the org's
// `logo` field.
function slugify(name: string) {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/(^-|-$)/g, "") || "workspace";
	return `${base}-${crypto.randomUUID().slice(0, 8)}`;
}

export function WorkspaceSwitcher({
	activeWorkspaceId,
	initialWorkspaces,
}: {
	activeWorkspaceId: string | null;
	initialWorkspaces?: Promise<readonly WorkspaceSummary[]>;
}) {
	const router = useRouter();
	const { isMobile, setOpenMobile } = useSidebar();
	const appSession = useAppSession();
	const workspacesQuery = useWorkspaces(
		initialWorkspaces ? use(initialWorkspaces) : undefined,
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const switching = useRef(false);
	const [isSwitching, startSwitching] = useTransition();

	const [dialogOpen, setDialogOpen] = useState(false);
	const [name, setName] = useState("");
	const [editOpen, setEditOpen] = useState(false);
	const [editName, setEditName] = useState("");
	const [editIcon, setEditIcon] = useState<string | null>(null);
	const [deleteOpen, setDeleteOpen] = useState(false);
	const [membersOpen, setMembersOpen] = useState(false);

	const workspaces = workspacesQuery.workspaces;
	const active = workspaces.find((w) => w.id === activeWorkspaceId) ?? null;

	// Only offer management actions the caller's role allows; the server
	// enforces this regardless (Better Auth AC: update is admin+, delete is
	// owner-only).
	const myRole = appSession?.workspaceRole ?? null;
	const canEditWorkspace = canManageMembers(myRole);
	const canDeleteWorkspace = myRole === "owner";

	function openEdit() {
		if (!active) return;
		setError(null);
		setEditName(active.name);
		setEditIcon(active.logo ?? null);
		setEditOpen(true);
	}

	function openCreate() {
		setError(null);
		setDialogOpen(true);
	}

	function openDelete() {
		setError(null);
		setDeleteOpen(true);
	}

	// Palette commands, colocated with the dialogs they open and gated by the
	// same roles as the menu items below.
	useCommand({
		id: "workspace.new",
		opensDialog: true,
		title: "New workspace",
		group: "Workspace",
		keywords: "create organization",
		icon: PlusIcon,
		run: openCreate,
	});
	useCommand(
		active && {
			id: "workspace.members",
			opensDialog: true,
			title: "Workspace members",
			group: "Workspace",
			keywords: "people invite team",
			icon: UsersIcon,
			run: () => setMembersOpen(true),
		},
	);
	useCommand(
		active &&
			canEditWorkspace && {
				id: "workspace.edit",
				opensDialog: true,
				title: "Edit workspace",
				group: "Workspace",
				keywords: "rename emoji icon",
				icon: PencilIcon,
				run: openEdit,
			},
	);
	useCommand(
		active &&
			canDeleteWorkspace && {
				id: "workspace.delete",
				opensDialog: true,
				title: "Delete workspace",
				group: "Workspace",
				keywords: "remove",
				icon: Trash2Icon,
				run: openDelete,
			},
	);

	function switchTo(id: string) {
		if (id === activeWorkspaceId || switching.current || isSwitching) return;
		switching.current = true;
		startSwitching(async () => {
			try {
				// Save local drafts before leaving. The destination route owns
				// activation and gates its content until the session is refreshed.
				await navigateWithDrafts(() => {
					if (isMobile) setOpenMobile(false);
					startSwitching(() => router.push(`/w/${id}/home`));
				});
			} catch (switchError) {
				reportUserError(
					authErrorMessage(switchError, "The workspace could not be opened."),
				);
			} finally {
				switching.current = false;
			}
		});
	}

	async function create() {
		const trimmed = name.trim();
		if (!trimmed || busy) return;
		setBusy(true);
		setError(null);
		let createdId: string | null = null;
		try {
			const result = await authClient.organization.create({
				name: trimmed,
				slug: slugify(trimmed),
			});
			if (result.error || !result.data) {
				throw result.error ?? new Error("No workspace was returned.");
			}
			createdId = result.data.id;
			const activeResult = await authClient.organization.setActive({
				organizationId: createdId,
			});
			if (activeResult.error) throw activeResult.error;
			void workspacesQuery.refetch?.().catch((refreshError) => {
				reportUserError(
					refreshError,
					"The workspace was created, but the workspace list could not be refreshed.",
				);
			});
			setName("");
			setDialogOpen(false);
			router.push(`/w/${createdId}/home`);
		} catch (createError) {
			if (createdId) {
				try {
					await workspacesQuery.refetch?.();
				} catch (refreshError) {
					reportUserError(
						refreshError,
						"The workspace was created, but the workspace list could not be refreshed.",
					);
				}
				setName("");
				setDialogOpen(false);
				reportUserError(
					authErrorMessage(
						createError,
						"The workspace was created, but it could not be opened.",
					),
				);
			} else {
				setError(
					authErrorMessage(createError, "The workspace could not be created."),
				);
			}
		} finally {
			setBusy(false);
		}
	}

	async function saveEdit() {
		const trimmed = editName.trim();
		if (!active || !trimmed || busy) return;
		setBusy(true);
		setError(null);
		try {
			const result = await authClient.organization.update({
				organizationId: active.id,
				data: { name: trimmed, logo: editIcon ?? undefined },
			});
			if (result.error) throw result.error;
			void workspacesQuery.refetch?.().catch((refreshError) => {
				reportUserError(
					refreshError,
					"The workspace was updated, but the workspace list could not be refreshed.",
				);
			});
			setEditOpen(false);
			router.refresh();
		} catch (updateError) {
			setError(
				authErrorMessage(updateError, "The workspace could not be updated."),
			);
		} finally {
			setBusy(false);
		}
	}

	async function confirmDelete() {
		if (!active || busy) return;
		const deletedId = active.id;
		setBusy(true);
		setError(null);
		try {
			const deleteResult = await authClient.organization.delete({
				organizationId: deletedId,
			});
			if (deleteResult.error) throw deleteResult.error;
		} catch (deleteError) {
			setError(
				authErrorMessage(deleteError, "The workspace could not be deleted."),
			);
			setBusy(false);
			return;
		}

		setDeleteOpen(false);
		try {
			await workspacesQuery.refetch?.();
		} catch (refreshError) {
			reportUserError(
				refreshError,
				"The workspace was deleted, but the workspace list could not be refreshed.",
			);
		}
		// Leaving the deleted workspace: switch to another one, or land on the
		// home route (its empty state) if that was the last workspace.
		const next = workspaces.find((w) => w.id !== deletedId);
		if (next) {
			try {
				const activeResult = await authClient.organization.setActive({
					organizationId: next.id,
				});
				if (activeResult.error) throw activeResult.error;
				router.push(`/w/${next.id}/home`);
			} catch (activationError) {
				reportUserError(
					authErrorMessage(
						activationError,
						"The workspace was deleted, but the next workspace could not be opened.",
					),
				);
				router.push("/");
			}
		} else {
			router.push("/");
		}
		setBusy(false);
		router.refresh();
	}

	const actions: WorkspacePickerAction[] = [
		{
			label: "New workspace",
			icon: PlusIcon,
			onSelect: openCreate,
			muted: true,
		},
	];
	if (active) {
		actions.push({
			label: "Members",
			icon: UsersIcon,
			onSelect: () => setMembersOpen(true),
			separatorBefore: true,
		});
		if (canEditWorkspace)
			actions.push({
				label: "Edit workspace",
				icon: PencilIcon,
				onSelect: openEdit,
			});
		if (canDeleteWorkspace)
			actions.push({
				label: "Delete workspace",
				icon: Trash2Icon,
				onSelect: openDelete,
				destructive: true,
			});
	}

	return (
		<>
			<WorkspacePicker
				workspaces={workspaces}
				activeWorkspaceId={activeWorkspaceId}
				onSelect={switchTo}
				switching={isSwitching}
				initialLoading={workspacesQuery.isPending && workspaces.length === 0}
				unavailable={!!workspacesQuery.error && workspaces.length === 0}
				onRetry={() => void workspacesQuery.refetch?.()}
				actions={actions}
			/>
			<ResponsiveDialog
				open={dialogOpen}
				onOpenChange={(nextOpen) => {
					setDialogOpen(nextOpen);
					if (nextOpen) setError(null);
				}}
				title="New workspace"
				description="Workspaces keep separate areas of your life apart, like work and personal."
				className="sm:max-w-sm"
			>
				<form
					className="flex flex-col gap-4"
					onSubmit={(event) => {
						event.preventDefault();
						void create();
					}}
				>
					<div className="flex flex-col gap-2">
						<Label htmlFor="workspace-name">Name</Label>
						<Input
							id="workspace-name"
							autoFocus
							value={name}
							placeholder="e.g. Work"
							onChange={(event) => setName(event.target.value)}
						/>
					</div>
					{error ? (
						<p role="alert" className="text-destructive text-sm">
							{error}
						</p>
					) : null}
					<ResponsiveDialogFooter>
						<Button type="submit" disabled={!name.trim() || busy}>
							{busy ? "Creating…" : "Create workspace"}
						</Button>
					</ResponsiveDialogFooter>
				</form>
			</ResponsiveDialog>

			<ResponsiveDialog
				open={editOpen}
				onOpenChange={(nextOpen) => {
					setEditOpen(nextOpen);
					if (nextOpen) setError(null);
				}}
				title="Edit workspace"
				description="Update this workspace's emoji and name."
				className="sm:max-w-sm"
			>
				{editOpen ? (
					<form
						className="flex flex-col gap-4"
						onSubmit={(event) => {
							event.preventDefault();
							void saveEdit();
						}}
					>
						<div className="flex items-end gap-3">
							<div className="flex shrink-0 flex-col gap-2">
								<Label htmlFor="edit-workspace-emoji">Emoji</Label>
								<WorkspaceIconPicker
									id="edit-workspace-emoji"
									icon={editIcon}
									onIconChange={setEditIcon}
								/>
							</div>
							<div className="flex flex-1 flex-col gap-2">
								<Label htmlFor="edit-workspace-name">Name</Label>
								<Input
									id="edit-workspace-name"
									value={editName}
									onChange={(event) => setEditName(event.target.value)}
								/>
							</div>
						</div>
						{error ? (
							<p role="alert" className="text-destructive text-sm">
								{error}
							</p>
						) : null}
						<ResponsiveDialogFooter>
							<Button type="submit" disabled={!editName.trim() || busy}>
								{busy ? "Saving..." : "Save"}
							</Button>
						</ResponsiveDialogFooter>
					</form>
				) : null}
			</ResponsiveDialog>

			{membersOpen ? (
				<MembersDialog open={membersOpen} onOpenChange={setMembersOpen} />
			) : null}

			<DestructiveConfirmationDialog
				open={deleteOpen}
				onOpenChange={(nextOpen) => {
					setDeleteOpen(nextOpen);
					if (!nextOpen) setError(null);
				}}
				title={`Delete ${active ? `“${active.name}”` : "workspace"}?`}
				description={
					<span className="break-words">
						This permanently deletes the workspace and all of its pages, tasks,
						and canvases. This cannot be undone.
					</span>
				}
				actionLabel="Delete workspace"
				pendingLabel="Deleting…"
				pending={busy}
				error={error}
				onConfirm={confirmDelete}
			/>
			{workspaces.map((workspace) => (
				<CommandRegistration
					key={workspace.id}
					command={{
						id: `workspace.switch.${workspace.id}`,
						title: `Switch to ${workspace.name}`,
						group: "Switch workspace",
						keywords: "workspace organization",
						icon: workspace.id === activeWorkspaceId ? CheckIcon : undefined,
						run: () => {
							void switchTo(workspace.id);
						},
					}}
				/>
			))}
		</>
	);
}
