import "@beignet/core/server-only";
import {
	inboxChangesBinding,
	workspaceChangesBinding,
	workspaceCanvasActivityBinding,
	workspaceFavoritesBinding,
} from "@/features/collab/broadcasts";
import { defineChannelRegistry } from "@/lib/broadcasting";
import { embeddedAppearanceBinding } from "@/features/agents/broadcasts";

export const channels = defineChannelRegistry([
	inboxChangesBinding,
	embeddedAppearanceBinding,
	workspaceChangesBinding,
	workspaceCanvasActivityBinding,
	workspaceFavoritesBinding,
]);
