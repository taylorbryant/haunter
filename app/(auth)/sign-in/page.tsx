import { OtpAuthForm } from "@/components/auth/otp-auth-form";
import { publicPageViewport } from "@/components/public-page";

export const viewport = publicPageViewport;

export const metadata = { title: "Sign in · Haunter" };

export default function SignInPage() {
	return <OtpAuthForm />;
}
