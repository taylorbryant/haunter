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
	if (
		!(await file.exists()) ||
		!isDeepStrictEqual(await file.json(), schemas)
	) {
		throw new Error(
			"Agent schemas are stale. Run bun run generate:agent-schemas and commit the updated JSON.",
		);
	}
} else {
	await Bun.write(file, JSON.stringify(schemas));
}
