// Keep this module dependency-free. Import it before the app graph so that
// evaluation of static dependencies is visible, even before route entry.
export const firstImportAtMs = performance.now();

export function shouldLogStartup() {
	return (
		process.env.VERCEL_ENV === "production" &&
		process.env.NEXT_PHASE !== "phase-production-build"
	);
}

export function runtimeClock() {
	return {
		timeOriginMs: performance.timeOrigin,
		nextRegisterAtMs: performance.getEntriesByName(
			"haunter:next-register",
			"mark",
		)[0]?.startTime,
		firstImportAtMs,
	};
}
