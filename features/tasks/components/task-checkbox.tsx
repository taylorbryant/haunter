import { cn } from "@/lib/utils";

export function TaskCheckbox({
	checked,
	disabled,
	title,
	onChange,
}: {
	checked: boolean;
	disabled: boolean;
	title: string;
	onChange: (checked: boolean) => void;
}) {
	return (
		// Keep the native box at 16px. The label uses the surrounding gap for taps.
		<label
			contentEditable={false}
			className={cn(
				"-mx-1 flex size-6 shrink-0 items-center justify-center pointer-coarse:-mx-2 pointer-coarse:-my-2 pointer-coarse:h-10 pointer-coarse:w-8",
				!disabled && "cursor-pointer",
			)}
		>
			<input
				type="checkbox"
				checked={checked}
				disabled={disabled}
				className="size-4 accent-primary enabled:cursor-pointer"
				aria-label={`${checked ? "Mark task open" : "Mark task done"} — ${title || "Untitled task"}`}
				onChange={(event) => onChange(event.target.checked)}
			/>
		</label>
	);
}
