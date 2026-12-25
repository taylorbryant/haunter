export const AGENT_PERMISSION_PROFILE_IDS = ["view", "edit", "full"] as const;

export type AgentPermissionProfile =
	(typeof AGENT_PERMISSION_PROFILE_IDS)[number];

export type AgentHostPermissionState =
	"ask" | AgentPermissionProfile | "custom";

const VIEW_CAPABILITIES = [
	"list_canvases",
	"list_canvas_favorites",
	"list_page_favorites",
	"list_backlinks",
	"list_trash",
	"list_page_versions",
	"read_page_version",
	"list_active_sessions",
	"get_active_context",
	"search_canvas_library",
	"read_canvas",
	"read_canvas_image",
	"preview_canvas",
	"list_workspaces",
	"list_workspace_members",
	"list_pages",
	"search_workspace",
	"search_pages",
	"read_page",
	"list_page_attachments",
	"read_page_attachment",
	"list_tasks",
] as const;

const EDIT_CAPABILITIES = [
	...VIEW_CAPABILITIES,
	"create_canvas",
	"update_canvas",
	"set_canvas_favorite",
	"set_page_favorite",
	"create_canvas_block",
	"insert_canvas_library_item",
	"edit_canvas",
	"insert_canvas_image",
	"attach_file_to_page",
	"create_page",
	"append_to_page",
	"edit_page_blocks",
	"update_page",
	"create_task",
	"update_task",
	"complete_task",
	"reopen_task",
] as const;

export const ALL_HAUNTER_AGENT_CAPABILITIES = [
	...EDIT_CAPABILITIES,
	"delete_canvas",
	"restore_page_version",
	"restore_canvas_version",
	"delete_canvas_shapes",
	"archive_page",
	"restore_page",
	"delete_task",
	"replace_page_content",
] as const;

export type HaunterAgentCapability =
	(typeof ALL_HAUNTER_AGENT_CAPABILITIES)[number];

type AgentPermissionProfileDefinition = {
	label: string;
	description: string;
	details: readonly string[];
	capabilities: readonly HaunterAgentCapability[];
};

export const AGENT_PERMISSION_PROFILES = {
	view: {
		label: "View only",
		description: "Read pages, canvases, tasks, and your current selections.",
		details: [
			"Read your open pages and canvas selections",
			"View and search pages",
			"Browse favorites, backlinks, trash, and page history",
			"List standalone canvases",
			"Read canvas shapes and history",
			"Preview canvas drawings and browse the library",
			"View tasks",
			"View workspaces and members",
		],
		capabilities: VIEW_CAPABILITIES,
	},
	edit: {
		label: "View and edit",
		description: "Read, create, and edit pages, canvases, and tasks.",
		details: [
			"Everything in View only",
			"Create and edit pages",
			"Attach images and documents to pages; add canvas images",
			"Create tables, edit cells, and add rows and columns",
			"Create and rename standalone canvases; manage your favorites",
			"Add canvas blocks, insert library items, and edit shapes",
			"Create, update, complete, and reopen tasks",
		],
		capabilities: EDIT_CAPABILITIES,
	},
	full: {
		label: "Full access",
		description:
			"Replace page content, delete page blocks and canvas shapes, restore versions, and move pages to Trash. Permanently delete standalone tasks and canvases.",
		details: [
			"Everything in View and edit",
			"Archive and restore pages",
			"Restore saved page and canvas versions",
			"Permanently delete standalone canvases",
			"Delete page blocks and replace page bodies",
			"Delete table rows and columns",
			"Delete canvas shapes",
			"Permanently delete standalone tasks",
		],
		capabilities: ALL_HAUNTER_AGENT_CAPABILITIES,
	},
} as const satisfies Record<
	AgentPermissionProfile,
	AgentPermissionProfileDefinition
>;

