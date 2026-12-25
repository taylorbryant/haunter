import { TrashView } from "@/features/pages/components/trash-view";

export const metadata = { title: "Trash · Haunter" };

export default async function TrashPage({
	params,
}: {
	params: Promise<{ workspaceId: string }>;
}) {
	const { workspaceId } = await params;

	return <TrashView workspaceId={workspaceId} />;
}
