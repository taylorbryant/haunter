import { Skeleton } from "@/components/ui/skeleton";

export default function CanvasLoading() {
	return (
		<div className="h-[calc(100dvh-3rem-var(--session-banner-height,0px))] border-border border-t">
			<Skeleton className="h-full rounded-none" />
		</div>
	);
}
