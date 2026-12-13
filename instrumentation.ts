// Next loads this separately from the route bundles. Leave a mark on the
// runtime clock without importing the application or starting the server.
export function register() {
	if (
		process.env.NEXT_RUNTIME === "nodejs" &&
		process.env.VERCEL_ENV === "production"
	) {
		performance.mark("haunter:next-register");
	}
}
