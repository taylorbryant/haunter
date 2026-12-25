"use client";

import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
	CornerDownLeftIcon,
	FileTextIcon,
	ShapesIcon,
	CheckSquareIcon,
} from "lucide-react";
import { useWorkspacePathname as usePathname } from "@/client/workspace-navigation";
import { useDraftSafeRouter as useRouter } from "@/client/use-draft-safe-router";
import { useEffect, useRef, useState } from "react";
import {
	type Command as PaletteCommand,
	useFilteredCommandGroups,
} from "@/components/command-palette/registry";
import { Button } from "@/components/ui/button";
import {
	Command,
	CommandDialog,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandShortcut,
} from "@/components/ui/command";
import { usePageNavigationOptions } from "@/features/pages/client/use-page-list-options";
import { formatViewedAt } from "@/features/pages/lib/format-viewed-at";

import { searchWorkspaceQueryOptions } from "@/features/search/client/queries";
import type { SearchKind } from "@/features/search/schemas";

function useDebouncedValue(value: string, delayMs: number) {
	const [debounced, setDebounced] = useState(value);

	useEffect(() => {
		const timer = setTimeout(() => setDebounced(value), delayMs);
		return () => clearTimeout(timer);
	}, [value, delayMs]);

	return debounced;
}

const COMMAND_PREFIX = ">";

function SearchMessage({ children }: { children: React.ReactNode }) {
	return (
		<div
			role="option"
			aria-disabled="true"
			aria-selected="false"
			className="py-6 text-center text-muted-foreground text-sm"
		>
			{children}
		</div>
	);
}

