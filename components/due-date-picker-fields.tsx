"use client";

import { BellIcon, ClockIcon } from "lucide-react";
import type { DueDateValue } from "@/components/due-date-picker";
import { DATE_PRESETS, TIME_PRESETS } from "@/components/due-date-presets";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
	formatTaskReminderLabel,
	parseTaskReminderOffset,
	TASK_REMINDER_OPTIONS,
} from "@/features/tasks/lib/reminder-options";
import { formatDueDateLabel, parseIsoDate, toIsoDate } from "@/lib/due-date";

/**
 * Desktop popover body: calendar, presets, time, and reminder. It loads on
 * demand because the calendar library is only needed once a picker opens.
 */
export function DesktopDueDatePickerFields({
	draft,
	today,
	visibleMonth,
	onVisibleMonthChange,
	onDateChange,
	onDraftChange,
}: {
	draft: DueDateValue;
	today: Date;
	visibleMonth: Date | undefined;
	onVisibleMonthChange: (month: Date | undefined) => void;
	onDateChange: (date: Date | undefined) => void;
	onDraftChange: (next: DueDateValue) => void;
}) {
	const selected = draft.date ? parseIsoDate(draft.date) : undefined;
	return (
		<>
			<div className="flex min-w-0 flex-col sm:flex-row">
				<Calendar
					mode="single"
					selected={selected}
					month={visibleMonth}
					onMonthChange={onVisibleMonthChange}
					onSelect={onDateChange}
					className="w-full sm:w-fit"
				/>
				<div className="flex min-w-36 flex-col gap-0.5 border-t p-2 sm:border-t-0 sm:border-l">
					{DATE_PRESETS.map((preset) => {
						const date = preset.date(today);
						const iso = toIsoDate(date);
						return (
							<Button
								key={preset.label}
								type="button"
								variant={draft.date === iso ? "secondary" : "ghost"}
								size="sm"
								className="justify-between gap-3 font-normal"
								onClick={() => onDateChange(date)}
							>
								{preset.label}
								<span className="text-muted-foreground text-xs">
									{formatDueDateLabel(iso, today) === preset.label
										? date.toLocaleDateString(undefined, {
												weekday: "short",
											})
										: formatDueDateLabel(iso, today)}
								</span>
							</Button>
						);
					})}
				</div>
			</div>
			<Separator />
			<div className="flex flex-col gap-2 p-2">
				<div className="flex min-w-0 items-center gap-2">
					<ClockIcon
						className="size-4 shrink-0 stroke-muted-foreground"
						aria-hidden="true"
					/>
					<input
						type="time"
						name="dueTime"
						value={draft.time ?? ""}
						disabled={!draft.date}
						aria-label="Due time"
						className="min-w-0 flex-1 rounded-md border bg-transparent px-2 py-1.5 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm"
						onChange={(event) =>
							onDraftChange({
								date: draft.date,
								time: event.target.value || null,
								reminderOffsetMinutes: draft.reminderOffsetMinutes,
							})
						}
					/>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={!draft.date || draft.time === null}
						onClick={() =>
							onDraftChange({
								date: draft.date,
								time: null,
								reminderOffsetMinutes: draft.reminderOffsetMinutes,
							})
						}
					>
						No time
					</Button>
				</div>
				<div className="flex flex-wrap gap-1 pl-6">
					{TIME_PRESETS.map((preset) => (
						<Button
							key={preset.value}
							type="button"
							variant={draft.time === preset.value ? "secondary" : "ghost"}
							size="sm"
							disabled={!draft.date}
							onClick={() =>
								onDraftChange({
									date: draft.date,
									time: preset.value,
									reminderOffsetMinutes: draft.reminderOffsetMinutes,
								})
							}
						>
							{preset.label}
						</Button>
					))}
				</div>
			</div>
			<div className="flex items-center gap-2 border-t p-2">
				<BellIcon
					className="size-4 shrink-0 stroke-muted-foreground"
					aria-hidden="true"
				/>
				<Select
					items={TASK_REMINDER_OPTIONS.map((option) => ({
						label:
							option.value === "0" && draft.time === null
								? formatTaskReminderLabel(0, null)
								: option.label,
						value: option.value,
					}))}
					value={
						draft.reminderOffsetMinutes === null
							? "none"
							: String(draft.reminderOffsetMinutes)
					}
					disabled={!draft.date}
					onValueChange={(next) =>
						onDraftChange({
							...draft,
							reminderOffsetMinutes:
								next === null ? null : parseTaskReminderOffset(next),
						})
					}
				>
					<SelectTrigger
						size="sm"
						className="w-full border-0 bg-transparent shadow-none"
						aria-label="Task reminder"
					>
						<SelectValue placeholder="No reminder" />
					</SelectTrigger>
					<SelectContent align="start" alignItemWithTrigger={false}>
						{TASK_REMINDER_OPTIONS.map((option) => (
							<SelectItem key={option.value} value={option.value}>
								{option.value === "0" && draft.time === null
									? formatTaskReminderLabel(0, null)
									: option.label}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
		</>
	);
}
