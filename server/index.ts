import {
	emitStartupTelemetry,
	runtimeClock,
	shouldLogStartup,
} from "./startup-origin";
import "@beignet/core/server-only";
import { sanitizeError } from "@beignet/core/ports";
import type {
	ProviderInstrumentationPort,
	ProviderLifecycleInstrumentationEvent,
} from "@beignet/core/providers";
import {
	createCsrfHooks,
	createErrorReportingHooks,
	createIdempotencyHooks,
	createRateLimitHooks,
	createSecurityHeadersHooks,
} from "@beignet/core/server";
import { createNextServer, createNextServerLoader } from "@beignet/next";
import type { AppContext } from "@/app-context";
import { sharedCanvasResponseHooks } from "@/features/shares/routes";
import { closeDatabaseClient } from "@/infra/db/client";
import { appPorts } from "@/infra/port-wiring";
import { env, isDevtoolsEnabled } from "@/lib/env";
import { appContext } from "./context";
import { embeddedEditorAuthHooks } from "./embedded-editor-auth";
import { firstRequestMarker } from "./first-request";
import { routes } from "./routes";

const serverModuleAtMs = performance.now();
let loaderAttempt = 0;

type StartupTiming = Pick<
	ProviderLifecycleInstrumentationEvent,
	"providerName" | "action" | "durationMs" | "configMs"
>;

function roundMs(value: number | undefined) {
	return value === undefined ? undefined : Math.round(value * 100) / 100;
}

// An explicit instrumentation port takes precedence over Devtools. Install
// this collector only when Devtools is off and stop collecting after boot.
function collectStartupTimings() {
	let timings: StartupTiming[] | undefined = [];
	const instrumentation: ProviderInstrumentationPort = {
		isWatcherEnabled: (name) => name === "providers" && timings !== undefined,
		record(event) {
			if (event.type !== "provider" || event.action === "stop") return;
			const { providerName, action, durationMs, configMs, failedAt } = event;
			const timing = {
				providerName,
				action,
				durationMs: roundMs(durationMs),
				configMs: roundMs(configMs),
			};
			if (failedAt) {
				// The logger may not have started. Omit errors and configuration.
				emitStartupTelemetry(() => {
					console.error(
						JSON.stringify({
							msg: "server.startup.failed",
							...timing,
							failedAt,
						}),
					);
				});
			}
			timings?.push(timing);
		},
	};
	return {
		instrumentation,
		finish() {
			const result = timings;
			timings = undefined;
			return result;
		},
	};
}

/**
 * Lazily construct the server the first time a route handles a request.
 * Next.js imports route modules during production builds; deferring boot
 * behind this loader keeps that import side-effect-free. The loader
 * memoizes, so every route shares one server instance at runtime.
 */
export const getServer = createNextServerLoader(async () => {
	const started = performance.now();
	const mark = firstRequestMarker();
	mark?.("loaderStartAtMs", started);
	loaderAttempt++;
	const logStartup = shouldLogStartup();
	const startup =
		logStartup && !isDevtoolsEnabled ? collectStartupTimings() : undefined;
	const importing = performance.now();
	const { providers } = await import("./providers");
	const imported = performance.now();
	const server = await createNextServer({
		ports: startup
			? { ...appPorts, instrumentation: startup.instrumentation }
			: appPorts,
		instrumentation: { providerLifecycle: true },
		providers,
		hooks: [
			createSecurityHeadersHooks<AppContext>(),
			sharedCanvasResponseHooks,
			embeddedEditorAuthHooks,
			createCsrfHooks<AppContext>({
				// The public app origin can differ from Next's internal request URL.
				// Nested editors still make same-origin requests to this app.
				trustedOrigins: [new URL(env.APP_URL).origin],
			}),
			createErrorReportingHooks<AppContext>(),
			createIdempotencyHooks<AppContext>(),
			// Enforces contract.meta.rateLimit. The Vercel edge normalizes
			// x-forwarded-for (client IP first), so the first entry is trusted
			// here; locally the header is absent and ip scopes share one bucket.
			createRateLimitHooks<AppContext>({
				ipSource: "x-forwarded-for-first",
			}),
		],
		context: appContext,
		routes,
		mapUnhandledError: ({ err, ctx }) => {
			ctx?.ports.logger.error("Unhandled API error", {
				error: sanitizeError(err),
				requestId: ctx?.requestId,
				environment: env.NODE_ENV,
			});

			return {
				status: 500,
				body: {
					code: "INTERNAL_SERVER_ERROR",
					message: "Internal server error",
					requestId: ctx?.requestId,
				},
			};
		},
	});
	const ready = performance.now();
	mark?.("serverReadyAtMs", ready);
	// Offsets may straddle idle time in a prewarmed instance. Preserve the
	// existing durations so dashboards can compare them across releases.
	if (logStartup) {
		const providerTimings = startup?.finish();
		emitStartupTelemetry(() => {
			server.ports.logger.info("server.startup", {
				loaderAttempt,
				timeline: {
					...runtimeClock(),
					serverModuleAtMs,
					loaderStartAtMs: started,
					serverReadyAtMs: ready,
				},
				providerImportMs: Math.round(imported - importing),
				serverSetupMs: Math.round(ready - imported),
				providerTimings,
			});
		});
	}
	let stopPromise: Promise<void> | undefined;

	return {
		...server,
		stop() {
			stopPromise ??= stopServerAndDatabase(server);
			return stopPromise;
		},
	};
});

async function stopServerAndDatabase(server: {
	stop(): Promise<void>;
}): Promise<void> {
	const errors: unknown[] = [];
	try {
		await server.stop();
	} catch (error) {
		errors.push(error);
	}

	try {
		await closeDatabaseClient();
	} catch (error) {
		errors.push(error);
	}

	if (errors.length === 1) throw errors[0];
	if (errors.length > 1) {
		throw new AggregateError(errors, "Server and database shutdown failed");
	}
}
