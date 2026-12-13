// Next loads instrumentation and routes in separate bundles. Share only the
// timestamp across them, without importing the app graph during registration.
const key = Symbol.for("haunter:next-register");
const runtime = globalThis as typeof globalThis & { [key]?: number };

export function recordNextRegistration() {
	try {
		runtime[key] ??= performance.now();
	} catch {
		// An unavailable clock or read-only global must not prevent startup.
	}
}

export function nextRegistrationTime() {
	return runtime[key];
}
