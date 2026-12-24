"use client";

import { useEmbeddedEditor } from "./embedded-editor-context";
import { createExtension } from "@blocknote/core";
import {
	createReactBlockSpec,
	type ReactCustomBlockRenderProps,
} from "@blocknote/react";
import {
	createContext,
	type FocusEvent,
	type KeyboardEvent,
	useContext,
	useEffect,
} from "react";
import { useDeviceTimeOrLocalFallback } from "@/components/device-time-provider";
import { DueDatePicker } from "@/components/due-date-picker";
import { AssigneePicker } from "@/features/members/components/assignee-picker";
import {
	parseTaskDateShortcut,
	taskInlineText,
} from "@/features/tasks/lib/parse-task-input";
import { TASK_TITLE_MAX_LENGTH } from "@/features/tasks/schemas";
import type { SelectedTask } from "@/features/tasks/current-view";
import { parseTaskReminderOffset } from "@/features/tasks/lib/reminder-options";
import { AUTO_TASK_ASSIGNEE } from "@/features/tasks/lib/task-block-props";
import {
	formatDueDateTimeLabel,
	isDueOverdue,
	parseIsoDate,
} from "@/lib/due-date";

export const TaskBlockCurrentUserContext = createContext<string | null>(null);

// Input rules run outside React. Resolve the creator at insertion time so
// collaborators see the same persisted assignee, including after offline sync.
const taskCreators = new WeakMap<object, string>();
export function registerTaskCreator(editor: object, userId: string | null) {
	if (userId) taskCreators.set(editor, userId);
	return () => {
		taskCreators.delete(editor);
	};
}

const taskBlockConfig = {
	type: "task",
	propSchema: {
		checked: { default: false },
		due: { default: "" },
		dueTime: { default: "" },
		reminder: { default: "" },
		// Assigned member's user id. AUTO_TASK_ASSIGNEE means "default to
		// whoever creates/saves this new block"; "" is explicitly unassigned.
		assignee: { default: AUTO_TASK_ASSIGNEE },
	},
	content: "inline",
} as const;

