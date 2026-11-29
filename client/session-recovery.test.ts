import { describe, expect, test } from "bun:test";
import {
	SessionRecovery,
	type VerifiedSession,
	WorkspaceAccessError,
	WorkspaceSelectionError,
} from "./session-recovery";

const member = { userId: "owner", workspaceId: "workspace", role: "member" };
const initial = { workspaceId: member.workspaceId, role: member.role };
function deferred<T>() {
	let resolve!: (value: T) => void;
	const promise = new Promise<T>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

describe("session recovery", () => {
	test("an offline retry and a late success keep another account's content hidden until the owner is verified", async () => {
		const oldCheck = deferred<VerifiedSession>();
		const started = deferred<AbortSignal>();
		let outcome: VerifiedSession | Error = { ...member, userId: "other" };
		const recovery = new SessionRecovery(
			"owner",
			async (signal, recover) => {
				if (!recover) {
					started.resolve(signal);
					return oldCheck.promise;
				}
				if (outcome instanceof Error) throw outcome;
				return outcome;
			},
			initial,
		);

		const stale = recovery.check();
		const signal = await started.promise;
		expect(await recovery.recheck()).toBe(false);
		expect(signal.aborted).toBe(true);
		expect(await stale).toBe(false);
		expect(recovery.getSnapshot()).toMatchObject({
			status: "account-changed",
			blocked: true,
			contentAccess: "hidden",
		});

		outcome = new Error("offline");
		expect(await recovery.recheck()).toBe(false);
		oldCheck.resolve(member);
		// Let the canceled verifier deliver its late success.
		await Bun.sleep(0);
		expect(recovery.getSnapshot()).toMatchObject({
			status: "error",
			blocked: true,
			contentAccess: "hidden",
		});

		outcome = member;
		expect(await recovery.recheck()).toBe(true);
		expect(recovery.getSnapshot()).toMatchObject({
			status: "authenticated",
			blocked: false,
			contentAccess: "available",
		});
		recovery.stop();
	});

	test("a background workspace mismatch pauses once and all callers await the follow-up check", async () => {
		const verifyingWorkspace = deferred<void>();
		const verified = deferred<VerifiedSession>();
		const modes: boolean[] = [];
		const recovery = new SessionRecovery(
			"owner",
			async (_signal, recover) => {
				modes.push(recover);
				if (!recover) throw new WorkspaceSelectionError();
				verifyingWorkspace.resolve();
				return verified.promise;
			},
			initial,
		);

		const background = recovery.check();
		expect(recovery.getSnapshot().blocked).toBe(false);
		await verifyingWorkspace.promise;
		expect(recovery.getSnapshot()).toMatchObject({
			status: "checking",
			blocked: true,
		});
		expect(recovery.check()).toBe(background);
		verified.resolve(member);
		expect(await background).toBe(true);
		expect(modes).toEqual([false, true]);
		expect(recovery.getSnapshot().blocked).toBe(false);
		recovery.stop();
	});

	test("a passive recheck keeps the expired prompt and invalidation allows a fresh check after remount", async () => {
		const pending = deferred<VerifiedSession>();
		let result: Promise<VerifiedSession | null> = Promise.resolve(null);
		const recovery = new SessionRecovery("owner", () => result, initial);
		expect(await recovery.check()).toBe(false);
		result = pending.promise;
		const expired = recovery.getSnapshot();
		const passive = recovery.check();
		await Promise.resolve();
		expect(expired.status).toBe("expired");
		expect(recovery.getSnapshot()).toBe(expired);
		recovery.invalidate();
		expect(await passive).toBe(false);
		result = Promise.resolve(member);
		expect(await recovery.check()).toBe(true);
		pending.resolve({ ...member, userId: "other" });
		await Bun.sleep(0);
		expect(recovery.getSnapshot().blocked).toBe(false);
		recovery.stop();
		expect(await recovery.recheck()).toBe(false);
	});

	test("parallel unauthorized requests trigger one verification and preserve the owner", async () => {
		let calls = 0;
		const pending = deferred<null>();
		const recovery = new SessionRecovery(
			"owner",
			async () => {
				calls++;
				return pending.promise;
			},
			initial,
		);
		const epoch = recovery.epoch;
		for (let index = 0; index < 4; index++) recovery.rejectRequest(epoch);
		expect(recovery.getSnapshot()).toMatchObject({
			blocked: true,
			status: "checking",
		});
		const done = recovery.check();
		pending.resolve(null);
		await done;
		expect(calls).toBe(1);
		expect(recovery.userId).toBe("owner");
		expect(recovery.getSnapshot()).toMatchObject({
			blocked: true,
			status: "expired",
		});
	});
	test("a healthy-session 401 only retries recovery automatically once", async () => {
		let calls = 0;
		const recovery = new SessionRecovery(
			"owner",
			async () => {
				calls++;
				return member;
			},
			initial,
		);
		recovery.rejectRequest(recovery.epoch);
		await recovery.check();
		expect(recovery.getSnapshot().blocked).toBe(false);
		recovery.rejectRequest(recovery.epoch);
		await recovery.check();
		expect(calls).toBe(1);
		expect(recovery.getSnapshot()).toMatchObject({
			blocked: true,
			status: "error",
		});
		expect(await recovery.recheck()).toBe(true);
	});
	test("a late pre-sign-in response cannot overwrite a newer account check", async () => {
		const stale = deferred<typeof member>();
		let calls = 0;
		const recovery = new SessionRecovery(
			"owner",
			async () =>
				++calls === 1 ? stale.promise : { ...member, userId: "different" },
			initial,
		);
		const old = recovery.check();
		await Promise.resolve();
		await recovery.recheck();
		stale.resolve(member);
		await old;
		expect(recovery.getSnapshot()).toMatchObject({
			blocked: true,
			status: "account-changed",
		});
	});
	test("connectivity errors are not reported as expired sessions", async () => {
		const recovery = new SessionRecovery(
			"owner",
			async () => {
				throw new Error("offline");
			},
			initial,
		);
		await recovery.check();
		expect(recovery.getSnapshot()).toMatchObject({
			blocked: false,
			status: "authenticated",
		});
		recovery.rejectRequest(recovery.epoch);
		await recovery.check();
		expect(recovery.getSnapshot()).toMatchObject({
			blocked: true,
			status: "error",
		});
	});
	test("membership loss is distinct from expiration and never unblocks writes", async () => {
		const recovery = new SessionRecovery(
			"owner",
			async () => {
				throw new WorkspaceAccessError();
			},
			initial,
		);
		await recovery.check();
		expect(recovery.getSnapshot()).toMatchObject({
			blocked: true,
			status: "access-lost",
		});
	});
});

test.each([
	{ failure: { ...member, userId: "different" }, restriction: "hidden" },
	{ failure: new WorkspaceAccessError(), restriction: "read-only" },
])(
	"retains $restriction content restrictions until the original account and access are verified",
	async ({ failure, restriction }) => {
		let outcome: VerifiedSession | null | Error = failure;
		let pending: ReturnType<typeof deferred<void>> | null = null;
		const recovery = new SessionRecovery(
			"owner",
			async () => {
				await pending?.promise;
				if (outcome instanceof Error) throw outcome;
				return outcome;
			},
			initial,
		);
		try {
			await recovery.check();
			expect(recovery.getSnapshot().contentAccess).toBe(restriction);
			for (const next of [
				new TypeError("offline"),
				null,
				new WorkspaceAccessError(),
				failure,
			]) {
				outcome = next;
				pending = deferred<void>();
				const check = recovery.recheck();
				expect(recovery.getSnapshot()).toMatchObject({
					status: "checking",
					blocked: true,
					contentAccess: restriction,
				});
				pending.resolve();
				await check;
				expect(recovery.getSnapshot()).toMatchObject({
					blocked: true,
					contentAccess: restriction,
				});
			}
			outcome = member;
			pending = deferred<void>();
			const check = recovery.recheck();
			expect(recovery.getSnapshot().contentAccess).toBe(restriction);
			pending.resolve();
			expect(await check).toBe(true);
			expect(recovery.getSnapshot()).toMatchObject({
				status: "authenticated",
				blocked: false,
				contentAccess: "available",
			});
		} finally {
			recovery.stop();
		}
	},
);
