import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerCommands } from "./router/commands.ts";
import { PROJECT, closeDaemon } from "./router/daemon.ts";
import { registerRoster } from "./router/roster.ts";
import { runTool } from "./router/tools/run.ts";
import { proposeHandoffTool } from "./router/tools/handoff.ts";
import { cancelTool, jumpTool, queueTool } from "./router/tools/queue.ts";
import { catalogTool, createInstanceTool, instancesTool } from "./router/tools/instances.ts";
import { deleteSessionTool, modelsTool, newSessionTool, renameSessionTool, sessionsTool, setModelTool, statusTool, useSessionTool } from "./router/tools/sessions.ts";

export default function agentRouter(pi: ExtensionAPI) {
	if (!PROJECT) return;

	// Without this the open daemon socket keeps pi's event loop alive, so `pi -p`
	// prints its answer and then never exits.
	pi.on("session_shutdown", async () => {
		await closeDaemon();
	});

	registerRoster(pi);

	pi.registerTool(runTool);
	pi.registerTool(queueTool);
	pi.registerTool(cancelTool);
	pi.registerTool(jumpTool);
	pi.registerTool(sessionsTool);
	pi.registerTool(newSessionTool);
	pi.registerTool(useSessionTool);
	pi.registerTool(renameSessionTool);
	pi.registerTool(deleteSessionTool);
	pi.registerTool(modelsTool);
	pi.registerTool(proposeHandoffTool);
	pi.registerTool(setModelTool);
	pi.registerTool(statusTool);
	pi.registerTool(catalogTool);
	pi.registerTool(instancesTool);
	pi.registerTool(createInstanceTool);

	registerCommands(pi);
}
