import { isDeepStrictEqual } from "node:util";
import { generateAgentCapabilitySchemas } from "@beignet/core/openapi";
import { agentCapabilityRegistry } from "@/lib/agent-capability-registry";

const file = Bun.file(
	new URL("../lib/agent-schemas.generated.json", import.meta.url),
);
const schemas = generateAgentCapabilitySchemas({
	registry: agentCapabilityRegistry,
});

if (Bun.argv.includes("--check")) {
	const committed = (await file.exists()) ? await file.json() : undefined;
	if (!isDeepStrictEqual(committed, schemas)) {
		// Vercel can still build with Bun 1.4. Keep the drift check independent
		// of the optional diagnostic and skip large rewrites in build logs.
		if (committed && Bun.diff) {
			const patch = Bun.diff.createPatch(
				JSON.stringify(committed, null, 2),
				JSON.stringify(schemas, null, 2),
				{
					oldFileName: "lib/agent-schemas.generated.json",
					newFileName: "current registry",
					maxEditLength: 100,
				},
			);
			if (patch) console.error(patch);
		}
		throw new Error(
			"Agent schemas are stale. Run bun run generate:agent-schemas and commit the updated JSON.",
		);
	}
} else {
	await Bun.write(file, JSON.stringify(schemas));
}
