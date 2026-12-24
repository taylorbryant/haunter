import { OtpAuthForm } from "@/components/auth/otp-auth-form";
import { publicPageViewport } from "@/components/public-page";

export const viewport = publicPageViewport;

export const metadata = { title: "Sign up · Haunter" };

export default function SignUpPage() {
	return <OtpAuthForm signUp />;
}
