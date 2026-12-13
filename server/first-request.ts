import { AsyncLocalStorage } from "node:async_hooks";
import type { AttachmentPhase } from "@/features/pages/lib/attachment-response";
import { runtimeClock, shouldLogStartup } from "./startup-origin";

type Phase =
	| AttachmentPhase
	| "loaderStartAtMs"
	| "serverReadyAtMs"
	| "contextStartAtMs"
	| "authImportAtMs"
	| "authImportedAtMs"
	| "authReadyAtMs"
	| "sessionResolvedAtMs"
	| "membershipResolvedAtMs";

type Mark = (phase: Phase, at?: number) => void;

// Only the first request for each route module gets a recorder. Concurrent
// requests can share the server or auth promise without sharing timestamps.
const active = new AsyncLocalStorage<Mark>();

export function firstRequestMarker() {
	return active.getStore();
}

type Route = "api" | "broadcasts" | "files" | "ready";

async function observe(
	route: Route,
	routeModuleAtMs: number,
	handle: () => Promise<Response>,
) {
	const handlerAtMs = performance.now();
	const phases: Partial<Record<Phase, number>> = {};
	const mark: Mark = (phase, at) => {
		phases[phase] ??= at ?? performance.now();
	};
	let status: number | undefined;
	try {
		const response = await active.run(mark, handle);
		status = response.status;
		return response;
	} finally {
		const handlerEndAtMs = performance.now();
		try {
			console.info(
				JSON.stringify({
					msg: "server.first-request",
					route,
					...(status === undefined ? { threw: true } : { status }),
					timeline: {
						...runtimeClock(),
						routeModuleAtMs,
						handlerAtMs,
						...phases,
						handlerEndAtMs,
					},
				}),
			);
		} catch {
			// Telemetry must preserve both successful responses and thrown errors.
		}
	}
}

/** Share one sample across the route's HTTP methods. Never read the body. */
export function timeFirstRequest<Args extends unknown[]>(
	route: Route,
	handle: (...args: Args) => Promise<Response>,
) {
	if (!shouldLogStartup()) return handle;
	const routeModuleAtMs = performance.now();
	let pending = true;
	return (...args: Args) => {
		if (!pending) return handle(...args);
		pending = false;
		return observe(route, routeModuleAtMs, () => handle(...args));
	};
}