export function SearchCommandDialog({
	open,
	onOpenChange,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const router = useRouter();
	const pathname = usePathname();
	const workspaceId = pathname.match(/^\/w\/([^/]+)/)?.[1] ?? null;
	const inputRef = useRef<HTMLInputElement>(null);
	const transfersFocusRef = useRef(false);
	const [query, setQuery] = useState("");
	const [kind, setKind] = useState<SearchKind>("all");

	const isCommandMode = query.startsWith(COMMAND_PREFIX);
	const commandQuery = isCommandMode ? query.slice(COMMAND_PREFIX.length) : "";
	const term = query.trim();
	const debounced = useDebouncedValue(term, 200);

	const search = useInfiniteQuery({
		...searchWorkspaceQueryOptions(workspaceId ?? "", debounced, kind),
		enabled:
			open && Boolean(workspaceId) && !isCommandMode && debounced.length >= 2,
	});
	const includePages = kind === "all" || kind === "page";
	const navigation = useQuery({
		...usePageNavigationOptions(workspaceId ?? ""),
		enabled: open && Boolean(workspaceId) && includePages && term.length === 0,
	});

	const searchingCurrentTerm = term.length >= 2 && term === debounced;
	const recents = includePages ? (navigation.data?.recents ?? []) : [];
	const recentPages = !term
		? recents
		: term.length >= 2 &&
			  includePages &&
			  (!searchingCurrentTerm || (!search.data && !search.isError))
			? recents.filter((page) =>
					(page.title || "Untitled").toLowerCase().includes(term.toLowerCase()),
				)
			: [];
	const results =
		!isCommandMode && searchingCurrentTerm
			? [
					...new Map(
						(search.data?.pages.flatMap((page) => page.items) ?? []).map(
							(item) => [`${item.kind}:${item.id}`, item],
						),
					).values(),
				]
			: [];
	const commandGroups = useFilteredCommandGroups(commandQuery);

	function close() {
		setQuery("");
		onOpenChange(false);
	}

	function runCommand(command: PaletteCommand) {
		// The palette unmounts immediately. Read a ref during its focus cleanup
		// so dialog commands keep focus, while navigation restores the launcher.
		transfersFocusRef.current = command.opensDialog === true;
		close();
		command.run();
	}

	return (
		<CommandDialog
			open={open}
			onOpenChange={(next) => (next ? onOpenChange(true) : close())}
			title={isCommandMode ? "Commands" : "Search"}
			description={
				isCommandMode
					? "Run a command"
					: "Search pages, tasks, and canvases, or type > for commands"
			}
			initialFocus={inputRef}
			finalFocus={() => !transfersFocusRef.current}
		>
			<Command
				label={isCommandMode ? "Commands" : "Search workspace"}
				shouldFilter={false}
			>
				<CommandInput
					ref={inputRef}
					maxLength={200}
					placeholder={
						isCommandMode
							? "Type a command..."
							: "Search workspace, or > for commands..."
					}
					value={query}
					onValueChange={setQuery}
				/>
				{!isCommandMode && (
					<fieldset
						className="flex min-w-0 flex-wrap gap-1 border-b px-1 py-2 sm:px-3"
						aria-label="Search types"
					>
						{(["all", "page", "task", "canvas"] as const).map((value) => (
							<Button
								key={value}
								type="button"
								size="sm"
								className="max-sm:px-2"
								variant={kind === value ? "secondary" : "ghost"}
								aria-pressed={kind === value}
								onClick={() => setKind(value)}
							>
								{
									{
										all: "All",
										page: "Pages",
										task: "Tasks",
										canvas: "Canvases",
									}[value]
								}
							</Button>
						))}
					</fieldset>
				)}
				<CommandList>
					{isCommandMode ? (
						commandGroups.length > 0 ? (
							commandGroups.map(({ group, commands }) => (
								<CommandGroup key={group} heading={group}>
									{commands.map((command) => (
										<CommandItem
											key={command.id}
											value={command.id}
											onSelect={() => runCommand(command)}
										>
											{command.icon ? (
												<command.icon className="text-muted-foreground" />
											) : (
												<CornerDownLeftIcon className="text-muted-foreground" />
											)}
											<span className="truncate">{command.title}</span>
											{command.shortcut ? (
												<CommandShortcut>{command.shortcut}</CommandShortcut>
											) : null}
										</CommandItem>
									))}
								</CommandGroup>
							))
						) : (
							<SearchMessage>No matching commands.</SearchMessage>
						)
					) : !term && !includePages ? (
						<SearchMessage>
							Type at least 2 characters to search{" "}
							{kind === "task" ? "tasks" : "canvases"}.
						</SearchMessage>
					) : !term && navigation.isError ? (
						<div className="flex flex-col items-center gap-2 py-6 text-center text-destructive text-sm">
							<p role="alert">Recent pages could not be loaded.</p>
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => void navigation.refetch()}
							>
								Try again
							</Button>
						</div>
					) : recentPages.length > 0 ? (
						<CommandGroup heading={term ? "Matching recent pages" : "Recent"}>
							{recentPages.map((item) => (
								<CommandItem
									key={item.id}
									value={`page:${item.id}`}
									onSelect={() => {
										close();
										router.push(`/w/${item.workspaceId}/p/${item.id}`);
									}}
								>
									{item.icon ? (
										<span aria-hidden>{item.icon}</span>
									) : (
										<FileTextIcon className="text-muted-foreground" />
									)}
									<div className="flex min-w-0 flex-1 items-center gap-3">
										<span className="min-w-0 flex-1 truncate">
											{item.title || "Untitled"}
										</span>
										{item.lastViewedAt ? (
											<span className="shrink-0 text-muted-foreground text-xs">
												{formatViewedAt(item.lastViewedAt)}
											</span>
										) : null}
									</div>
								</CommandItem>
							))}
						</CommandGroup>
					) : search.isError && results.length === 0 && searchingCurrentTerm ? (
						<div className="flex flex-col items-center gap-2 py-6 text-center text-destructive text-sm">
							<p role="alert">Search could not be completed.</p>
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => void search.refetch()}
							>
								Try again
							</Button>
						</div>
					) : results.length > 0 ? (
						<CommandGroup heading="Results">
							{results.map((item) => (
								<CommandItem
									key={`${item.kind}:${item.id}`}
									value={`${item.kind}:${item.id}`}
									onSelect={() => {
										close();
										router.push(item.path);
									}}
								>
									{item.icon ? (
										<span aria-hidden>{item.icon}</span>
									) : item.kind === "canvas" ? (
										<ShapesIcon className="text-muted-foreground" />
									) : item.kind === "task" ? (
										<CheckSquareIcon className="text-muted-foreground" />
									) : (
										<FileTextIcon className="text-muted-foreground" />
									)}
									<div className="flex min-w-0 flex-col">
										<span className="truncate">{item.title || "Untitled"}</span>
										<span className="truncate text-muted-foreground text-xs">
											{
												{
													page: "Page",
													task: item.completed ? "Completed task" : "Task",
													canvas: "Canvas",
												}[item.kind]
											}
											{item.pageTitle ? ` · ${item.pageTitle}` : ""}
										</span>
										{item.snippet ? (
											<span className="truncate text-muted-foreground text-xs">
												{item.snippet}
											</span>
										) : null}
									</div>
								</CommandItem>
							))}
							{search.hasNextPage && (
								<CommandItem
									value="load-more"
									disabled={search.isFetchingNextPage}
									onSelect={() => void search.fetchNextPage()}
								>
									{search.isFetchingNextPage ? "Loading…" : "Load more results"}
								</CommandItem>
							)}
							{search.isFetchNextPageError && (
								<p role="alert" className="px-3 py-2 text-sm text-destructive">
									Could not load more results. Try again.
								</p>
							)}
						</CommandGroup>
					) : (
						<SearchMessage>
							{!term
								? navigation.isFetching
									? "Loading recent pages..."
									: "No recently viewed pages."
								: term.length < 2
									? "Type at least 2 characters."
									: search.isFetching || !searchingCurrentTerm
										? "Searching..."
										: "No results found."}
						</SearchMessage>
					)}
				</CommandList>
			</Command>
		</CommandDialog>
	);
}
