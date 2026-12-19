import "@beignet/core/server-only";
import { createInlineNotificationsProvider } from "@beignet/core/notifications";
import { sanitizeError } from "@beignet/core/ports";
import { createProvider } from "@beignet/core/providers";
import { createDevtoolsProvider } from "@beignet/devtools";
import { createNextBestEffortWorkPort } from "@beignet/next";
import { createBetterAuthProvider } from "@beignet/provider-auth-better-auth";
import { createDrizzleSqliteProvider } from "@beignet/provider-db-drizzle/sqlite";
import { createPinoLoggerProvider } from "@beignet/provider-logger-pino";
import { createResendMailProvider } from "@beignet/provider-mail-resend";
import { after } from "next/server";
import { workspaceBroadcastProvider } from "@/infra/collab/broadcast-provider";
import { databaseClient } from "@/infra/db/client";
import { appDatabaseProvider } from "@/infra/db/provider";
import * as schema from "@/infra/db/schema";
import { createWebPushPort } from "@/infra/notifications/web-push";
import { memoryRateLimitProvider } from "@/infra/rate-limit/memory-rate-limit-provider";
import { taskAssignmentDeliveryProvider } from "@/infra/tasks/task-assignment-delivery-provider";
import { env } from "@/lib/env";
import type { AppPorts } from "@/ports";
import type { AuthSessionMetadata, AuthUser } from "@/ports/auth";
import { notificationPreferences } from "@/server/notification-preferences";
import { firstRequestMarker } from "./first-request";

const drizzleSqliteProvider = createDrizzleSqliteProvider({
	schema,
	client: databaseClient,
});

const bestEffortWorkProvider = createProvider<Pick<AppPorts, "logger">>()({
	name: "next-best-effort-work",
	setup({ ports }) {
		return {
			ports: {
				bestEffortWork: createNextBestEffortWorkPort({
					// The standalone collaboration worker has no Next request context.
					defer: process.env.NEXT_RUNTIME === "nodejs" ? after : (run) => run(),
					onError: (error) =>
						ports.logger.warn("Best-effort work failed", {
							error: sanitizeError(error),
						}),
				}),
			},
		};
	},
});

const webPushProvider = createProvider({
	name: "haunter-web-push",
	setup({ ports }) {
		const configured = Boolean(
			env.WEB_PUSH_PUBLIC_KEY &&
				env.WEB_PUSH_PRIVATE_KEY &&
				env.WEB_PUSH_SUBJECT,
		);
		return {
			ports: {
				webPush: createWebPushPort(
					configured
						? {
								subject: env.WEB_PUSH_SUBJECT,
								publicKey: env.WEB_PUSH_PUBLIC_KEY as string,
								privateKey: env.WEB_PUSH_PRIVATE_KEY as string,
							}
						: undefined,
					{ instrumentation: ports },
				),
			},
		};
	},
});

export const providers = [
	createDevtoolsProvider(),
	createBetterAuthProvider<AuthUser, AuthSessionMetadata>({
		auth: {
			api: {
				async getSession(input) {
					// Service contexts can boot without loading Better Auth's plugins.
					const mark = firstRequestMarker();
					mark?.("authImportAtMs");
					const { getAuth } = await import("@/lib/better-auth");
					mark?.("authImportedAtMs");
					const auth = await getAuth();
					mark?.("authReadyAtMs");
					return auth.api.getSession(input);
				},
			},
		},
	}),
	createPinoLoggerProvider(),
	bestEffortWorkProvider,
	drizzleSqliteProvider,
	workspaceBroadcastProvider,
	appDatabaseProvider,
	// Failed channel results must fail the schedule invocation so production
	// monitoring sees delivery failures; the inbox still owns retry timing.
	createInlineNotificationsProvider({
		failureMode: "throw",
		preferences: notificationPreferences,
	}),
	webPushProvider,
	taskAssignmentDeliveryProvider,
	// Vercel Blob in deployed environments (local disk doesn't survive
	// serverless); the local provider keeps dev working with zero setup.
	env.BLOB_READ_WRITE_TOKEN
		? (
				await import("@beignet/provider-storage-vercel-blob")
			).createVercelBlobStorageProvider()
		: (
				await import("@beignet/provider-storage-local")
			).createLocalStorageProvider(),
	createResendMailProvider(),
	// Durable, shared rate limiting in deployed environments; the in-process
	// limiter keeps dev and tests working without Upstash credentials.
	env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN
		? (
				await import("@beignet/provider-rate-limit-upstash")
			).createUpstashRateLimitProvider()
		: memoryRateLimitProvider,
] as const;
