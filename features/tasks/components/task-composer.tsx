"use client";

import { WorkspaceLink } from "@/client/workspace-navigation";
import { CalendarIcon, PlusIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { DueDatePicker, type DueDateValue } from "@/components/due-date-picker";
import { ResponsiveDialogFooter } from "@/components/responsive-dialog";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { AssigneePicker } from "@/features/members/components/assignee-picker";
import {
	getLoadedTaskInputParser,
	loadTaskInputParser,
} from "@/features/tasks/client/task-input-parser";
import type { ParsedTaskInput } from "@/features/tasks/lib/parse-task-input";
import type { TaskReminderOffsetMinutes } from "@/features/tasks/lib/reminder-options";
import {
	TASK_TITLE_MAX_LENGTH,
	TASK_TITLE_TOO_LONG_MESSAGE,
} from "@/features/tasks/schemas";
import { formatDueDateTimeLabel } from "@/lib/due-date";
import { cn } from "@/lib/utils";

type TaskReceipt = { href: string; message: string };

export type TaskSubmissionResult =
	{ ok: true; receipt?: TaskReceipt } | { ok: false; error: string };

/** Keep the native input visible while the date chip previews the parsed schedule. */
export function TaskComposer({
	currentUserId,
	onSubmit,
	onCancel,
	onPendingChange,
	onSuccess,
	defaultDueDate = null,
	mode = "full",
	inputRef: providedInputRef,
}: {
	currentUserId: string | null;
	onSubmit: (input: {
		title: string;
		dueDate: string | null;
		dueTime: string | null;
		reminderOffsetMinutes: TaskReminderOffsetMinutes;
		assigneeId?: string | null;
	}) => Promise<TaskSubmissionResult>;
	onCancel?: () => void;
	onPendingChange?: (pending: boolean) => void;
	onSuccess?: () => void;
	defaultDueDate?: string | null;
	mode?: "full" | "compact" | "dialog";
	inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
	const errorId = useId();
	const [receipt, setReceipt] = useState<TaskReceipt>();
	const localInputRef = useRef<HTMLInputElement>(null);
	const inputRef = providedInputRef ?? localInputRef;
	const [text, setText] = useState("");
	// Undefined means untouched, so a parsed phrase can override the contextual
	// default. Null means the user explicitly cleared the date.
	const [manualDue, setManualDue] = useState<DueDateValue | undefined>();
	// Set when the user dismisses a detected phrase so it stays dismissed.
	const [ignoredMatchText, setIgnoredMatchText] = useState<string | null>(null);
	const [assigneeId, setAssigneeId] = useState<string | null>(currentUserId);
	const [assigneeTouched, setAssigneeTouched] = useState(false);
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!assigneeTouched) setAssigneeId(currentUserId);
	}, [assigneeTouched, currentUserId]);

	// The date parser arrives on demand. Until it does, the text is a plain
	// title; once loaded, the date chip previews the schedule.
	const [parser, setParser] = useState(getLoadedTaskInputParser);
	const ensureParser = useCallback(() => {
		if (parser) return;
		void loadTaskInputParser().then(
			(module) => setParser(() => module),
			() => {
				/* Submission retries a failed preload and reports any error. */
			},
		);
	}, [parser]);
	useEffect(() => {
		if (text) ensureParser();
	}, [text, ensureParser]);

	function resolveFields(parsed?: ParsedTaskInput) {
		const inferred =
			parsed?.match && parsed.match.text !== ignoredMatchText ? parsed : null;
		return {
			activeMatch: inferred?.match,
			title: inferred?.title ?? text.trim(),
			dueDate: manualDue
				? manualDue.date
				: (inferred?.dueDate ?? defaultDueDate),
			dueTime: manualDue ? manualDue.time : (inferred?.dueTime ?? null),
			reminderOffsetMinutes: manualDue?.reminderOffsetMinutes ?? null,
		};
	}
	const preview = resolveFields(parser?.parseTaskInput(text));
	const { activeMatch, title, dueDate, dueTime, reminderOffsetMinutes } =
		preview;

	async function submit() {
		if (!title || pending) return;
		setError(null);
		setReceipt(undefined);
		setPending(true);
		onPendingChange?.(true);
		const submitAssigneeId =
			assigneeTouched || assigneeId !== null ? assigneeId : undefined;
		const submittedDraft = {
			text,
			manualDue,
			ignoredMatchText,
			assigneeId,
			assigneeTouched,
		};
		const clearsOptimistically = mode === "compact";
		let result: TaskSubmissionResult;
		try {
			const fields = parser
				? preview
				: resolveFields((await loadTaskInputParser()).parseTaskInput(text));
			if (fields.title.length > TASK_TITLE_MAX_LENGTH) {
				setError(TASK_TITLE_TOO_LONG_MESSAGE);
				inputRef.current?.focus();
				return;
			}
			if (clearsOptimistically) {
				setText("");
				setManualDue(undefined);
				setIgnoredMatchText(null);
				setAssigneeId(currentUserId);
				setAssigneeTouched(false);
			}
			result = await onSubmit({
				title: fields.title,
				dueDate: fields.dueDate,
				dueTime: fields.dueTime,
				reminderOffsetMinutes: fields.reminderOffsetMinutes,
				...(submitAssigneeId !== undefined
					? { assigneeId: submitAssigneeId }
					: {}),
			});
		} catch {
			result = {
				ok: false,
				error: "Task could not be added. Try again.",
			};
		} finally {
			setPending(false);
			onPendingChange?.(false);
		}
		if (result.ok) {
			setReceipt(result.receipt);
			if (!clearsOptimistically) {
				setText("");
				setManualDue(undefined);
				setIgnoredMatchText(null);
				setAssigneeId(currentUserId);
				setAssigneeTouched(false);
			}
			if (onSuccess) onSuccess();
			else inputRef.current?.focus();
		} else {
			if (clearsOptimistically) {
				setText(submittedDraft.text);
				setManualDue(submittedDraft.manualDue);
				setIgnoredMatchText(submittedDraft.ignoredMatchText);
				setAssigneeId(submittedDraft.assigneeId);
				setAssigneeTouched(submittedDraft.assigneeTouched);
			}
			setError(result.error);
		}
	}

	function changeText(next: string) {
		setText(next);
		if (receipt) setReceipt(undefined);
		if (error) setError(null);
	}

	function clearDate() {
		setManualDue({
			date: null,
			time: null,
			reminderOffsetMinutes: null,
		});
		if (activeMatch) setIgnoredMatchText(activeMatch.text);
		else setIgnoredMatchText(null);
	}

	if (mode === "compact") {
		return (
			<div className="border-b py-2">
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<div className="relative min-w-0 flex-1">
						<input
							ref={inputRef}
							readOnly={pending}
							value={text}
							placeholder="Add a task for today…"
							onFocus={ensureParser}
							aria-label="Add a task"
							aria-invalid={error ? true : undefined}
							aria-describedby={error ? errorId : undefined}
							className="keyboard-focus-ring w-full rounded-sm bg-transparent font-medium text-base leading-6 outline-none [--keyboard-focus-ring-size:2px] placeholder:text-muted-foreground sm:text-sm"
							onChange={(event) => changeText(event.target.value)}
							onKeyDown={(event) => {
								if (event.nativeEvent.isComposing || event.keyCode === 229)
									return;
								if (event.key === "Enter") void submit();
							}}
						/>
					</div>
					{dueDate ? (
						<span
							className={cn(
								"flex items-center gap-1 text-muted-foreground text-xs max-sm:order-last max-sm:basis-full",
								!activeMatch && "max-sm:hidden",
							)}
						>
							<CalendarIcon className="size-3.5" aria-hidden="true" />
							{dueDate === defaultDueDate && dueTime === null
								? "Today"
								: formatDueDateTimeLabel(dueDate, dueTime)}
						</span>
					) : null}
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						aria-label={pending ? "Adding task" : "Add task"}
						disabled={!title || pending}
						onClick={submit}
					>
						<PlusIcon />
					</Button>
				</div>
				<div role="status" className="text-sm">
					{receipt && (
						<div className="flex flex-wrap items-center gap-x-2 pt-1">
							{receipt.message}
							<WorkspaceLink
								className="inline-flex min-h-8 items-center font-medium underline underline-offset-4"
								href={receipt.href}
							>
								View task
							</WorkspaceLink>
						</div>
					)}
				</div>
				{error ? (
					<p
						id={errorId}
						role="alert"
						className="pt-1 text-destructive text-sm"
					>
						{error}
					</p>
				) : null}
			</div>
		);
	}

	const actions = (
		<>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				disabled={pending}
				onClick={() => onCancel?.()}
			>
				Cancel
			</Button>
			<Button
				type="button"
				size="sm"
				disabled={!title || pending}
				onClick={submit}
			>
				{pending ? "Adding…" : "Add task"}
			</Button>
		</>
	);

	return (
		<div
			className={cn(
				mode === "dialog" ? "flex flex-col gap-5" : "rounded-xl border",
			)}
		>
			<div className={cn("flex flex-col gap-2", mode !== "dialog" && "p-3")}>
				<div className="relative">
					<input
						ref={inputRef}
						disabled={pending}
						// Dialogs manage initial focus so they can remember their launcher.
						// eslint-disable-next-line jsx-a11y/no-autofocus -- the full composer opens after an explicit user action
						autoFocus={mode !== "dialog"}
						value={text}
						placeholder="Task name, e.g. “pick up meds tomorrow at 2”"
						onFocus={ensureParser}
						aria-label="Task name"
						aria-invalid={error ? true : undefined}
						aria-describedby={error ? errorId : undefined}
						className="keyboard-focus-ring w-full rounded-sm bg-transparent font-medium text-base leading-6 outline-none [--keyboard-focus-ring-size:2px] placeholder:text-muted-foreground sm:text-sm"
						onChange={(event) => changeText(event.target.value)}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing || event.keyCode === 229)
								return;
							if (event.key === "Enter") void submit();
							if (event.key === "Escape" && !pending) onCancel?.();
						}}
					/>
				</div>
				{error ? (
					<p id={errorId} role="alert" className="text-destructive text-sm">
						{error}
					</p>
				) : null}
				<div className="flex flex-wrap items-center gap-1.5">
					<AssigneePicker
						value={assigneeId}
						disabled={pending}
						onChange={(next) => {
							setAssigneeTouched(true);
							setAssigneeId(next);
						}}
						className="opacity-100 hover:bg-muted focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100"
					/>
					<DueDatePicker
						value={dueDate}
						time={dueTime}
						reminderOffsetMinutes={reminderOffsetMinutes}
						disabled={pending}
						onChange={(next) => {
							setManualDue(next);
							if (next.date === null && activeMatch) {
								setIgnoredMatchText(activeMatch.text);
							}
						}}
						className={cn(
							"flex items-center gap-1.5 rounded-md border py-1 pr-2 pl-1 text-xs",
							dueDate
								? "text-foreground"
								: "text-muted-foreground hover:bg-muted",
						)}
					/>
					{dueDate ? (
						<button
							type="button"
							disabled={pending}
							aria-label="Remove due date"
							className="flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
							onClick={clearDate}
						>
							<XIcon className="size-3" aria-hidden="true" />
						</button>
					) : null}
				</div>
			</div>
			{mode === "dialog" ? (
				<ResponsiveDialogFooter>{actions}</ResponsiveDialogFooter>
			) : (
				<>
					<Separator />
					<div className="flex items-center justify-end gap-2 p-2">
						{actions}
					</div>
				</>
			)}
		</div>
	);
}
