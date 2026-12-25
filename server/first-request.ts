import { AsyncLocalStorage } from "node:async_hooks";
import type { AttachmentPhase } from "@/features/pages/lib/attachment-response";
import {
	emitStartupTelemetry,
	runtimeClock,
	shouldLogStartup,
} from "./startup-origin";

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
type Sample = {
	mark: Mark;
	kind?: "prefetch" | "rsc" | "document";
};
const active = new AsyncLocalStorage<Sample>();

export function firstRequestMarker(headers?: Pick<Headers, "get">) {
	const sample = active.getStore();
	if (sample && headers) {
		sample.kind =
			headers.get("next-router-prefetch") === "1" ||
			headers.get("purpose") === "prefetch"
				? "prefetch"
				: headers.get("rsc") === "1"
					? "rsc"
					: "document";
	}
	return sample?.mark;
}

type Route = "api" | "broadcasts" | "files" | "ready" | "render";

async function observe<T>(
	route: Route,
	routeModuleAtMs: number,
	handle: () => Promise<T>,
) {
	const handlerAtMs = performance.now();
	const phases: Partial<Record<Phase, number>> = {};
	const mark: Mark = (phase, at) => {
		phases[phase] ??= at ?? performance.now();
	};
	const sample: Sample = { mark };
	let status: number | undefined;
	let completed = false;
	try {
		const response = await active.run(sample, handle);
		if (response instanceof Response) status = response.status;
		completed = true;
		return response;
	} finally {
		emitStartupTelemetry(() => {
			const handlerEndAtMs = performance.now();
			console.info(
				JSON.stringify({
					msg: "server.first-request",
					route,
					...(route === "render" ? { kind: sample.kind } : { status }),
					...(!completed && { threw: true }),
					timeline: {
						...runtimeClock(),
						routeModuleAtMs,
						handlerAtMs,
						...phases,
						handlerEndAtMs,
					},
				}),
			);
		});
	}
}

/** Share one sample across the route's HTTP methods. Never read the body. */
export function timeFirstRequest<Args extends unknown[], T>(
	route: Route,
	handle: (...args: Args) => Promise<T>,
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
