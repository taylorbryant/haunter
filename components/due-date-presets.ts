function addDays(from: Date, days: number): Date {
	const date = new Date(from);
	date.setDate(date.getDate() + days);
	return date;
}

export const DATE_PRESETS: { label: string; date: (today: Date) => Date }[] = [
	{ label: "Today", date: (today) => addDays(today, 0) },
	{ label: "Tomorrow", date: (today) => addDays(today, 1) },
	{
		label: "This weekend",
		date: (today) => addDays(today, (6 - today.getDay() + 7) % 7),
	},
	{
		label: "Next week",
		date: (today) => addDays(today, (1 - today.getDay() + 7) % 7 || 7),
	},
	{
		label: "Next weekend",
		date: (today) => addDays(today, ((6 - today.getDay() + 7) % 7) + 7),
	},
];

export const MOBILE_DATE_PRESETS = DATE_PRESETS.filter(
	(preset) => preset.label !== "This weekend",
);

export const TIME_PRESETS = [
	{ label: "9 AM", value: "09:00" },
	{ label: "Noon", value: "12:00" },
	{ label: "3 PM", value: "15:00" },
	{ label: "6 PM", value: "18:00" },
] as const;