function TaskBlockView({
	block,
	editor,
	contentRef,
}: ReactCustomBlockRenderProps<typeof taskBlockConfig>) {
	const { checked, due, dueTime, reminder, assignee } = block.props;
	const currentUserId = useContext(TaskBlockCurrentUserContext);
	const embedded = useEmbeddedEditor();
	const deviceTime = useDeviceTimeOrLocalFallback();
	const shownAssignee =
		assignee === AUTO_TASK_ASSIGNEE ? (currentUserId ?? "") : assignee;
	// BlockNote's editable=false stops text editing, but this custom
	// checkbox/date UI fires its own handlers — gate them too so a
	// read-only viewer can't toggle props.
	const readOnly = !editor.isEditable;
	const limitedEmbed = !!embedded && !embedded.taskControls;
	const reportSelection = embedded?.taskSelectionChanged;
	const taskTitle = taskInlineText(block.content).slice(
		0,
		TASK_TITLE_MAX_LENGTH,
	);
	const taskSnapshot = JSON.stringify({
		taskId: null,
		pageId: embedded?.pageId ?? null,
		sourceBlockId: block.id,
		title: taskTitle,
		completed: checked,
		assigneeId: shownAssignee || null,
		dueDate: due || null,
		dueTime: dueTime || null,
		reminderOffsetMinutes: parseTaskReminderOffset(reminder),
	});
	useEffect(() => {
		reportSelection?.(block.id, JSON.parse(taskSnapshot) as SelectedTask);
	}, [reportSelection, block.id, taskSnapshot]);
	useEffect(
		() => () => reportSelection?.(block.id, undefined),
		[reportSelection, block.id],
	);
	function selectTask() {
		reportSelection?.(block.id, JSON.parse(taskSnapshot) as SelectedTask, true);
	}

	function update(props: {
		checked?: boolean;
		due?: string;
		dueTime?: string;
		reminder?: string;
		assignee?: string;
	}) {
		if (!editor.isEditable) return;
		editor.updateBlock(block, {
			props: { ...block.props, ...props },
		});
	}

	function applyDateShortcut() {
		if (!editor.isEditable) return;

		const latest = editor.getBlock(block.id);
		if (latest?.type !== "task") return;

		const parsed = parseTaskDateShortcut(latest.content, latest.props.due);
		if (!parsed) return;

		editor.updateBlock(latest, {
			content: parsed.title,
			props: { due: parsed.dueDate, dueTime: parsed.dueTime ?? "" },
		});
	}

	function handleBlur(event: FocusEvent<HTMLDivElement>) {
		const nextFocused = event.relatedTarget;
		if (
			nextFocused instanceof Node &&
			event.currentTarget.contains(nextFocused)
		) {
			return;
		}
		applyDateShortcut();
	}

	function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
		if (
			event.key !== "Enter" ||
			event.shiftKey ||
			event.metaKey ||
			event.ctrlKey ||
			event.altKey ||
			event.nativeEvent.isComposing ||
			event.keyCode === 229
		) {
			return;
		}
		requestAnimationFrame(applyDateShortcut);
	}

	const overdue =
		deviceTime.ready &&
		!checked &&
		isDueOverdue(
			due || null,
			dueTime === "" ? null : dueTime,
			deviceTime.today,
			deviceTime.currentTime,
		);

	return (
		// flex-wrap + the content's flex-basis floor: on narrow screens
		// the chip group drops to its own right-aligned line instead of
		// squeezing the task text into a sliver.
		// Observe blur and Enter events from the nested editor.
		<div
			className="haunter-task flex w-full flex-wrap items-start gap-2"
			onFocusCapture={selectTask}
			onPointerDown={selectTask}
			onBlur={handleBlur}
			onKeyDownCapture={handleKeyDown}
		>
			<span
				contentEditable={false}
				className="flex size-6 shrink-0 items-center justify-center"
			>
				<input
					type="checkbox"
					checked={checked}
					disabled={readOnly}
					onChange={(event) => update({ checked: event.target.checked })}
					className={`size-6 accent-primary ${readOnly ? "" : "cursor-pointer"}`}
					aria-label={`${checked ? "Mark task open" : "Mark task done"} — ${taskTitle || "Untitled task"}`}
				/>
			</span>
			<div
				ref={contentRef}
				className={
					checked
						? "min-w-0 flex-1 basis-48 text-muted-foreground line-through"
						: "min-w-0 flex-1 basis-48"
				}
			/>
			<div
				contentEditable={false}
				// Mobile: a full-width row below the title, left-aligned and
				// indented past the checkbox (like the Tasks page). sm+: inline
				// on the right of the title.
				className="flex w-full max-w-full flex-wrap items-center gap-1 pl-8 sm:ml-auto sm:w-auto sm:pl-0"
			>
				{limitedEmbed ? (
					shownAssignee ? (
						<span className="text-sm text-muted-foreground">Assigned</span>
					) : null
				) : (
					<AssigneePicker
						value={shownAssignee === "" ? null : shownAssignee}
						disabled={readOnly}
						onChange={(next) => update({ assignee: next ?? "" })}
					/>
				)}
				{(readOnly || limitedEmbed) && due === "" ? null : readOnly ||
				  limitedEmbed ? (
					<span
						className={`flex min-h-6 max-w-full items-center gap-1 rounded-md py-0.5 pr-1.5 pl-1 text-xs pointer-coarse:min-h-10 ${
							overdue
								? "bg-destructive/10 text-danger-text"
								: "bg-muted text-strong-foreground"
						}`}
					>
						{overdue && "Overdue · "}
						{deviceTime.ready
							? formatDueDateTimeLabel(
									due,
									dueTime || null,
									parseIsoDate(deviceTime.today),
								)
							: "Loading…"}
					</span>
				) : (
					<DueDatePicker
						overdue={overdue}
						value={due === "" ? null : due}
						time={dueTime === "" ? null : dueTime}
						reminderOffsetMinutes={
							reminder === "" ? null : parseTaskReminderOffset(reminder)
						}
						onChange={(next) =>
							update({
								due: next.date ?? "",
								dueTime: next.time ?? "",
								reminder:
									next.reminderOffsetMinutes === null
										? ""
										: String(next.reminderOffsetMinutes),
							})
						}
						className={`flex min-h-6 max-w-full cursor-pointer items-center gap-1 rounded-md py-0.5 pr-1.5 pl-1 text-xs pointer-coarse:min-h-10 ${
							due === ""
								? "text-strong-foreground hover:bg-muted focus-visible:bg-muted aria-expanded:bg-muted"
								: overdue
									? "bg-destructive/10 text-danger-text"
									: "bg-muted text-strong-foreground"
						}`}
					/>
				)}
			</div>
		</div>
	);
}

export const taskBlockSpec = createReactBlockSpec(
	taskBlockConfig,
	{
		render: TaskBlockView,
	},
	// Markdown-style shortcuts: typing "[] " or "[x] " converts the block to a
	// task, mirroring BlockNote's built-in checkListItem rules.
	[
		createExtension({
			key: "task-shortcuts",
			inputRules: [
				{
					find: /^\s?\[\s*\]\s$/,
					replace({ editor }) {
						return {
							type: "task",
							props: {
								checked: false,
								assignee: taskCreators.get(editor) ?? "",
							},
						};
					},
				},
				{
					find: /^\s?\[[Xx]\]\s$/,
					replace({ editor }) {
						return {
							type: "task",
							props: {
								checked: true,
								assignee: taskCreators.get(editor) ?? "",
							},
						};
					},
				},
			],
		}),
	],
);
