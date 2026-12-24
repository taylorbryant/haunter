"use client";

import { BellIcon, CalendarIcon } from "lucide-react";
import dynamic from "next/dynamic";
import { useEffect, useRef, useState } from "react";
import { useDeviceTime } from "@/components/device-time-provider";
import { MOBILE_DATE_PRESETS } from "@/components/due-date-presets";
import { Button } from "@/components/ui/button";
import {
	Drawer,
	DrawerContent,
	DrawerDescription,
	DrawerHeader,
	DrawerTitle,
	DrawerTrigger,
} from "@/components/ui/drawer";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import { formatDueDatePickerAccessibleName } from "@/features/tasks/lib/due-date-accessibility";
import type { TaskReminderOffsetMinutes } from "@/features/tasks/lib/reminder-options";
import { useIsMobile } from "@/hooks/use-mobile";
import {
	formatDueDateTimeLabel,
	parseIsoDate,
	toIsoDate,
} from "@/lib/due-date";
import { cn } from "@/lib/utils";

export type DueDateValue = {
	date: string | null;
	time: string | null;
	reminderOffsetMinutes: TaskReminderOffsetMinutes;
};

// Every task row renders a picker trigger, but the calendar library behind
// the picker body is only needed once one opens. Load the body on demand and
// start that download as soon as a pointer or focus reaches the trigger.
const loadDesktopFields = () => import("./due-date-picker-fields");
const loadMobileFields = () => import("./due-date-picker-mobile-fields");

function DueDatePickerFieldsFallback({ className }: { className?: string }) {
	return (
		<div
			role="status"
			aria-label="Loading date picker"
			aria-busy="true"
			className={cn("motion-safe:animate-pulse", className)}
		/>
	);
}

const DesktopDueDatePickerFields = dynamic(
	() => loadDesktopFields().then((module) => module.DesktopDueDatePickerFields),
	{
		ssr: false,
		loading: () => <DueDatePickerFieldsFallback className="h-96 w-[26rem]" />,
	},
);

const MobileDueDatePickerFields = dynamic(
	() => loadMobileFields().then((module) => module.MobileDueDatePickerFields),
	{
		ssr: false,
		loading: () => <DueDatePickerFieldsFallback className="min-h-0 flex-1" />,
	},
);

