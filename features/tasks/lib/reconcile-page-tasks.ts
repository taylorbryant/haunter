import { type TenantScope, tenantScopeId } from "@beignet/core/ports";
import type { BlockJson } from "@/features/content/schemas";
import type { MemberRepository } from "@/features/members/ports";
import type { NotificationRepository } from "@/features/notifications/ports";
import type { Notification } from "@/features/notifications/schemas";
import { appError } from "@/features/shared/errors";
import type {
	TaskAssignmentActor,
	TaskRepository,
} from "@/features/tasks/ports";
import type { Task } from "@/features/tasks/schemas";
import {
	DueDateSchema,
	DueTimeSchema,
	isTaskReminderOffset,
} from "@/features/tasks/scheduling";
import { extractTaskBlocks } from "./extract-task-blocks";
import { createTaskAssignmentNotification } from "./task-assignment-notifications";
import { hasTaskSchedulingChanged } from "./task-scheduling";

type TaskReconciliationPorts = {
	members: MemberRepository;
	notificationInbox: NotificationRepository;
	tasks: TaskRepository;
};

type ReconcilePageTasksOptions = {
	assignmentActor?: TaskAssignmentActor;
	assignmentActorsByBlock?: ReadonlyMap<string, TaskAssignmentActor>;
	defaultAssigneeId?: string | null;
};

async function validateTaskBlock(
	block: ReturnType<typeof extractTaskBlocks>[number] & {
		resolvedAssigneeId: string | null;
	},
	validAssignees: Set<string>,
) {
	if (block.due !== null && !DueDateSchema.safeParse(block.due).success) {
		throw appError("InvalidPageContent", {
			message: "Task due dates must be YYYY-MM-DD.",
			details: { blockId: block.blockId, due: block.due },
		});
	}
	if (
		(block.dueTime !== null &&
			!DueTimeSchema.safeParse(block.dueTime).success) ||
		(block.dueTime !== null && block.due === null)
	) {
		throw appError("InvalidPageContent", {
			message: "Task due times must be HH:mm and include a due date.",
			details: {
				blockId: block.blockId,
				due: block.due,
				dueTime: block.dueTime,
			},
		});
	}
	if (
		block.reminderOffsetMinutes !== null &&
		(!isTaskReminderOffset(block.reminderOffsetMinutes) || block.due === null)
	) {
		throw appError("InvalidPageContent", {
			message:
				"Task reminders must use a supported offset and include a due date.",
			details: {
				blockId: block.blockId,
				due: block.due,
				reminderOffsetMinutes: block.reminderOffsetMinutes,
			},
		});
	}
	if (
		block.resolvedAssigneeId !== null &&
		!validAssignees.has(block.resolvedAssigneeId)
	) {
		throw appError("InvalidPageContent", {
			message: "Task assignees must be members of this workspace.",
			details: {
				blockId: block.blockId,
				assigneeId: block.resolvedAssigneeId,
			},
		});
	}
}

/**
 * Make the tasks table mirror the task blocks in a page document. Called from
 * the page-content save path, inside its transaction. Never mutates the
 * document: task rows are keyed by the block's own id.
 */
