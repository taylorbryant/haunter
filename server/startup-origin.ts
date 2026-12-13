import { nextRegistrationTime } from "./next-registration";

// Import this before the app graph, but never from Next's registration hook.
export const firstImportAtMs = performance.now();

export function shouldLogStartup() {
	return (
		process.env.VERCEL_ENV === "production" &&
		process.env.NEXT_PHASE !== "phase-production-build"
	);
}

// Keep both the event construction and the log write outside the failure path
// of the server loader and the request it serves.
export function emitStartupTelemetry(emit: () => void) {
	try {
		emit();
	} catch {
		// A broken clock or logger must not change the outcome of a request.
	}
}

export function runtimeClock() {
	// A wrapped Bun Performance object can reject native getters and methods.
	// The monotonic offsets are still useful without an absolute origin.
	let timeOriginMs: number | undefined;
	try {
		timeOriginMs = performance.timeOrigin;
	} catch {
		// Omit the origin when the host cannot supply it.
	}
	return {
		timeOriginMs,
		nextRegisterAtMs: nextRegistrationTime(),
		firstImportAtMs,
	};
}
