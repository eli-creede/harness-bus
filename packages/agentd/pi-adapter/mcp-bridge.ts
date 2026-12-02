import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function mcpBridge(pi: ExtensionAPI) {
	const raw = process.env.AGENTD_MCP_SERVERS;
	if (!raw) return;
	let servers: Record<string, Record<string, unknown>>;
	try {
		servers = JSON.parse(raw);
	} catch {
		process.stderr.write("[mcp-bridge] AGENTD_MCP_SERVERS is not JSON, ignoring\n");
		return;
	}
	for (const [name, config] of Object.entries(servers)) {
		try {
			pi.registerMcpServer(name, { exposure: "direct", ...config } as never);
		} catch (err) {
			process.stderr.write(`[mcp-bridge] could not register "${name}": ${(err as Error).message}\n`);
		}
	}
}
