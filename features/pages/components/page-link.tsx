"use client";

import { mergeProps } from "@base-ui/react/merge-props";
import { useState, type ComponentProps } from "react";
import { WorkspaceLink } from "@/client/workspace-navigation";
import { warmPageEditor } from "../client/preload-editor";

/** Only the targeted page needs a full route prefetch, even in a long sidebar. */
export function PageLink({
	href,
	current = false,
	prefetch = null,
	...props
}: Omit<ComponentProps<typeof WorkspaceLink>, "href" | "prefetch"> & {
	href: string;
	prefetch?: false | null;
	current?: boolean;
}) {
	const [targeted, setTargeted] = useState(false);
	function warm() {
		if (current) return;
		setTargeted(true);
		warmPageEditor();
	}
	return (
		<WorkspaceLink
			href={href}
			aria-current={current ? "page" : undefined}
			prefetch={current ? false : targeted || prefetch}
			{...mergeProps<"a">(
				{
					onFocus: warm,
					onPointerEnter: warm,
					onPointerDown: warm,
					onBlur: () => setTargeted(false),
					onPointerLeave: () => setTargeted(false),
				},
				props,
			)}
		/>
	);
}
