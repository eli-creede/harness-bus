import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PROJECT, daemon } from "./daemon.ts";

export function buildRosterMessage(roster: string) {
	return {
		customType: "harness-bus-roster",
		content: roster,
		display: false,
	};
}

export function registerRoster(pi: ExtensionAPI): void {
	if (!PROJECT) return;
	// Inject the live roster as a turn-local hidden custom message rather than mutating systemPrompt, preserving prefix cache.
	pi.on("before_agent_start", async () => {
		let roster = "";
		try {
			const c = await daemon();
			const res = await c.call("instances");
			roster = typeof res?.roster === "string" ? res.roster : "";
		} catch {
			return undefined;
		}
		if (!roster) return undefined;
		return { message: buildRosterMessage(roster) };
	});
}
