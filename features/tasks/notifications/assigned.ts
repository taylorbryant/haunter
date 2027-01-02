import type { NotificationPort } from "@beignet/core/notifications";
import {
	type BestEffortWorkPort,
	type LoggerPort,
	sanitizeError,
} from "@beignet/core/ports";
import { z } from "zod";
import {
	MAX_PUSH_ATTEMPTS,
	type Notification,
	TaskAssignedNotificationPayloadSchema,
} from "@/features/notifications/schemas";
import { defineNotification } from "@/lib/notifications";
import type { TaskAssignmentDeliveryPort } from "../ports";

export const TaskAssignedDeliveryPayloadSchema = z.object({
	userId: z.string(),
	workspaceId: z.string(),
	notificationIds: z.array(z.string().uuid()).min(1),
	attempt: z.number().int().min(1).max(MAX_PUSH_ATTEMPTS),
	items: z.array(TaskAssignedNotificationPayloadSchema).min(1),
});

export const TaskAssignedNotification = defineNotification("tasks.assigned", {
	payload: TaskAssignedDeliveryPayloadSchema,
	description: "Notifies a member when another member assigns them a task.",
	channels: {
		push: async ({ payload, ctx, channel }) => {
			const ids = payload.notificationIds;
			if (!ctx.ports.webPush.isConfigured()) {
				await ctx.ports.notificationInbox.markPushSkipped(ids, payload.attempt);
				return {
					channel,
					status: "skipped",
					reason: "Web Push is not configured.",
				};
			}

			const subscriptions =
				await ctx.ports.notificationInbox.listPushSubscriptions(payload.userId);
			if (subscriptions.length === 0) {
				await ctx.ports.notificationInbox.markPushSkipped(ids, payload.attempt);
				return {
					channel,
					status: "skipped",
					reason: "The user has no push subscriptions.",
				};
			}

			const leaseUntil = new Date(Date.now() + 10 * 60 * 1000).toISOString();
			const claim = await ctx.ports.notificationInbox.claimPush(
				ids,
				leaseUntil,
				payload.attempt,
			);
			if (!claim) {
				return {
					channel,
					status: "skipped",
					reason: "Another delivery invocation claimed this notification.",
				};
			}

			const count = payload.items.length;
			const only = payload.items[0];
			const assigner = only?.assignedByName ?? "A teammate";
			const title =
				count === 1
					? `${assigner} assigned you a task`
					: `${assigner} assigned you ${count} tasks`;
			const body =
				count === 1 && only ? only.title : "Open Haunter to review them.";
			const url =
				count === 1 && only?.pageId
					? `/w/${payload.workspaceId}/p/${only.pageId}${
							only.sourceBlockId
								? `?block=${encodeURIComponent(only.sourceBlockId)}`
								: ""
						}`
					: `/w/${payload.workspaceId}/tasks?scope=mine`;
			const unreadCount = await ctx.ports.notificationInbox.countUnread(
				payload.userId,
			);

			const results = await Promise.all(
				subscriptions.map(async (subscription) => ({
					subscription,
					result: await ctx.ports.webPush.send(subscription, {
						title,
						body,
						url,
						tag: `tasks-assigned:${payload.userId}:${payload.workspaceId}`,
						unreadCount,
					}),
				})),
			);

			await Promise.all(
				results
					.filter(({ result }) => result.status === "gone")
					.map(({ subscription }) =>
						ctx.ports.notificationInbox.deletePushSubscription(
							payload.userId,
							subscription.endpoint,
						),
					),
			);

			const sent = results.filter(
				({ result }) => result.status === "sent",
			).length;
			if (sent > 0) {
				await ctx.ports.notificationInbox.finishPush(claim, {
					state: "delivered",
					deliveredAt: new Date().toISOString(),
				});
				return { channel, status: "sent", provider: "web-push" };
			}

			const retryAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
			const transientFailure = results.some(
				({ result }) => result.status === "failed",
			);
			if (transientFailure) {
				await ctx.ports.notificationInbox.finishPush(claim, {
					state: "failed",
					nextAttemptAt: payload.attempt >= MAX_PUSH_ATTEMPTS ? null : retryAt,
				});
				return {
					channel,
					status: "failed",
					reason: "Every active push delivery failed.",
				};
			}

			await ctx.ports.notificationInbox.finishPush(claim, { state: "skipped" });
			return {
				channel,
				status: "skipped",
				reason: "Every push subscription had expired.",
			};
		},
	},
});

type DeliverableAssignmentNotification = Notification & {
	pushAttempts?: number;
};

function groupAssignments(items: DeliverableAssignmentNotification[]) {
	const groups = new Map<string, DeliverableAssignmentNotification[]>();
	for (const item of items) {
		if (item.kind !== "task.assigned") continue;
		const key = `${item.userId}:${item.workspaceId}:${item.payload.assignedByUserId}:${item.pushAttempts ?? 0}`;
		groups.set(key, [...(groups.get(key) ?? []), item]);
	}
	return groups.values();
}

export async function deliverTaskAssignmentNotifications(
	dependencies: { notifications: NotificationPort },
	items: DeliverableAssignmentNotification[],
): Promise<number> {
	let deliveryGroups = 0;
	const deliveryErrors: unknown[] = [];
	for (const group of groupAssignments(items)) {
		const first = group[0];
		if (first?.kind !== "task.assigned") continue;
		deliveryGroups += 1;
		try {
			await dependencies.notifications.send(TaskAssignedNotification, {
				userId: first.userId,
				workspaceId: first.workspaceId,
				notificationIds: group.map((item) => item.id),
				attempt: (first.pushAttempts ?? 0) + 1,
				items: group.flatMap((item) =>
					item.kind === "task.assigned" ? [item.payload] : [],
				),
			});
		} catch (error) {
			deliveryErrors.push(error);
		}
	}
	if (deliveryErrors.length > 0) {
		throw new AggregateError(
			deliveryErrors,
			"One or more task assignment notification deliveries failed.",
		);
	}
	return deliveryGroups;
}

export function createTaskAssignmentDeliveryPort(dependencies: {
	bestEffortWork: BestEffortWorkPort;
	logger: LoggerPort;
	notifications: NotificationPort;
}): TaskAssignmentDeliveryPort {
	return {
		schedule(items) {
			if (items.length === 0) return;
			dependencies.bestEffortWork.defer(async () => {
				try {
					await deliverTaskAssignmentNotifications(dependencies, items);
				} catch (error) {
					dependencies.logger.warn(
						"Failed to deliver best-effort task assignment notifications",
						{
							error: sanitizeError(error),
							notificationIds: items.map((item) => item.id),
						},
					);
				}
			});
		},
	};
}
