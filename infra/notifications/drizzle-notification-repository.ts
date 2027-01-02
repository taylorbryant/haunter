import "@beignet/core/server-only";
import type { DrizzleSqliteDatabase } from "@beignet/provider-db-drizzle/sqlite";
import {
	and,
	desc,
	eq,
	exists,
	getTableColumns,
	gte,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	ne,
	notExists,
	or,
	sql,
} from "drizzle-orm";
import type {
	NotificationRepository,
	OverdueTaskCandidate,
	StoredPushSubscription,
	TaskAssignmentCandidate,
	TaskReminderCandidate,
} from "@/features/notifications/ports";
import {
	MAX_PUSH_ATTEMPTS,
	type Notification,
	NotificationSchema,
	type PushSubscriptionInput,
} from "@/features/notifications/schemas";
import {
	isTaskOverdueAt,
	shouldCreateTaskReminder,
} from "@/features/tasks/lib/reminder-time";
import {
	isTaskReminderOffset,
	TASK_REMINDER_OFFSETS,
} from "@/features/tasks/scheduling";
import * as schema from "@/infra/db/schema";
import { canEditContent } from "@/lib/org-roles";

type NotificationRow = typeof schema.notifications.$inferSelect;
const notificationColumns = getTableColumns(schema.notifications);

type NotificationLiveState = {
	taskCompleted?: boolean | null;
	taskAssigneeId?: string | null;
	taskId?: string | null;
	pageDeletedAt?: string | null;
	memberRole?: string | null;
	currentReminderVersion?: string | null;
	currentOverdueVersion?: string | null;
};

function toNotification(
	row: NotificationRow,
	live: NotificationLiveState = {},
): Notification {
	const scheduleVersionMatches =
		row.kind === "task.assigned"
			? live.taskAssigneeId === undefined || live.taskAssigneeId === row.userId
			: row.kind === "task.reminder"
				? live.currentReminderVersion === undefined ||
					live.currentReminderVersion === row.entityVersion
				: row.kind === "task.overdue"
					? live.currentOverdueVersion === undefined ||
						live.currentOverdueVersion === row.entityVersion
					: true;
	return NotificationSchema.parse({
		id: row.id,
		userId: row.userId,
		workspaceId: row.workspaceId,
		kind: row.kind,
		entityId: row.entityId,
		entityVersion: row.entityVersion,
		payload: JSON.parse(row.payload),
		readAt: row.readAt,
		createdAt: row.createdAt,
		actionState: row.actionState,
		actionAt: row.actionAt,
		snoozedUntil: row.snoozedUntil,
		taskCompleted: live.taskCompleted ?? false,
		taskAssigneeId: live.taskAssigneeId ?? null,
		taskCanComplete:
			live.memberRole === undefined
				? undefined
				: canEditContent(live.memberRole),
		taskAvailable:
			live.taskId === undefined
				? true
				: live.taskId !== null &&
					live.pageDeletedAt === null &&
					scheduleVersionMatches,
	});
}

function toSubscription(
	row: typeof schema.pushSubscriptions.$inferSelect,
): StoredPushSubscription {
	return {
		id: row.id,
		userId: row.userId,
		endpoint: row.endpoint,
		expirationTime: row.expirationTime,
		keys: { p256dh: row.p256dh, auth: row.auth },
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
	};
}

function taskReminderEntityVersion() {
	return sql<string>`${schema.tasks.dueDate} || ':' ||
		COALESCE(${schema.tasks.dueTime}, '') || ':' ||
		${schema.tasks.reminderOffsetMinutes} || ':' ||
		${schema.tasks.assigneeId} || ':' ||
		${schema.tasks.reminderConfiguredAt}`;
}

function taskOverdueEntityVersion() {
	return sql<string>`CASE
		WHEN ${schema.tasks.dueTime} IS NULL
			THEN ${schema.tasks.dueDate} || ':' || ${schema.tasks.assigneeId}
			ELSE ${schema.tasks.dueDate} || ':' || ${schema.tasks.dueTime} || ':' || ${schema.tasks.assigneeId}
		END`;
}

function pushAvailable(now: string) {
	const n = schema.notifications;
	return and(
		lt(n.pushAttempts, MAX_PUSH_ATTEMPTS),
		or(
			eq(n.pushState, "pending"),
			and(eq(n.pushState, "sending"), lte(n.pushLeaseUntil, now)),
		),
		or(isNull(n.pushNextAttemptAt), lte(n.pushNextAttemptAt, now)),
	);
}

function eligiblePush(ids: string[], attempt: number) {
	const n = schema.notifications;
	return and(
		inArray(n.id, ids),
		isNull(n.actionState),
		eq(n.pushAttempts, attempt - 1),
		pushAvailable(new Date().toISOString()),
	);
}

function currentScheduleVersionCondition() {
	return or(
		and(
			eq(schema.notifications.kind, "task.assigned"),
			eq(schema.tasks.assigneeId, schema.notifications.userId),
		),
		and(
			eq(schema.notifications.kind, "task.reminder"),
			eq(schema.notifications.entityVersion, taskReminderEntityVersion()),
		),
		and(
			eq(schema.notifications.kind, "task.overdue"),
			eq(schema.notifications.entityVersion, taskOverdueEntityVersion()),
		),
	);
}