/** Shared due-date chip with presets, a calendar, and an optional local time. */
export function DueDatePicker({
	value,
	time = null,
	reminderOffsetMinutes = null,
	onChange,
	className,
	ariaLabel = "Due date, time, and reminder",
	overdue = false,
	disabled = false,
}: {
	value: string | null;
	time?: string | null;
	reminderOffsetMinutes?: TaskReminderOffsetMinutes;
	onChange: (next: DueDateValue) => void;
	className?: string;
	ariaLabel?: string;
	overdue?: boolean;
	disabled?: boolean;
}) {
	const deviceTime = useDeviceTime();
	const isMobile = useIsMobile();
	const [open, setOpen] = useState(false);
	const [draft, setDraft] = useState<DueDateValue>({
		date: value,
		time,
		reminderOffsetMinutes,
	});
	const draftRef = useRef(draft);
	const dirtyRef = useRef(false);
	const selected = draft.date ? parseIsoDate(draft.date) : undefined;
	const today = deviceTime.ready ? parseIsoDate(deviceTime.today) : null;
	const [visibleMonth, setVisibleMonth] = useState<Date | undefined>(selected);
	const accessibleName = formatDueDatePickerAccessibleName({
		action: ariaLabel,
		overdue,
		dueDate: value,
		dueTime: time,
		reminderOffsetMinutes,
		today: deviceTime.ready ? deviceTime.today : null,
		loading: !deviceTime.ready,
		disabled: disabled || !deviceTime.ready,
	});

	useEffect(() => {
		if (!disabled) return;
		dirtyRef.current = false;
		setOpen(false);
	}, [disabled]);

	function preloadFields() {
		if (disabled) return;
		void (isMobile ? loadMobileFields() : loadDesktopFields());
	}

	function changeOpen(nextOpen: boolean) {
		if (disabled) {
			dirtyRef.current = false;
			setOpen(false);
			return;
		}
		if (nextOpen && today) {
			const nextDraft = { date: value, time, reminderOffsetMinutes };
			draftRef.current = nextDraft;
			setDraft(nextDraft);
			setVisibleMonth(value ? parseIsoDate(value) : today);
			dirtyRef.current = false;
		} else if (!nextOpen) {
			setOpen(false);
			const latestDraft = draftRef.current;
			const shouldApply =
				dirtyRef.current &&
				(latestDraft.date !== value ||
					latestDraft.time !== time ||
					latestDraft.reminderOffsetMinutes !== reminderOffsetMinutes);
			dirtyRef.current = false;
			if (shouldApply) onChange(latestDraft);
			return;
		}
		setOpen(nextOpen);
	}

	function changeDraft(next: DueDateValue) {
		if (disabled) return;
		dirtyRef.current = true;
		draftRef.current = next;
		setDraft(next);
	}

	function changeDate(date: Date | undefined) {
		if (date) setVisibleMonth(date);
		changeDraft({
			date: date ? toIsoDate(date) : null,
			time: date ? draft.time : null,
			reminderOffsetMinutes: date ? draft.reminderOffsetMinutes : null,
		});
	}

	if (!today) {
		return (
			<button
				type="button"
				disabled
				aria-busy="true"
				aria-label={accessibleName}
				className={cn(
					"outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
					className,
				)}
			>
				<CalendarIcon className="size-4 shrink-0" aria-hidden="true" />
				{value ? "Loading…" : "Due"}
			</button>
		);
	}

	const trigger = (
		<button
			type="button"
			disabled={disabled}
			className={cn(
				"outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
				className,
			)}
			aria-label={accessibleName}
			onPointerEnter={preloadFields}
			onFocus={preloadFields}
		>
			<CalendarIcon className="size-4 shrink-0" aria-hidden="true" />
			<span>
				{overdue && "Overdue · "}
				{value ? formatDueDateTimeLabel(value, time, today) : "Due"}
			</span>
			{value && reminderOffsetMinutes !== null ? (
				<BellIcon className="size-3 shrink-0" aria-hidden="true" />
			) : null}
		</button>
	);

	const pickerActions = (
		<>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				disabled={!draft.date}
				onClick={() =>
					changeDraft({
						date: null,
						time: null,
						reminderOffsetMinutes: null,
					})
				}
			>
				Clear
			</Button>
			<Button
				type="button"
				variant="secondary"
				size="sm"
				onClick={() => changeOpen(false)}
			>
				Done
			</Button>
		</>
	);

	if (isMobile) {
		return (
			<Drawer showSwipeHandle open={open} onOpenChange={changeOpen}>
				<DrawerTrigger render={trigger} />
				<DrawerContent className="h-[90dvh] max-h-[90dvh]">
					<DrawerHeader className="border-b px-4 pb-3 text-left">
						<DrawerTitle>Date</DrawerTitle>
						<DrawerDescription className="sr-only">
							Choose a due date, time, and reminder
						</DrawerDescription>
					</DrawerHeader>
					<MobileDueDatePickerFields
						draft={draft}
						visibleMonth={visibleMonth}
						presets={MOBILE_DATE_PRESETS.map((preset) => ({
							label: preset.label,
							date: preset.date(today),
						}))}
						onDraftChange={changeDraft}
						onVisibleMonthChange={setVisibleMonth}
						onDone={() => changeOpen(false)}
					/>
				</DrawerContent>
			</Drawer>
		);
	}

	return (
		<Popover open={open} onOpenChange={changeOpen}>
			<PopoverTrigger render={trigger} />
			<PopoverContent
				aria-label="Due date, time, and reminder"
				className="w-auto max-w-[calc(100vw-1rem)] p-0"
				align="end"
			>
				<DesktopDueDatePickerFields
					draft={draft}
					today={today}
					visibleMonth={visibleMonth}
					onVisibleMonthChange={setVisibleMonth}
					onDateChange={changeDate}
					onDraftChange={changeDraft}
				/>
				<div className="flex items-center justify-between border-t p-2">
					{pickerActions}
				</div>
			</PopoverContent>
		</Popover>
	);
}
