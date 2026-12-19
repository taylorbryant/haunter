import "@beignet/core/server-only";
import { createAgentCapabilitySchemaConverter } from "@beignet/core/openapi";
import { agentCapabilityRegistry } from "./agent-capability-registry";
import schemas from "./agent-schemas.generated.json";

// The generator imports the registry directly so it can run without the JSON.
export const agentSchemaConverter = createAgentCapabilitySchemaConverter({
	registry: agentCapabilityRegistry,
	schemas,
});