export function createDrizzleNotificationRepository(
	db: DrizzleSqliteDatabase<typeof schema>,
	changedInboxes?: Set<string>,
): NotificationRepository {
	async function readPreferences(userId: string) {
		const [row] = await db
			.select()
			.from(schema.notificationPreferences)
			.where(eq(schema.notificationPreferences.userId, userId))
			.limit(1);
		return row
			? {
					overdueTasksEnabled: row.overdueTasksEnabled,
					taskAssignmentsEnabled: row.taskAssignmentsEnabled,
					taskRemindersEnabled: row.taskRemindersEnabled,
					timezone: row.timezone,
					timezoneConfigured: row.timezoneConfigured,
				}
			: {
					overdueTasksEnabled: true,
					taskAssignmentsEnabled: true,
					taskRemindersEnabled: true,
					timezone: "UTC",
					timezoneConfigured: false,
				};
	}

	return {
		async listByUser(userId, options) {
			const cursorCondition = options.cursor
				? or(
						lt(schema.notifications.createdAt, options.cursor.createdAt),
						and(
							eq(schema.notifications.createdAt, options.cursor.createdAt),
							lt(schema.notifications.id, options.cursor.id),
						),
					)
				: undefined;
			const rows = await db
				.select({
					notification: notificationColumns,
					taskId: schema.tasks.id,
					taskCompleted: schema.tasks.completed,
					taskAssigneeId: schema.tasks.assigneeId,
					pageDeletedAt: schema.pages.deletedAt,
					memberRole: schema.member.role,
				})
				.from(schema.notifications)
				.innerJoin(
					schema.member,
					and(
						eq(schema.member.userId, schema.notifications.userId),
						eq(schema.member.organizationId, schema.notifications.workspaceId),
					),
				)
				.leftJoin(
					schema.tasks,
					and(
						eq(schema.tasks.id, schema.notifications.entityId),
						eq(schema.tasks.workspaceId, schema.notifications.workspaceId),
					),
				)
				.leftJoin(schema.pages, eq(schema.tasks.pageId, schema.pages.id))
				.where(
					and(
						eq(schema.notifications.userId, userId),
						isNotNull(schema.tasks.id),
						eq(schema.tasks.completed, false),
						eq(schema.tasks.assigneeId, schema.notifications.userId),
						or(isNull(schema.tasks.pageId), isNull(schema.pages.deletedAt)),
						isNull(schema.notifications.actionState),
						currentScheduleVersionCondition(),
						cursorCondition,
					),
				)
				.orderBy(
					desc(schema.notifications.createdAt),
					desc(schema.notifications.id),
				)
				.limit(options.limit + 1);

			const page = rows.slice(0, options.limit);
			const last = page.at(-1)?.notification;
			return {
				items: page.map((row) =>
					toNotification(row.notification, {
						taskId: row.taskId,
						taskCompleted: row.taskCompleted,
						taskAssigneeId: row.taskAssigneeId,
						pageDeletedAt: row.pageDeletedAt,
						memberRole: row.memberRole,
					}),
				),
				nextCursor:
					rows.length > options.limit && last
						? { createdAt: last.createdAt, id: last.id }
						: null,
			};
		},

		async countUnread(userId) {
			const [row] = await db
				.select({ count: sql<number>`count(*)` })
				.from(schema.notifications)
				.innerJoin(
					schema.member,
					and(
						eq(schema.member.userId, schema.notifications.userId),
						eq(schema.member.organizationId, schema.notifications.workspaceId),
					),
				)
				.innerJoin(
					schema.tasks,
					and(
						eq(schema.tasks.id, schema.notifications.entityId),
						eq(schema.tasks.workspaceId, schema.notifications.workspaceId),
					),
				)
				.leftJoin(schema.pages, eq(schema.tasks.pageId, schema.pages.id))
				.where(
					and(
						eq(schema.notifications.userId, userId),
						isNull(schema.notifications.readAt),
						isNull(schema.notifications.actionState),
						eq(schema.tasks.completed, false),
						eq(schema.tasks.assigneeId, schema.notifications.userId),
						or(isNull(schema.tasks.pageId), isNull(schema.pages.deletedAt)),
						currentScheduleVersionCondition(),
					),
				);
			return Number(row?.count ?? 0);
		},

		async findByUser(userId, id) {
			const [row] = await db
				.select({
					notification: notificationColumns,
					taskId: schema.tasks.id,
					taskCompleted: schema.tasks.completed,
					taskAssigneeId: schema.tasks.assigneeId,
					pageDeletedAt: schema.pages.deletedAt,
					memberRole: schema.member.role,
					currentReminderVersion: taskReminderEntityVersion(),
					currentOverdueVersion: taskOverdueEntityVersion(),
				})
				.from(schema.notifications)
				.leftJoin(
					schema.member,
					and(
						eq(schema.member.userId, schema.notifications.userId),
						eq(schema.member.organizationId, schema.notifications.workspaceId),
					),
				)
				.leftJoin(
					schema.tasks,
					and(
						eq(schema.tasks.id, schema.notifications.entityId),
						eq(schema.tasks.workspaceId, schema.notifications.workspaceId),
					),
				)
				.leftJoin(schema.pages, eq(schema.tasks.pageId, schema.pages.id))
				.where(
					and(
						eq(schema.notifications.id, id),
						eq(schema.notifications.userId, userId),
					),
				)
				.limit(1);
			return row
				? toNotification(row.notification, {
						taskId: row.taskId,
						taskCompleted: row.taskCompleted,
						taskAssigneeId: row.taskAssigneeId,
						pageDeletedAt: row.pageDeletedAt,
						memberRole: row.memberRole,
						currentReminderVersion: row.currentReminderVersion,
						currentOverdueVersion: row.currentOverdueVersion,
					})
				: null;
		},

		async markRead(userId, id) {
			const rows = await db
				.update(schema.notifications)
				.set({ readAt: new Date().toISOString() })
				.where(
					and(
						eq(schema.notifications.id, id),
						eq(schema.notifications.userId, userId),
						inArray(
							schema.notifications.workspaceId,
							db
								.select({ organizationId: schema.member.organizationId })
								.from(schema.member)
								.where(eq(schema.member.userId, userId)),
						),
					),
				)
				.returning({ id: schema.notifications.id });
			return rows.length > 0;
		},

		async markAllRead(userId) {
			await db
				.update(schema.notifications)
				.set({ readAt: new Date().toISOString() })
				.where(
					and(
						eq(schema.notifications.userId, userId),
						isNull(schema.notifications.readAt),
						inArray(
							schema.notifications.workspaceId,
							db
								.select({ organizationId: schema.member.organizationId })
								.from(schema.member)
								.where(eq(schema.member.userId, userId)),
						),
					),
				);
		},

		async snooze(userId, id, snoozedUntil, actionAt) {
			const rows = await db
				.update(schema.notifications)
				.set({
					actionState: "snoozed",
					actionAt,
					snoozedUntil,
					readAt: actionAt,
					pushState: "skipped",
					pushLeaseUntil: null,
					pushClaimToken: null,
					pushNextAttemptAt: null,
				})
				.where(
					and(
						eq(schema.notifications.id, id),
						eq(schema.notifications.userId, userId),
						inArray(schema.notifications.kind, [
							"task.reminder",
							"task.overdue",
						]),
						isNull(schema.notifications.actionState),
						exists(
							db
								.select({ id: schema.tasks.id })
								.from(schema.tasks)
								.leftJoin(
									schema.pages,
									eq(schema.tasks.pageId, schema.pages.id),
								)
								.where(
									and(
										eq(schema.tasks.id, schema.notifications.entityId),
										eq(
											schema.tasks.workspaceId,
											schema.notifications.workspaceId,
										),
										eq(schema.tasks.assigneeId, userId),
										eq(schema.tasks.completed, false),
										or(
											isNull(schema.tasks.pageId),
											isNull(schema.pages.deletedAt),
										),
										or(
											and(
												eq(schema.notifications.kind, "task.reminder"),
												eq(
													schema.notifications.entityVersion,
													taskReminderEntityVersion(),
												),
											),
											and(
												eq(schema.notifications.kind, "task.overdue"),
												eq(
													schema.notifications.entityVersion,
													taskOverdueEntityVersion(),
												),
											),
										),
									),
								),
						),
						exists(
							db
								.select({ id: schema.member.id })
								.from(schema.member)
								.where(
									and(
										eq(schema.member.userId, userId),
										eq(
											schema.member.organizationId,
											schema.notifications.workspaceId,
										),
									),
								),
						),
					),
				)
				.returning({ id: schema.notifications.id });
			return rows.length === 1;
		},

		async resolveTaskNotifications(taskId, state, actionAt) {
			const rows = await db
				.update(schema.notifications)
				.set({
					actionState: state,
					actionAt,
					snoozedUntil: null,
					readAt: actionAt,
					pushState: "skipped",
					pushLeaseUntil: null,
					pushClaimToken: null,
					pushNextAttemptAt: null,
				})
				.where(eq(schema.notifications.entityId, taskId))
				.returning({ userId: schema.notifications.userId });
			for (const row of rows) changedInboxes?.add(row.userId);
		},

		async dismissScheduledForTasks(taskIds, actionAt, affectedAssignees) {
			if (taskIds.length === 0) return;
			const rows = await db
				.update(schema.notifications)
				.set({
					actionState: "dismissed",
					actionAt,
					snoozedUntil: null,
					readAt: actionAt,
					pushState: "skipped",
					pushLeaseUntil: null,
					pushClaimToken: null,
					pushNextAttemptAt: null,
				})
				.where(
					and(
						inArray(schema.notifications.entityId, taskIds),
						inArray(schema.notifications.kind, [
							"task.reminder",
							"task.overdue",
						]),
						or(
							isNull(schema.notifications.actionState),
							eq(schema.notifications.actionState, "snoozed"),
						),
					),
				)
				.returning({ userId: schema.notifications.userId });
			for (const row of rows) changedInboxes?.add(row.userId);
			// Assignment rows stay intact. Changing the assignee can hide or
			// reveal them independently of the reminders dismissed above.
			for (const userId of affectedAssignees) {
				if (userId) changedInboxes?.add(userId);
			}
		},

		async rearmDueSnoozes(now, limit) {
			const rows = await db
				.select({
					notification: notificationColumns,
					taskId: schema.tasks.id,
					title: schema.tasks.title,
					completed: schema.tasks.completed,
					dueDate: schema.tasks.dueDate,
					dueTime: schema.tasks.dueTime,
					reminderOffsetMinutes: schema.tasks.reminderOffsetMinutes,
					reminderConfiguredAt: schema.tasks.reminderConfiguredAt,
					assigneeId: schema.tasks.assigneeId,
					pageId: schema.tasks.pageId,
					sourceBlockId: schema.tasks.sourceBlockId,
					pageDeletedAt: schema.pages.deletedAt,
					overdueEnabled: schema.notificationPreferences.overdueTasksEnabled,
					remindersEnabled: schema.notificationPreferences.taskRemindersEnabled,
					timezone: sql<string>`COALESCE(${schema.notificationPreferences.timezone}, 'UTC')`,
				})
				.from(schema.notifications)
				.innerJoin(
					schema.member,
					and(
						eq(schema.member.userId, schema.notifications.userId),
						eq(schema.member.organizationId, schema.notifications.workspaceId),
					),
				)
				.leftJoin(
					schema.tasks,
					and(
						eq(schema.tasks.id, schema.notifications.entityId),
						eq(schema.tasks.workspaceId, schema.notifications.workspaceId),
					),
				)
				.leftJoin(schema.pages, eq(schema.tasks.pageId, schema.pages.id))
				.leftJoin(
					schema.notificationPreferences,
					eq(
						schema.notifications.userId,
						schema.notificationPreferences.userId,
					),
				)
				.where(
					and(
						eq(schema.notifications.actionState, "snoozed"),
						lte(schema.notifications.snoozedUntil, now),
					),
				)
				.orderBy(schema.notifications.snoozedUntil)
				.limit(limit);

			const rearmed: string[] = [];
			const rearmAt = new Date(now);
			for (const row of rows) {
				const item = row.notification;
				const baseValid =
					row.taskId !== null &&
					!row.completed &&
					row.assigneeId === item.userId &&
					(row.pageId === null || row.pageDeletedAt === null);
				const currentReminderVersion =
					row.dueDate !== null &&
					row.reminderOffsetMinutes !== null &&
					row.reminderConfiguredAt !== null &&
					row.assigneeId !== null
						? `${row.dueDate}:${row.dueTime ?? ""}:${row.reminderOffsetMinutes}:${row.assigneeId}:${row.reminderConfiguredAt}`
						: null;
				const currentOverdueVersion =
					row.dueDate !== null && row.assigneeId !== null
						? row.dueTime
							? `${row.dueDate}:${row.dueTime}:${row.assigneeId}`
							: `${row.dueDate}:${row.assigneeId}`
						: null;
				const reminderWindowOpen =
					row.taskId !== null &&
					row.title !== null &&
					row.dueDate !== null &&
					isTaskReminderOffset(row.reminderOffsetMinutes) &&
					row.reminderConfiguredAt !== null &&
					currentReminderVersion !== null &&
					shouldCreateTaskReminder(
						{
							taskId: row.taskId,
							userId: item.userId,
							workspaceId: item.workspaceId,
							title: row.title,
							dueDate: row.dueDate,
							dueTime: row.dueTime,
							reminderOffsetMinutes: row.reminderOffsetMinutes,
							pageId: row.pageId,
							sourceBlockId: row.sourceBlockId,
							timezone: row.timezone,
							entityVersion: currentReminderVersion,
							reminderConfiguredAt: row.reminderConfiguredAt,
						},
						rearmAt,
					);
				const stillOverdue =
					row.dueDate !== null &&
					isTaskOverdueAt(
						{
							dueDate: row.dueDate,
							dueTime: row.dueTime,
							timezone: row.timezone,
						},
						rearmAt,
					);
				const valid =
					baseValid &&
					((item.kind === "task.reminder" &&
						row.remindersEnabled !== false &&
						currentReminderVersion === item.entityVersion &&
						reminderWindowOpen) ||
						(item.kind === "task.overdue" &&
							row.overdueEnabled !== false &&
							currentOverdueVersion === item.entityVersion &&
							stillOverdue));

				if (!valid || row.taskId === null || row.title === null) {
					await db
						.update(schema.notifications)
						.set({
							actionState: "dismissed",
							actionAt: now,
							snoozedUntil: null,
							pushState: "skipped",
						})
						.where(
							and(
								eq(schema.notifications.id, item.id),
								eq(schema.notifications.actionState, "snoozed"),
								lte(schema.notifications.snoozedUntil, now),
							),
						);
					continue;
				}

				const payload =
					item.kind === "task.reminder"
						? {
								taskId: row.taskId,
								title: row.title,
								dueDate: row.dueDate,
								dueTime: row.dueTime,
								reminderOffsetMinutes: row.reminderOffsetMinutes,
								rearmed: true,
								pageId: row.pageId,
								sourceBlockId: row.sourceBlockId,
							}
						: {
								taskId: row.taskId,
								title: row.title,
								dueDate: row.dueDate,
								dueTime: row.dueTime,
								pageId: row.pageId,
								sourceBlockId: row.sourceBlockId,
							};
				const claimed = await db
					.update(schema.notifications)
					.set({
						payload: JSON.stringify(payload),
						actionState: null,
						actionAt: null,
						snoozedUntil: null,
						readAt: null,
						createdAt: now,
						pushState: "pending",
						pushAttempts: 0,
						pushNextAttemptAt: null,
						pushLeaseUntil: null,
						pushClaimToken: null,
						pushDeliveredAt: null,
					})
					.where(
						and(
							eq(schema.notifications.id, item.id),
							eq(schema.notifications.actionState, "snoozed"),
							lte(schema.notifications.snoozedUntil, now),
						),
					)
					.returning({ id: schema.notifications.id });
				if (claimed.length) rearmed.push(item.userId);
			}
			return rearmed;
		},

		async getPreferences(userId) {
			return readPreferences(userId);
		},

		async updatePreferences(userId, input) {
			const now = new Date().toISOString();
			// Omitted fields use defaults on insert and leave concurrent edits intact on update.
			const patch = {
				overdueTasksEnabled: input.overdueTasksEnabled,
				taskAssignmentsEnabled: input.taskAssignmentsEnabled,
				taskRemindersEnabled: input.taskRemindersEnabled,
				timezone: input.timezone,
				timezoneConfigured: input.timezone === undefined ? undefined : true,
				updatedAt: now,
			};
			const [row] = await db
				.insert(schema.notificationPreferences)
				.values({ userId, ...patch, createdAt: now })
				.onConflictDoUpdate({
					target: schema.notificationPreferences.userId,
					set: patch,
				})
				.returning();
			if (!row) throw new Error("Failed to update notification preferences");
			return {
				overdueTasksEnabled: row.overdueTasksEnabled,
				taskAssignmentsEnabled: row.taskAssignmentsEnabled,
				taskRemindersEnabled: row.taskRemindersEnabled,
				timezone: row.timezone,
				timezoneConfigured: row.timezoneConfigured,
			};
		},

		async initializeTimezone(userId, timezone) {
			const now = new Date().toISOString();
			await db
				.insert(schema.notificationPreferences)
				.values({
					userId,
					overdueTasksEnabled: true,
					taskAssignmentsEnabled: true,
					taskRemindersEnabled: true,
					timezone,
					timezoneConfigured: true,
					createdAt: now,
					updatedAt: now,
				})
				.onConflictDoNothing();
			await db
				.update(schema.notificationPreferences)
				.set({ timezone, timezoneConfigured: true, updatedAt: now })
				.where(
					and(
						eq(schema.notificationPreferences.userId, userId),
						eq(schema.notificationPreferences.timezoneConfigured, false),
					),
				);
			return readPreferences(userId);
		},

		async findOverdueCandidates(cutoffDate, limit) {
			const entityVersion = sql<string>`CASE
				WHEN ${schema.tasks.dueTime} IS NULL
				THEN ${schema.tasks.dueDate} || ':' || ${schema.tasks.assigneeId}
				ELSE ${schema.tasks.dueDate} || ':' || ${schema.tasks.dueTime} || ':' || ${schema.tasks.assigneeId}
			END`;
			const rows = await db
				.select({
					taskId: schema.tasks.id,
					title: schema.tasks.title,
					dueDate: schema.tasks.dueDate,
					dueTime: schema.tasks.dueTime,
					pageId: schema.tasks.pageId,
					sourceBlockId: schema.tasks.sourceBlockId,
					userId: schema.tasks.assigneeId,
					workspaceId: schema.tasks.workspaceId,
					timezone: sql<string>`COALESCE(${schema.notificationPreferences.timezone}, 'UTC')`,
				})
				.from(schema.tasks)
				.innerJoin(
					schema.member,
					and(
						eq(schema.member.userId, schema.tasks.assigneeId),
						eq(schema.member.organizationId, schema.tasks.workspaceId),
					),
				)
				.leftJoin(schema.pages, eq(schema.tasks.pageId, schema.pages.id))
				.leftJoin(
					schema.notificationPreferences,
					eq(schema.tasks.assigneeId, schema.notificationPreferences.userId),
				)
				.leftJoin(
					schema.notifications,
					and(
						eq(schema.notifications.kind, "task.overdue"),
						eq(schema.notifications.entityId, schema.tasks.id),
						eq(schema.notifications.userId, schema.tasks.assigneeId),
						eq(schema.notifications.entityVersion, entityVersion),
					),
				)
				.where(
					and(
						eq(schema.tasks.completed, false),
						isNotNull(schema.tasks.dueDate),
						isNotNull(schema.tasks.assigneeId),
						lt(schema.tasks.dueDate, cutoffDate),
						or(isNull(schema.tasks.pageId), isNull(schema.pages.deletedAt)),
						or(
							isNull(schema.notificationPreferences.userId),
							ne(schema.notificationPreferences.overdueTasksEnabled, false),
						),
						notExists(
							db
								.select({ id: schema.notifications.id })
								.from(schema.notifications)
								.where(
									and(
										eq(schema.notifications.kind, "task.reminder"),
										eq(schema.notifications.entityId, schema.tasks.id),
										eq(schema.notifications.userId, schema.tasks.assigneeId),
										eq(
											schema.notifications.entityVersion,
											taskReminderEntityVersion(),
										),
										or(
											isNull(schema.notifications.actionState),
											ne(schema.notifications.actionState, "dismissed"),
										),
									),
								),
						),
						isNull(schema.notifications.id),
					),
				)
				.orderBy(
					schema.tasks.dueDate,
					schema.tasks.dueTime,
					schema.tasks.createdAt,
				)
				.limit(limit);

			return rows.filter(
				(row): row is OverdueTaskCandidate =>
					row.dueDate !== null && row.userId !== null,
			);
		},

		async findReminderCandidates(options) {
			const { fromDate, cutoffDate, limit, cursor } = options;
			const entityVersion = taskReminderEntityVersion();
			const rows = await db
				.select({
					taskId: schema.tasks.id,
					title: schema.tasks.title,
					dueDate: schema.tasks.dueDate,
					dueTime: schema.tasks.dueTime,
					reminderOffsetMinutes: schema.tasks.reminderOffsetMinutes,
					pageId: schema.tasks.pageId,
					sourceBlockId: schema.tasks.sourceBlockId,
					userId: schema.tasks.assigneeId,
					workspaceId: schema.tasks.workspaceId,
					timezone: sql<string>`COALESCE(${schema.notificationPreferences.timezone}, 'UTC')`,
					entityVersion,
					reminderConfiguredAt: schema.tasks.reminderConfiguredAt,
					createdAt: schema.tasks.createdAt,
				})
				.from(schema.tasks)
				.innerJoin(
					schema.member,
					and(
						eq(schema.member.userId, schema.tasks.assigneeId),
						eq(schema.member.organizationId, schema.tasks.workspaceId),
					),
				)
				.leftJoin(schema.pages, eq(schema.tasks.pageId, schema.pages.id))
				.leftJoin(
					schema.notificationPreferences,
					eq(schema.tasks.assigneeId, schema.notificationPreferences.userId),
				)
				.leftJoin(
					schema.notifications,
					and(
						eq(schema.notifications.kind, "task.reminder"),
						eq(schema.notifications.entityId, schema.tasks.id),
						eq(schema.notifications.userId, schema.tasks.assigneeId),
						eq(schema.notifications.entityVersion, entityVersion),
					),
				)
				.where(
					and(
						eq(schema.tasks.completed, false),
						isNotNull(schema.tasks.dueDate),
						isNotNull(schema.tasks.assigneeId),
						isNotNull(schema.tasks.reminderOffsetMinutes),
						isNotNull(schema.tasks.reminderConfiguredAt),
						inArray(schema.tasks.reminderOffsetMinutes, [
							...TASK_REMINDER_OFFSETS,
						]),
						gte(schema.tasks.dueDate, fromDate),
						lte(schema.tasks.dueDate, cutoffDate),
						or(isNull(schema.tasks.pageId), isNull(schema.pages.deletedAt)),
						or(
							isNull(schema.notificationPreferences.userId),
							ne(schema.notificationPreferences.taskRemindersEnabled, false),
						),
						isNull(schema.notifications.id),
						cursor
							? sql`(
								${schema.tasks.dueDate},
								COALESCE(${schema.tasks.dueTime}, ''),
								${schema.tasks.createdAt},
								${schema.tasks.id}
							) > (
								${cursor.dueDate},
								${cursor.dueTime},
								${cursor.createdAt},
								${cursor.taskId}
							)`
							: undefined,
					),
				)
				.orderBy(
					schema.tasks.dueDate,
					sql`COALESCE(${schema.tasks.dueTime}, '')`,
					schema.tasks.createdAt,
					schema.tasks.id,
				)
				.limit(limit + 1);

			const page = rows.slice(0, limit);
			const items = page.filter(
				(
					row,
				): row is TaskReminderCandidate & {
					createdAt: string;
				} =>
					row.dueDate !== null &&
					row.userId !== null &&
					isTaskReminderOffset(row.reminderOffsetMinutes) &&
					row.reminderConfiguredAt !== null,
			);
			const last = page.at(-1);
			return {
				items,
				nextCursor:
					rows.length > limit && last?.dueDate
						? {
								dueDate: last.dueDate,
								dueTime: last.dueTime ?? "",
								createdAt: last.createdAt,
								taskId: last.taskId,
							}
						: null,
			};
		},

		async createOverdue(candidate, createdAt) {
			const [row] = await db
				.insert(schema.notifications)
				.values({
					id: crypto.randomUUID(),
					userId: candidate.userId,
					workspaceId: candidate.workspaceId,
					kind: "task.overdue",
					entityId: candidate.taskId,
					entityVersion: candidate.dueTime
						? `${candidate.dueDate}:${candidate.dueTime}:${candidate.userId}`
						: `${candidate.dueDate}:${candidate.userId}`,
					payload: JSON.stringify({
						taskId: candidate.taskId,
						title: candidate.title,
						dueDate: candidate.dueDate,
						dueTime: candidate.dueTime,
						pageId: candidate.pageId,
						sourceBlockId: candidate.sourceBlockId,
					}),
					createdAt,
				})
				.onConflictDoNothing()
				.returning();
			return row ? toNotification(row) : null;
		},

		async createTaskReminder(candidate, createdAt) {
			const id = crypto.randomUUID();
			const result = await db.run(sql`
				INSERT OR IGNORE INTO ${schema.notifications} (
					id,
					user_id,
					workspace_id,
					kind,
					entity_id,
					entity_version,
					payload,
					created_at
				)
				SELECT
					${id},
					${schema.tasks.assigneeId},
					${schema.tasks.workspaceId},
					'task.reminder',
					${schema.tasks.id},
					${taskReminderEntityVersion()},
					json_object(
						'taskId', ${schema.tasks.id},
						'title', ${schema.tasks.title},
						'dueDate', ${schema.tasks.dueDate},
						'dueTime', ${schema.tasks.dueTime},
						'reminderOffsetMinutes', ${schema.tasks.reminderOffsetMinutes},
						'pageId', ${schema.tasks.pageId},
						'sourceBlockId', ${schema.tasks.sourceBlockId}
					),
					${createdAt}
				FROM ${schema.tasks}
				INNER JOIN ${schema.member}
					ON ${schema.member.userId} = ${schema.tasks.assigneeId}
					AND ${schema.member.organizationId} = ${schema.tasks.workspaceId}
				LEFT JOIN ${schema.pages}
					ON ${schema.pages.id} = ${schema.tasks.pageId}
				LEFT JOIN ${schema.notificationPreferences}
					ON ${schema.notificationPreferences.userId} = ${schema.tasks.assigneeId}
				WHERE ${schema.tasks.id} = ${candidate.taskId}
					AND ${schema.tasks.workspaceId} = ${candidate.workspaceId}
					AND ${schema.tasks.assigneeId} = ${candidate.userId}
					AND ${schema.tasks.completed} = false
					AND ${schema.tasks.dueDate} IS NOT NULL
					AND ${inArray(schema.tasks.reminderOffsetMinutes, [...TASK_REMINDER_OFFSETS])}
					AND ${schema.tasks.reminderConfiguredAt} IS NOT NULL
					AND ${taskReminderEntityVersion()} = ${candidate.entityVersion}
					AND (
						${schema.tasks.pageId} IS NULL
						OR ${schema.pages.deletedAt} IS NULL
					)
					AND (
						${schema.notificationPreferences.userId} IS NULL
						OR ${schema.notificationPreferences.taskRemindersEnabled} != false
					)
					AND COALESCE(
						${schema.notificationPreferences.timezone},
						'UTC'
					) = ${candidate.timezone}
			`);
			if (result.rowsAffected === 0) return null;
			const [row] = await db
				.select()
				.from(schema.notifications)
				.where(eq(schema.notifications.id, id))
				.limit(1);
			return row ? toNotification(row) : null;
		},

		async createTaskAssigned(
			candidate: TaskAssignmentCandidate,
			createdAt: string,
		) {
			const [row] = await db
				.insert(schema.notifications)
				.values({
					id: crypto.randomUUID(),
					userId: candidate.userId,
					workspaceId: candidate.workspaceId,
					kind: "task.assigned",
					entityId: candidate.taskId,
					entityVersion: candidate.entityVersion,
					payload: JSON.stringify({
						taskId: candidate.taskId,
						title: candidate.title,
						assignedByUserId: candidate.assignedByUserId,
						assignedByName: candidate.assignedByName,
						pageId: candidate.pageId,
						sourceBlockId: candidate.sourceBlockId,
					}),
					createdAt,
				})
				.onConflictDoNothing()
				.returning();
			if (row) changedInboxes?.add(row.userId);
			return row ? toNotification(row) : null;
		},

		async failExhaustedPushClaims(now, limit) {
			const n = schema.notifications;
			const exhausted = db
				.select({ id: n.id })
				.from(n)
				.where(
					and(
						eq(n.pushState, "sending"),
						gte(n.pushAttempts, MAX_PUSH_ATTEMPTS),
						lte(n.pushLeaseUntil, now),
					),
				)
				.orderBy(n.pushLeaseUntil, n.id)
				.limit(limit);
			const result = await db
				.update(n)
				.set({
					pushState: "failed",
					pushLeaseUntil: null,
					pushClaimToken: null,
					pushNextAttemptAt: null,
				})
				.where(inArray(n.id, exhausted));
			return result.rowsAffected;
		},

		async listPendingPush(now, limit) {
			const rows = await db
				.select(notificationColumns)
				.from(schema.notifications)
				.innerJoin(
					schema.member,
					and(
						eq(schema.member.userId, schema.notifications.userId),
						eq(schema.member.organizationId, schema.notifications.workspaceId),
					),
				)
				.innerJoin(
					schema.tasks,
					and(
						eq(schema.tasks.id, schema.notifications.entityId),
						eq(schema.tasks.workspaceId, schema.notifications.workspaceId),
						eq(schema.tasks.assigneeId, schema.notifications.userId),
					),
				)
				.leftJoin(schema.pages, eq(schema.tasks.pageId, schema.pages.id))
				.where(
					and(
						isNull(schema.notifications.actionState),
						eq(schema.tasks.completed, false),
						or(isNull(schema.tasks.pageId), isNull(schema.pages.deletedAt)),
						currentScheduleVersionCondition(),
						pushAvailable(now),
					),
				)
				.orderBy(schema.notifications.createdAt)
				.limit(limit);
			return rows.map((row) => ({
				...toNotification(row),
				pushAttempts: row.pushAttempts,
			}));
		},

		async listValidReminderPush(ids) {
			if (ids.length === 0) return [];
			const rows = await db
				.select({ id: schema.notifications.id })
				.from(schema.notifications)
				.innerJoin(
					schema.tasks,
					and(
						eq(schema.tasks.id, schema.notifications.entityId),
						eq(schema.tasks.assigneeId, schema.notifications.userId),
						eq(schema.tasks.workspaceId, schema.notifications.workspaceId),
						eq(schema.notifications.entityVersion, taskReminderEntityVersion()),
					),
				)
				.innerJoin(
					schema.member,
					and(
						eq(schema.member.userId, schema.notifications.userId),
						eq(schema.member.organizationId, schema.notifications.workspaceId),
					),
				)
				.leftJoin(schema.pages, eq(schema.tasks.pageId, schema.pages.id))
				.leftJoin(
					schema.notificationPreferences,
					eq(
						schema.notifications.userId,
						schema.notificationPreferences.userId,
					),
				)
				.where(
					and(
						inArray(schema.notifications.id, ids),
						eq(schema.notifications.kind, "task.reminder"),
						eq(schema.tasks.completed, false),
						isNotNull(schema.tasks.dueDate),
						isNotNull(schema.tasks.reminderOffsetMinutes),
						isNotNull(schema.tasks.reminderConfiguredAt),
						or(isNull(schema.tasks.pageId), isNull(schema.pages.deletedAt)),
						or(
							isNull(schema.notificationPreferences.userId),
							ne(schema.notificationPreferences.taskRemindersEnabled, false),
						),
					),
				);
			return rows.map((row) => row.id);
		},

		async claimPush(ids, leaseUntil, attempt) {
			if (ids.length === 0) return null;
			const n = schema.notifications;
			const eligible = eligiblePush(ids, attempt);
			const count = db
				.select({ count: sql<number>`count(*)` })
				.from(n)
				.where(eligible);
			const token = crypto.randomUUID();
			// Claim the whole delivery group in one statement. A competing claim for
			// one row must leave the other rows available for the next scan.
			const rows = await db
				.update(n)
				.set({
					pushState: "sending",
					pushLeaseUntil: leaseUntil,
					pushClaimToken: token,
					pushAttempts: attempt,
				})
				.where(and(inArray(n.id, ids), sql`(${count}) = ${ids.length}`))
				.returning({ id: n.id });
			return rows.length ? { ids, token } : null;
		},

		async markPushSkipped(ids, attempt) {
			if (ids.length === 0) return;
			await db
				.update(schema.notifications)
				.set({
					pushState: "skipped",
					pushLeaseUntil: null,
					pushClaimToken: null,
					pushNextAttemptAt: null,
				})
				.where(eligiblePush(ids, attempt));
		},

		async finishPush(claim, outcome) {
			const n = schema.notifications;
			const nextAttemptAt =
				outcome.state === "failed" ? outcome.nextAttemptAt : null;
			await db
				.update(n)
				.set({
					pushState: nextAttemptAt ? "pending" : outcome.state,
					pushDeliveredAt:
						outcome.state === "delivered" ? outcome.deliveredAt : null,
					pushNextAttemptAt: nextAttemptAt,
					pushLeaseUntil: null,
					pushClaimToken: null,
				})
				.where(
					and(
						inArray(n.id, claim.ids),
						eq(n.pushState, "sending"),
						eq(n.pushClaimToken, claim.token),
					),
				);
		},

		async listPushSubscriptions(userId) {
			const rows = await db
				.select()
				.from(schema.pushSubscriptions)
				.where(eq(schema.pushSubscriptions.userId, userId));
			return rows.map(toSubscription);
		},

		async findPushSubscription(userId, endpoint) {
			const [row] = await db
				.select()
				.from(schema.pushSubscriptions)
				.where(
					and(
						eq(schema.pushSubscriptions.userId, userId),
						eq(schema.pushSubscriptions.endpoint, endpoint),
					),
				)
				.limit(1);
			return row ? toSubscription(row) : null;
		},

		async upsertPushSubscription(userId, input: PushSubscriptionInput) {
			const now = new Date().toISOString();
			await db
				.insert(schema.pushSubscriptions)
				.values({
					id: crypto.randomUUID(),
					userId,
					endpoint: input.endpoint,
					expirationTime: input.expirationTime ?? null,
					p256dh: input.keys.p256dh,
					auth: input.keys.auth,
					createdAt: now,
					updatedAt: now,
				})
				.onConflictDoUpdate({
					target: schema.pushSubscriptions.endpoint,
					set: {
						userId,
						expirationTime: input.expirationTime ?? null,
						p256dh: input.keys.p256dh,
						auth: input.keys.auth,
						updatedAt: now,
					},
				});
		},

		async deletePushSubscription(userId, endpoint) {
			await db
				.delete(schema.pushSubscriptions)
				.where(
					and(
						eq(schema.pushSubscriptions.userId, userId),
						eq(schema.pushSubscriptions.endpoint, endpoint),
					),
				);
		},
	};
}
