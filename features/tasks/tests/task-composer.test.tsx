import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as parserLoader from "@/features/tasks/client/task-input-parser";
import * as parser from "@/features/tasks/lib/parse-task-input";
import { TaskComposer } from "@/features/tasks/components/task-composer";
import { installTestDom, uninstallTestDom } from "@/tests/setup-dom";

beforeEach(installTestDom);
afterEach(async () => {
	cleanup();
	mock.restore();
	await uninstallTestDom();
});

test("assignment has a useful name before and after resolving a member", async () => {
	const { AssigneePicker } =
		await import("@/features/members/components/assignee-picker");
	const props = { value: "user_2", onChange: () => {} };
	const view = render(<AssigneePicker {...props} />);
	expect(
		view.getByRole("button", { name: "Assigned to a workspace member" }),
	).toBeTruthy();
	view.rerender(<AssigneePicker {...props} label="Alex Example" />);
	expect(
		view.getByRole("button", { name: "Assigned to Alex Example" }),
	).toBeTruthy();
});

test("accepting an IME candidate keeps the draft until a separate Enter", async () => {
	const submit = mock(async () => ({
		ok: true as const,
		receipt: { message: "Scheduled for tomorrow", href: "/w/a/tasks?taskId=1" },
	}));
	const view = render(
		<TaskComposer currentUserId="user_1" mode="compact" onSubmit={submit} />,
	);
	const input = view.getByRole("textbox", {
		name: "Add a task",
	}) as HTMLInputElement;
	const draft = "日本語のメモ";
	const user = userEvent.setup({ document });
	await user.type(input, draft);
	fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
	expect(input.value).toBe(draft);
	expect(submit).not.toHaveBeenCalled();
	fireEvent.keyDown(input, { key: "Enter" });
	await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
	expect(submit).toHaveBeenCalledWith(
		expect.objectContaining({ title: draft }),
	);
	expect(view.getByRole("status").textContent).toContain(
		"Scheduled for tomorrow",
	);
	expect(
		view.getByRole("link", { name: "View task" }).getAttribute("href"),
	).toBe("/w/a/tasks?taskId=1");
});

test("compact task creation clears immediately and restores a rejected draft", async () => {
	const user = userEvent.setup({ document });
	let finish: ((result: { ok: false; error: string }) => void) | undefined;
	const request = new Promise<{ ok: false; error: string }>((resolve) => {
		finish = resolve;
	});
	const view = render(
		<TaskComposer
			currentUserId="user_1"
			mode="compact"
			onSubmit={() => request}
		/>,
	);
	const input = view.getByRole("textbox", { name: "Add a task" });
	await user.type(input, "Call Taylor");
	await user.click(view.getByRole("button", { name: "Add task" }));

	expect((input as HTMLInputElement).value).toBe("");
	finish?.({ ok: false, error: "Could not save task" });
	await waitFor(() =>
		expect((input as HTMLInputElement).value).toBe("Call Taylor"),
	);
	expect(view.getByRole("alert").textContent).toContain("Could not save task");
});

test("Enter waits for the first parser download before scheduling a task", async () => {
	const download = Promise.withResolvers<typeof parser>();
	spyOn(parserLoader, "getLoadedTaskInputParser").mockReturnValue(null);
	spyOn(parserLoader, "loadTaskInputParser").mockReturnValue(download.promise);
	const submit = mock(async () => ({ ok: true as const }));
	const user = userEvent.setup({ document });
	const view = render(
		<TaskComposer
			currentUserId="user_1"
			mode="compact"
			defaultDueDate="2026-01-01"
			onSubmit={submit}
		/>,
	);
	const text = "Call Sam tomorrow at 2";
	await user.type(view.getByRole("textbox", { name: "Add a task" }), text);
	await user.keyboard("{Enter}{Enter}");
	expect(submit).not.toHaveBeenCalled();
	const { title, dueDate, dueTime } = parser.parseTaskInput(text);
	download.resolve(parser);
	await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
	expect(submit).toHaveBeenCalledWith(
		expect.objectContaining({ title, dueDate, dueTime }),
	);
});

test("a failed parser download keeps the draft available for retry", async () => {
	const download = Promise.withResolvers<typeof parser>();
	spyOn(parserLoader, "getLoadedTaskInputParser").mockReturnValue(null);
	const load = spyOn(parserLoader, "loadTaskInputParser").mockReturnValue(
		download.promise,
	);
	const submit = mock(async () => ({ ok: true as const }));
	const user = userEvent.setup({ document });
	const view = render(
		<TaskComposer currentUserId="user_1" mode="compact" onSubmit={submit} />,
	);
	const input = view.getByRole("textbox", {
		name: "Add a task",
	}) as HTMLInputElement;
	const text = "Call Sam tomorrow";
	await user.type(input, text);
	await user.keyboard("{Enter}");
	download.reject(new Error("Chunk unavailable"));
	await view.findByRole("alert");
	expect(input.value).toBe(text);
	expect(submit).not.toHaveBeenCalled();
	load.mockResolvedValue(parser);
	await user.click(view.getByRole("button", { name: "Add task" }));
	await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
});
