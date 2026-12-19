"use client";

import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useState,
} from "react";
import {
	DEVICE_TIMEZONE_COOKIE_MAX_AGE,
	DEVICE_TIMEZONE_COOKIE_NAME,
	type DeviceTimeState,
	deviceTimeAt,
	getBrowserTimezone,
} from "@/lib/device-timezone";

const DeviceTimeContext = createContext<DeviceTimeState | null>(null);

function readCookie(name: string): string | null {
	const prefix = `${name}=`;
	const cookie = document.cookie
		.split("; ")
		.find((item) => item.startsWith(prefix));
	return cookie?.slice(prefix.length) ?? null;
}

function sameDeviceTime(
	left: DeviceTimeState,
	right: DeviceTimeState,
): boolean {
	return (
		left.ready === right.ready &&
		left.timezone === right.timezone &&
		left.today === right.today &&
		left.currentTime === right.currentTime
	);
}

export function DeviceTimeProvider({
	initialValue,
	children,
	persistCookie = true,
}: {
	initialValue: DeviceTimeState;
	persistCookie?: boolean;
	children: ReactNode;
}) {
	const [value, setValue] = useState(initialValue);

	useEffect(() => {
		function synchronizeDeviceTime() {
			const timezone = getBrowserTimezone();
			if (!timezone) return;

			const next = deviceTimeAt(new Date(), timezone);
			setValue((current) => (sameDeviceTime(current, next) ? current : next));

			if (!persistCookie) return;

			const encodedTimezone = encodeURIComponent(timezone);
			if (readCookie(DEVICE_TIMEZONE_COOKIE_NAME) === encodedTimezone) return;

			// Later server renders read this cookie to prefetch date-scoped data.
			// The current screen already has the local clock from this effect, and
			// its date-scoped queries fetch on the client, so no server refresh is
			// needed here; one used to re-render the whole route on every first visit.
			// eslint-disable-next-line unicorn/no-document-cookie -- the Cookie Store API is not available in every supported browser
			document.cookie = `${DEVICE_TIMEZONE_COOKIE_NAME}=${encodedTimezone}; path=/; max-age=${DEVICE_TIMEZONE_COOKIE_MAX_AGE}; samesite=lax`;
		}

		function synchronizeWhenVisible() {
			if (document.visibilityState === "visible") synchronizeDeviceTime();
		}

		synchronizeDeviceTime();
		const timer = window.setInterval(synchronizeDeviceTime, 60_000);
		window.addEventListener("focus", synchronizeDeviceTime);
		document.addEventListener("visibilitychange", synchronizeWhenVisible);
		return () => {
			window.clearInterval(timer);
			window.removeEventListener("focus", synchronizeDeviceTime);
			document.removeEventListener("visibilitychange", synchronizeWhenVisible);
		};
	}, [persistCookie]);

	return (
		<DeviceTimeContext.Provider value={value}>
			{children}
		</DeviceTimeContext.Provider>
	);
}

export function useDeviceTime(): DeviceTimeState {
	const value = useContext(DeviceTimeContext);
	if (!value) {
		throw new Error("useDeviceTime must be used inside DeviceTimeProvider");
	}
	return value;
}

/**
 * Read the shared app clock when available, or take a browser-local snapshot
 * for client-only surfaces such as public shared pages.
 */
export function useDeviceTimeOrLocalFallback(): DeviceTimeState {
	const value = useContext(DeviceTimeContext);
	if (value) return value;

	const timezone = getBrowserTimezone() ?? "UTC";
	return deviceTimeAt(new Date(), timezone);
}
