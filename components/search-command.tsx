"use client";

import { SearchIcon } from "lucide-react";
import { reportUserError } from "@/client/error-feedback";
import { type ReactNode, useEffect, useState } from "react";
import { SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";

type DialogComponent =
	typeof import("./search-command-dialog").SearchCommandDialog;

/** Sidebar Search and its palette. Shift provides an alternative to host shortcuts. */
export function SearchCommand({
	children,
	preferShiftShortcut = false,
}: {
	children: (trigger: ReactNode) => ReactNode;
	preferShiftShortcut?: boolean;
}) {
	const [open, setOpen] = useState(false);
	const [Dialog, setDialog] = useState<DialogComponent | null>(null);

	useEffect(() => {
		if (!open || Dialog) return;
		let pending = true;
		function cancel(event: KeyboardEvent) {
			if (event.key === "Escape") setOpen(false);
		}
		window.addEventListener("keydown", cancel);
		void import("./search-command-dialog").then(
			({ SearchCommandDialog }) => {
				if (pending) setDialog(() => SearchCommandDialog);
			},
			(error: unknown) => {
				if (!pending) return;
				setOpen(false);
				reportUserError(error, "Search could not be opened. Try again.");
			},
		);
		return () => {
			pending = false;
			window.removeEventListener("keydown", cancel);
		};
	}, [open, Dialog]);

	useEffect(() => {
		function onKeyDown(event: KeyboardEvent) {
			if (
				!event.defaultPrevented &&
				!event.repeat &&
				!event.isComposing &&
				!event.altKey &&
				event.key.toLowerCase() === "k" &&
				(event.metaKey || event.ctrlKey)
			) {
				event.preventDefault();
				setOpen((current) => !current);
			}
		}
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

	const trigger = (
		<SidebarMenuItem>
			<SidebarMenuButton
				tooltip={preferShiftShortcut ? "Search (⇧⌘K)" : "Search (⌘K)"}
				aria-keyshortcuts="Meta+K Control+K Meta+Shift+K Control+Shift+K"
				onClick={() => setOpen(true)}
			>
				<SearchIcon />
				<span>Search</span>
				<span className="ml-auto text-muted-foreground text-xs">
					{preferShiftShortcut ? "⇧⌘K" : "⌘K"}
				</span>
			</SidebarMenuButton>
		</SidebarMenuItem>
	);
	return (
		<>
			{children(trigger)}
			{open && Dialog ? <Dialog open onOpenChange={setOpen} /> : null}
		</>
	);
}
