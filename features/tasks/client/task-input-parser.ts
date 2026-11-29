"use client";

type TaskInputParser = typeof import("@/features/tasks/lib/parse-task-input");

let loadedParser: TaskInputParser | null = null;
let loadingParser: Promise<TaskInputParser> | null = null;

/** The parser already loaded by an earlier composer, if any. */
export function getLoadedTaskInputParser(): TaskInputParser | null {
	return loadedParser;
}

/**
 * Natural-language date parsing depends on chrono-node, a large library that
 * only matters once someone types into a task composer. Loading it on demand
 * keeps it out of every workspace route's startup download.
 */
export function loadTaskInputParser(): Promise<TaskInputParser> {
	loadingParser ??= import("@/features/tasks/lib/parse-task-input").then(
		(module) => {
			loadedParser = module;
			return module;
		},
		(error) => {
			loadingParser = null;
			throw error;
		},
	);
	return loadingParser;
}
