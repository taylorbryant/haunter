"use client";

import { CircleUserRoundIcon } from "lucide-react";
import { useState } from "react";
import { useWorkspaceMembers } from "../client/use-workspace-members";
import { useCurrentUser } from "@/components/app-session-provider";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

function initials(text: string) {
	const parts = text.trim().split(/\s+/).filter(Boolean);
	if (parts.length >= 2) {
		return `${parts[0]?.[0] ?? ""}${parts[parts.length - 1]?.[0] ?? ""}`.toUpperCase();
	}
	return (parts[0] ?? "").slice(0, 2).toUpperCase();
}

function AssigneeChip({
	assigned,
	name,
}: {
	assigned: boolean;
	name: string | null;
}) {
	if (!assigned)
		return (
			<span className="flex items-center gap-1">
				<CircleUserRoundIcon className="size-3" />
				Assign
			</span>
		);
	if (!name)
		return (
			<span>
				Assigned<span className="sr-only"> to a workspace member</span>
			</span>
		);
	return (
		<span className="flex min-w-0 items-center gap-1">
			<Avatar
				aria-hidden="true"
				className="size-4 rounded-full bg-primary/15 text-strong-foreground"
			>
				<AvatarFallback
					data-initials={initials(name)}
					className="bg-transparent font-medium text-[8px] text-inherit leading-none before:content-[attr(data-initials)]"
				/>
			</Avatar>
			<span className="sr-only">Assigned to </span>
			<span className="max-w-24 truncate">{name}</span>
		</span>
	);
}

function AssigneePickerContent({
	value,
	onChange,
	onClose,
}: {
	value: string | null;
	onChange: (next: string | null, label: string | null) => void;
	onClose: () => void;
}) {
	const orgQuery = useWorkspaceMembers();
	const members = orgQuery.data?.items ?? [];

	return (
		<DropdownMenuContent align="end" className="w-48">
			{orgQuery.error ? (
				<DropdownMenuItem disabled className="text-destructive">
					Members could not be loaded
				</DropdownMenuItem>
			) : null}
			{members.map((member) => {
				const name = member.name || member.email || "Member";
				return (
					<DropdownMenuItem
						key={member.userId}
						onClick={() => {
							onChange(member.userId, name);
							onClose();
						}}
					>
						<Avatar
							aria-hidden="true"
							className="size-5 rounded-full bg-primary/15 text-[10px] text-strong-foreground"
						>
							<AvatarImage src={member.image ?? undefined} alt="" />
							<AvatarFallback className="bg-transparent font-medium text-[9px] text-inherit leading-none">
								{initials(name)}
							</AvatarFallback>
						</Avatar>
						<span className="truncate">{name}</span>
					</DropdownMenuItem>
				);
			})}
			{value !== null ? (
				<>
					<DropdownMenuSeparator />
					<DropdownMenuItem
						className="text-muted-foreground"
						onClick={() => {
							onChange(null, null);
							onClose();
						}}
					>
						Unassign
					</DropdownMenuItem>
				</>
			) : null}
		</DropdownMenuContent>
	);
}

/**
 * Compact assignee chip + member dropdown. `value` is a user id or null.
 * Renders a static chip when `disabled` (viewers) and an invisible-until-
 * hover "assign" affordance when unassigned, mirroring the due-date chip.
 */
export function AssigneePicker({
	value,
	label,
	onChange,
	disabled = false,
	className,
}: {
	value: string | null;
	label?: string | null;
	onChange: (next: string | null, label?: string | null) => void;
	disabled?: boolean;
	className?: string;
}) {
	const [open, setOpen] = useState(false);
	const currentUser = useCurrentUser();
	const currentUserLabel =
		value === currentUser?.id ? currentUser.name || currentUser.email : null;
	// Use names already available from a task, session, or explicit selection.
	// Opening a form or reading a shared page must not fetch the member list.
	const [pick, setPick] = useState<{ id: string; name: string } | null>(null);
	const chip = (
		<AssigneeChip
			assigned={value !== null}
			name={
				label || currentUserLabel || (pick?.id === value ? pick.name : null)
			}
		/>
	);

	if (disabled) {
		// Viewers: show who owns it, nothing clickable; hide when unassigned.
		return value !== null ? (
			<span
				className={cn(
					"flex min-h-6 max-w-full items-center rounded-md pointer-coarse:min-h-10 bg-muted px-1.5 py-0.5 text-strong-foreground text-xs",
					className,
				)}
			>
				{chip}
			</span>
		) : null;
	}

	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<DropdownMenuTrigger
				render={
					<button
						type="button"
						className={cn(
							"flex min-h-6 max-w-full cursor-pointer items-center rounded-md pointer-coarse:min-h-10 px-1.5 py-0.5 text-xs",
							value !== null
								? "bg-muted text-strong-foreground"
								: // Touch devices have no hover to reveal the affordance, so
									// keep it visible there (pointer-coarse).
									"text-strong-foreground opacity-0 transition-opacity hover:bg-muted focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100 [.haunter-task:hover_&]:opacity-100",
							className,
						)}
					/>
				}
			>
				{chip}
			</DropdownMenuTrigger>
			{open ? (
				<AssigneePickerContent
					value={value}
					onChange={(id, name) => {
						setPick(id && name ? { id, name } : null);
						onChange(id, name);
					}}
					onClose={() => setOpen(false)}
				/>
			) : null}
		</DropdownMenu>
	);
}
