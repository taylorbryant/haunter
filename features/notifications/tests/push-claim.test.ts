import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app-context";
import { processOverdueNotifications } from "@/features/tasks/schedules/check-overdue";
import { notifications, organization, user } from "@/infra/db/schema";
import {
	createTestDatabase,
	type TestDatabase,
} from "@/infra/db/test-database";

let db: TestDatabase;
const expired = "2000-01-01T00:00:00.000Z";
const future = "2099-01-01T00:00:00.000Z";

beforeEach(async () => {
	db = await createTestDatabase();
	const now = new Date();
	await db.db.insert(user).values({
		id: "u",
		name: "User",
		email: "u@example.test",
		createdAt: now,
		updatedAt: now,
	});
	await db.db
		.insert(organization)
		.values({ id: "w", name: "Workspace", slug: "workspace", createdAt: now });
	await db.db.insert(notifications).values(
		["a", "b"].map((id) => ({
			id,
			userId: "u",
			workspaceId: "w",
			kind: "task.reminder",
			entityId: id,
			entityVersion: "1",
			payload: "{}",
			createdAt: now.toISOString(),
		})),
	);
});
afterEach(() => db.close());

async function row(id: string) {
	const [result] = await db.db
		.select()
		.from(notifications)
		.where(eq(notifications.id, id));
	return result;
}

test("an expired sender cannot change a reclaimed or delivered notification", async () => {
	const inbox = db.repositories.notificationInbox;
	const first = await inbox.claimPush(["a"], expired, 1);
	const second = await inbox.claimPush(["a"], future, 2);
	if (!first || !second) throw new Error("Expected both claims to succeed");
	await inbox.markPushSkipped(["a"], 1);
	await inbox.finishPush(first, { state: "skipped" });
	await inbox.finishPush(first, { state: "delivered", deliveredAt: expired });
	expect((await row("a")).pushState).toBe("sending");
	await inbox.finishPush(second, { state: "delivered", deliveredAt: future });
	await inbox.finishPush(first, { state: "failed", nextAttemptAt: future });
	await inbox.markPushSkipped(["a"], 3);
	expect(await row("a")).toMatchObject({
		pushState: "delivered",
		pushAttempts: 2,
		pushDeliveredAt: future,
		pushNextAttemptAt: null,
	});
});

test("the schedule fails an abandoned final push without disturbing an active sender", async () => {
	const inbox = db.repositories.notificationInbox;
	await inbox.claimPush(["a", "b"], expired, 1);
	await inbox.claimPush(["a", "b"], expired, 2);
	const abandoned = await inbox.claimPush(["a"], expired, 3);
	const active = await inbox.claimPush(["b"], future, 3);
	if (!abandoned || !active) throw new Error("Expected both final claims");

	const ctx = { ports: db.repositories } as AppContext;
	const result = await processOverdueNotifications(ctx, new Date(expired));
	expect(await row("a")).toMatchObject({
		pushState: "failed",
		pushAttempts: 3,
		pushNextAttemptAt: null,
		pushLeaseUntil: null,
		pushClaimToken: null,
	});
	expect(result.exhaustedPushClaims).toBe(1);
	expect(await inbox.claimPush(["a"], future, 4)).toBeNull();
	await inbox.finishPush(abandoned, {
		state: "delivered",
		deliveredAt: future,
	});
	expect((await row("a")).pushState).toBe("failed");
	await inbox.finishPush(active, { state: "delivered", deliveredAt: future });
	expect((await row("b")).pushState).toBe("delivered");
});

test("expired claims can retry until the last attempt, then fail in bounded batches", async () => {
	const inbox = db.repositories.notificationInbox;
	const ids = ["a", "b"];
	await inbox.claimPush(ids, expired, 1);
	await inbox.claimPush(ids, expired, 2);
	expect(await inbox.failExhaustedPushClaims(expired, 1)).toBe(0);
	expect(await inbox.claimPush(ids, expired, 3)).toBeTruthy();

	expect(await inbox.failExhaustedPushClaims(expired, 1)).toBe(1);
	expect(await inbox.failExhaustedPushClaims(expired, 1)).toBe(1);
	expect(await inbox.failExhaustedPushClaims(expired, 1)).toBe(0);
});

test("a contested batch leaves its other notifications available", async () => {
	const inbox = db.repositories.notificationInbox;
	expect(await inbox.claimPush(["a"], future, 1)).toBeTruthy();
	expect(await inbox.claimPush(["a", "b"], future, 1)).toBeFalsy();
	expect(await row("b")).toMatchObject({
		pushState: "pending",
		pushAttempts: 0,
	});
	expect(await inbox.claimPush(["b"], future, 1)).toBeTruthy();
});

test("legacy sending rows wait for expiry and later attempts respect retry time", async () => {
	const inbox = db.repositories.notificationInbox;
	await db.db
		.update(notifications)
		.set({ pushState: "sending", pushAttempts: 1, pushLeaseUntil: future })
		.where(eq(notifications.id, "a"));
	await inbox.markPushSkipped(["a"], 2);
	expect(await inbox.claimPush(["a"], future, 2)).toBeNull();
	await db.db
		.update(notifications)
		.set({ pushLeaseUntil: expired })
		.where(eq(notifications.id, "a"));
	const replacement = await inbox.claimPush(["a"], future, 2);
	if (!replacement) throw new Error("Expected legacy claim to be reclaimed");
	await inbox.finishPush(replacement, {
		state: "failed",
		nextAttemptAt: future,
	});
	await inbox.markPushSkipped(["a"], 3);
	expect(await inbox.claimPush(["a"], future, 3)).toBeNull();
	expect(await row("a")).toMatchObject({
		pushState: "pending",
		pushNextAttemptAt: future,
		pushClaimToken: null,
	});
});

test("one claim settles its remaining rows after a task completes", async () => {
	const inbox = db.repositories.notificationInbox;
	const claim = await inbox.claimPush(["a", "b"], future, 1);
	if (!claim) throw new Error("Expected a batch claim");
	await inbox.resolveTaskNotifications(
		"b",
		"completed",
		new Date().toISOString(),
	);
	await inbox.finishPush(claim, { state: "delivered", deliveredAt: future });
	expect(await row("a")).toMatchObject({
		pushState: "delivered",
		pushClaimToken: null,
	});
	expect(await row("b")).toMatchObject({
		pushState: "skipped",
		actionState: "completed",
		pushClaimToken: null,
	});
});
