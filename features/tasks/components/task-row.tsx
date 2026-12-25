"use client";

import { memo, type Ref } from "react";
import { FileTextIcon, Trash2Icon } from "lucide-react";
import { WorkspaceLink as Link } from "@/client/workspace-navigation";
import { DueDateChip, DueDatePicker } from "@/components/due-date-picker";
import { Button } from "@/components/ui/button";
import { AssigneePicker } from "@/features/members/components/assignee-picker";
import { isOptimisticTaskId } from "../client/queries";
import { TASK_TITLE_MAX_LENGTH, type TaskWithPage } from "../schemas";
import { parseIsoDate } from "@/lib/due-date";
import { TaskCheckbox } from "./task-checkbox";
import { useInlineEditFocus } from "@/hooks/use-inline-edit-focus";
import { cn } from "@/lib/utils";

export type TaskTitleDraft = { title: string; error?: string };
type TaskRowProps = {
	task: TaskWithPage;
	workspaceId: string;
	canEdit: boolean;
	compact: boolean;
	pending: boolean;
	editing: boolean;
	draft: TaskTitleDraft | undefined;
	selected: boolean;
	observed: boolean;
	focused: boolean;
	rowRef: Ref<HTMLLIElement> | undefined;
	today: string;
	overdue: boolean;
	onSelect: ((id: string) => void) | undefined;
	onCompletion(task: TaskWithPage, completed: boolean): Promise<void>;
	onSchedule(
		task: TaskWithPage,
		schedule: Pick<
			TaskWithPage,
			"dueDate" | "dueTime" | "reminderOffsetMinutes"
		>,
	): Promise<void>;
	onAssignee(
		task: TaskWithPage,
		id: string | null,
		name: string | null,
	): Promise<void>;
	onStartTitle(task: TaskWithPage): void;
	onChangeTitle(id: string, title: string): void;
	onCommitTitle(
		task: TaskWithPage,
		draft: TaskTitleDraft | undefined,
	): Promise<void>;
	onDiscardTitle(id: string): void;
	onDelete(task: TaskWithPage): void;
};