const CAPABILITY_LABELS = {
	list_canvases: "List standalone canvases",
	create_canvas: "Create standalone canvases",
	update_canvas: "Rename standalone canvases",
	delete_canvas: "Delete standalone canvases",
	list_canvas_favorites: "View your favorite canvases",
	set_canvas_favorite: "Manage your favorite canvases",
	list_page_favorites: "View your favorite pages",
	set_page_favorite: "Manage your favorite pages",
	list_backlinks: "View page backlinks",
	list_trash: "Browse archived pages",
	list_page_versions: "List page history",
	read_page_version: "Read saved page versions",
	restore_page_version: "Restore saved page versions",
	list_active_sessions: "View your active Haunter sessions",
	get_active_context: "Read your current page and canvas selection",
	create_canvas_block: "Add canvas blocks",
	search_canvas_library: "Search canvas templates and components",
	insert_canvas_library_item: "Insert canvas templates and components",
	restore_canvas_version: "Restore saved canvas versions",
	read_canvas: "Read canvases",
	read_canvas_image: "Read canvas images",
	insert_canvas_image: "Add canvas images",
	attach_file_to_page: "Attach files to pages",
	preview_canvas: "Preview canvases",
	edit_canvas: "Edit canvas shapes",
	delete_canvas_shapes: "Delete canvas shapes",
	list_workspaces: "View workspaces",
	list_workspace_members: "View workspace members",
	list_pages: "View page lists",
	search_workspace: "Search workspace",
	search_pages: "Search pages",
	read_page: "Read pages",
	list_page_attachments: "List page attachments",
	read_page_attachment: "Read page attachments",
	list_tasks: "View tasks",
	create_page: "Create pages",
	append_to_page: "Add to pages",
	edit_page_blocks: "Edit page blocks",
	replace_page_content: "Replace page bodies and delete blocks",
	update_page: "Edit pages",
	create_task: "Create tasks",
	update_task: "Edit tasks",
	complete_task: "Complete tasks",
	reopen_task: "Reopen tasks",
	archive_page: "Archive pages",
	restore_page: "Restore pages",
	delete_task: "Permanently delete standalone tasks",
} as const satisfies Record<HaunterAgentCapability, string>;

const PROFILE_CAPABILITY_SETS = Object.fromEntries(
	AGENT_PERMISSION_PROFILE_IDS.map((profile) => [
		profile,
		new Set<string>(AGENT_PERMISSION_PROFILES[profile].capabilities),
	]),
) as Record<AgentPermissionProfile, Set<string>>;

export function capabilitiesForAgentPermissionProfile(
	profile: AgentPermissionProfile,
): readonly HaunterAgentCapability[] {
	return AGENT_PERMISSION_PROFILES[profile].capabilities;
}

export function minimumAgentPermissionProfileForCapabilities(
	capabilities: readonly string[],
): AgentPermissionProfile | null {
	if (capabilities.length === 0) return null;
	return (
		AGENT_PERMISSION_PROFILE_IDS.find((profile) =>
			capabilities.every((capability) =>
				PROFILE_CAPABILITY_SETS[profile].has(capability),
			),
		) ?? null
	);
}

export function agentHostPermissionStateForCapabilities(
	capabilities: readonly string[],
): AgentHostPermissionState {
	if (capabilities.length === 0) return "ask";

	const unique = new Set(capabilities);
	const exactProfile = AGENT_PERMISSION_PROFILE_IDS.find((profile) => {
		const expected = PROFILE_CAPABILITY_SETS[profile];
		return (
			expected.size === unique.size &&
			[...unique].every((capability) => expected.has(capability))
		);
	});

	return exactProfile ?? "custom";
}

export function agentPermissionProfilesAtOrAbove(
	minimum: AgentPermissionProfile,
): readonly AgentPermissionProfile[] {
	const minimumIndex = AGENT_PERMISSION_PROFILE_IDS.indexOf(minimum);
	return AGENT_PERMISSION_PROFILE_IDS.slice(minimumIndex);
}

export function agentHostPermissionStateLabel(
	state: AgentHostPermissionState,
): string {
	if (state === "ask") return "Ask every time";
	if (state === "custom") return "Custom access";
	return AGENT_PERMISSION_PROFILES[state].label;
}

export function agentCapabilityLabel(capability: string): string {
	return capability in CAPABILITY_LABELS
		? CAPABILITY_LABELS[capability as HaunterAgentCapability]
		: "Additional access";
}