export async function reconcilePageTasks(
	ports: TaskReconciliationPorts,
	scope: TenantScope,
	source: { id: string; userId: string },
	content: BlockJson[],
	options: ReconcilePageTasksOptions = {},
): Promise<{ changed: boolean; assignmentNotifications: Notification[] }> {
	const now = new Date().toISOString();
	const found = extractTaskBlocks(content);
	const existing = await ports.tasks.listByPage(scope, source.id);
	const existingByBlockId = new Map(
		existing
			.filter((task) => task.sourceBlockId !== null)
			.map((task) => [task.sourceBlockId as string, task]),
	);
	const resolved = found.map((block) => {
		const current = existingByBlockId.get(block.blockId);
		const resolvedAssigneeId =
			block.assignee ??
			(block.useDefaultAssignee
				? (current?.assigneeId ?? options.defaultAssigneeId ?? null)
				: null);

		return { ...block, resolvedAssigneeId };
	});
	const assigneeIds = Array.from(
		new Set(
			resolved
				.map((block) => block.resolvedAssigneeId)
				.filter((assignee): assignee is string => assignee !== null),
		),
	);
	const validAssignees = new Set(
		(
			await Promise.all(
				assigneeIds.map(async (assigneeId) => {
					const role = await ports.members.findRole(
						tenantScopeId(scope),
						assigneeId,
					);
					return role === null ? null : assigneeId;
				}),
			)
		).filter((assigneeId): assigneeId is string => assigneeId !== null),
	);
	for (const block of resolved) {
		await validateTaskBlock(block, validAssignees);
	}

	let changed = false;
	const assignmentNotifications: Notification[] = [];

	for (const block of resolved) {
		const current = existingByBlockId.get(block.blockId);

		if (!current) {
			changed = true;
			const created = await ports.tasks.create(scope, {
				userId: source.userId,
				pageId: source.id,
				sourceBlockId: block.blockId,
				title: block.title,
				completed: block.checked,
				dueDate: block.due,
				dueTime: block.dueTime,
				reminderOffsetMinutes:
					block.reminderOffsetMinutes as Task["reminderOffsetMinutes"],
				reminderConfiguredAt: block.reminderOffsetMinutes !== null ? now : null,
				assigneeId: block.resolvedAssigneeId,
				completedAt: block.checked ? now : null,
			});
			const notification = await createTaskAssignmentNotification(
				ports.notificationInbox,
				created,
				null,
				options.assignmentActorsByBlock?.get(block.blockId) ??
					options.assignmentActor,
			);
			if (notification) assignmentNotifications.push(notification);
			continue;
		}

		const schedulingChanged = hasTaskSchedulingChanged(current, {
			dueDate: block.due,
			dueTime: block.dueTime,
			reminderOffsetMinutes:
				block.reminderOffsetMinutes as Task["reminderOffsetMinutes"],
			assigneeId: block.resolvedAssigneeId,
		});
		const rowChanged =
			current.title !== block.title ||
			current.completed !== block.checked ||
			schedulingChanged;

		if (rowChanged) {
			changed = true;
			const updated = await ports.tasks.update(scope, current.id, {
				title: block.title,
				completed: block.checked,
				dueDate: block.due,
				dueTime: block.dueTime,
				reminderOffsetMinutes:
					block.reminderOffsetMinutes as Task["reminderOffsetMinutes"],
				assigneeId: block.resolvedAssigneeId,
				...(schedulingChanged ? { reminderConfiguredAt: now } : {}),
				// Stamp/clear completedAt only when the completed state flips.
				...(current.completed !== block.checked
					? { completedAt: block.checked ? now : null }
					: {}),
			});
			if (block.checked && !current.completed) {
				await ports.notificationInbox.resolveTaskNotifications(
					current.id,
					"completed",
					now,
				);
			} else if (schedulingChanged) {
				await ports.notificationInbox.dismissScheduledForTasks(
					[current.id],
					now,
					current.assigneeId !== updated.assigneeId
						? [current.assigneeId, updated.assigneeId]
						: [],
				);
			}
			const notification = await createTaskAssignmentNotification(
				ports.notificationInbox,
				updated,
				current.assigneeId,
				options.assignmentActorsByBlock?.get(block.blockId) ??
					options.assignmentActor,
			);
			if (notification) assignmentNotifications.push(notification);
		}
	}

	const foundIds = new Set(found.map((block) => block.blockId));
	const orphans = existing.filter(
		(task) => task.sourceBlockId !== null && !foundIds.has(task.sourceBlockId),
	);

	if (orphans.length > 0) {
		changed = true;
		const orphanIds = orphans.map((task) => task.id);
		await ports.notificationInbox.dismissScheduledForTasks(
			orphanIds,
			now,
			orphans.map((task) => task.assigneeId),
		);
		await ports.tasks.deleteByIds(scope, orphanIds);
	}

	return { changed, assignmentNotifications };
}
