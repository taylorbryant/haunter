import { recordNextRegistration } from "./server/next-registration";

export function register() {
	if (
		process.env.NEXT_RUNTIME === "nodejs" &&
		process.env.VERCEL_ENV === "production"
	) {
		recordNextRegistration();
	}
}