// Stable row props keep editing one title from rebuilding every date/assignee picker.
export const TaskRow = memo(function TaskRow({
	task,
	workspaceId,
	canEdit,
	compact,
	pending,
	editing,
	draft,
	selected,
	observed,
	focused,
	rowRef,
	today,
	overdue,
	onSelect,
	onCompletion,
	onSchedule,
	onAssignee,
	onStartTitle,
	onChangeTitle,
	onCommitTitle,
	onDiscardTitle,
	onDelete,
}: TaskRowProps) {
	const renameFocus = useInlineEditFocus();
	const canDelete = task.sourceBlockId === null && canEdit;
	return (
		<li
			ref={rowRef}
			data-task-id={task.id}
			aria-current={selected ? true : undefined}
			tabIndex={observed || focused ? 0 : undefined}
			onFocusCapture={() => onSelect?.(task.id)}
			onPointerDown={() => onSelect?.(task.id)}
			className={cn(
				// Content visibility clips hit targets outside the row. Leave room for the checkbox label.
				"group -mx-2 grid grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-x-3 p-2 outline-none focus-visible:ring-2 focus-visible:ring-ring [contain-intrinsic-size:0_52px] [content-visibility:auto] sm:flex",
				selected && "rounded-md bg-accent/40",
			)}
		>
			<TaskCheckbox
				title={task.title}
				checked={task.completed}
				disabled={!canEdit || isOptimisticTaskId(task.id) || pending}
				onChange={(checked) => void onCompletion(task, checked)}
			/>
			{/* On phones the chips can use the full row beneath the title and Delete. */}
			<div className="contents min-w-0 flex-1 sm:flex sm:items-start sm:gap-3">
				<div className={cn("min-w-0 flex-1", !canDelete && "col-span-2")}>
					{editing ? (
						<input
							// eslint-disable-next-line jsx-a11y/no-autofocus -- opened by an explicit tap on the title
							autoFocus
							value={draft?.title ?? task.title}
							aria-label="Task name"
							maxLength={TASK_TITLE_MAX_LENGTH}
							className="keyboard-focus-ring w-full rounded-sm bg-transparent text-base leading-tight outline-none [--keyboard-focus-ring-size:2px] sm:text-sm"
							onChange={(event) => onChangeTitle(task.id, event.target.value)}
							onKeyDown={(event) => {
								if (event.nativeEvent.isComposing || event.keyCode === 229)
									return;
								if (event.key === "Enter" || event.key === "Escape") {
									event.preventDefault();
									renameFocus.requestReturn(event.currentTarget);
								}
								if (event.key === "Enter") void onCommitTitle(task, draft);
								if (event.key === "Escape") {
									onDiscardTitle(task.id);
								}
							}}
							onBlur={() => void onCommitTitle(task, draft)}
						/>
					) : task.sourceBlockId === null &&
					  canEdit &&
					  !isOptimisticTaskId(task.id) ? (
						<button
							type="button"
							className={cn(
								"keyboard-focus-ring block max-w-full cursor-text rounded-sm text-left text-base leading-6 [overflow-wrap:anywhere] [--keyboard-focus-ring-size:2px] sm:text-sm",
								task.completed && "text-muted-foreground line-through",
							)}
							ref={renameFocus.returnTargetRef}
							aria-disabled={pending}
							onClick={() => {
								if (!pending) onStartTitle(task);
							}}
						>
							{task.title || "Untitled task"}
						</button>
					) : (
						<p
							className={cn(
								"text-base leading-6 [overflow-wrap:anywhere] sm:text-sm",
								task.completed && "text-muted-foreground line-through",
							)}
						>
							{task.title || "Untitled task"}
						</p>
					)}
					{draft?.error ? (
						<p role="alert" className="mt-1 text-destructive text-xs">
							{draft.error}
						</p>
					) : null}
					{task.pageId ? (
						<Link
							href={`/w/${workspaceId}/p/${task.pageId}`}
							className="keyboard-focus-ring flex min-h-6 w-fit max-w-full items-center gap-1 rounded-sm text-muted-foreground text-xs hover:text-strong-foreground [--keyboard-focus-ring-size:2px] pointer-coarse:min-h-8"
						>
							<FileTextIcon className="size-3" />
							<span className="truncate">{task.pageTitle || "Untitled"}</span>
						</Link>
					) : null}
				</div>
				<div className="col-span-2 col-start-2 flex min-w-0 max-w-full flex-wrap items-center gap-1 sm:max-w-[60%] sm:justify-end">
					{compact ? null : (
						<AssigneePicker
							value={task.assigneeId}
							label={task.assigneeName}
							disabled={!canEdit || isOptimisticTaskId(task.id) || pending}
							onChange={(next, label) =>
								void onAssignee(task, next, label ?? null)
							}
						/>
					)}
					{canEdit ? (
						<DueDatePicker
							overdue={overdue}
							value={task.dueDate}
							time={task.dueTime}
							reminderOffsetMinutes={task.reminderOffsetMinutes}
							disabled={isOptimisticTaskId(task.id) || pending}
							onChange={(next) =>
								void onSchedule(task, {
									dueDate: next.date,
									dueTime: next.time,
									reminderOffsetMinutes: next.reminderOffsetMinutes,
								})
							}
						/>
					) : task.dueDate !== null ? (
						<DueDateChip
							value={task.dueDate}
							time={task.dueTime}
							today={parseIsoDate(today)}
							overdue={overdue}
							reminderOffsetMinutes={task.reminderOffsetMinutes}
						/>
					) : null}
				</div>
			</div>
			{canDelete ? (
				<Button
					type="button"
					variant="ghost"
					size="icon"
					className="col-start-3 row-start-1 size-7 shrink-0 opacity-0 transition-opacity focus-visible:opacity-100 group-hover:opacity-100 pointer-coarse:-mt-2 pointer-coarse:size-10 pointer-coarse:opacity-100"
					aria-label={`Delete task — ${task.title || "Untitled task"}`}
					disabled={isOptimisticTaskId(task.id) || pending}
					onClick={() => onDelete(task)}
				>
					<Trash2Icon className="size-3.5" />
				</Button>
			) : null}
		</li>
	);
});
