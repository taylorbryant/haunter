import "@beignet/core/server-only";
import type { AppPorts } from "@/ports";
import { inboxChanges } from "../channels";

// Call after commit so a recipient can immediately read the change. Delivery is
// independent of Web Push preferences and retries.
export function scheduleInboxChanges(
	ports: Pick<AppPorts, "broadcast" | "bestEffortWork" | "logger">,
	recipients: Iterable<string>,
) {
	const users = [...new Set(recipients)];
	if (!users.length) return;
	ports.bestEffortWork.defer(async () => {
		const publish = async (userId: string) => {
			try {
				await ports.broadcast.publish(inboxChanges, {
					params: { userId },
					event: "changed",
					data: {},
				});
			} catch {
				ports.logger.warn("Failed to broadcast an inbox refresh");
			}
		};
		// The reminder schedule may update thousands of inboxes at once.
		const batchSize = 32;
		for (let i = 0; i < users.length; i += batchSize) {
			await Promise.all(users.slice(i, i + batchSize).map(publish));
		}
	});
}
