/** Tools to inspect available providers/templates, list this project's executors, and create a configured executor. */

import { Type } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { daemon } from "../daemon.ts";

export const catalogTool = defineTool({
	name: "agent_catalog",
	label: "Agent catalog",
	description:
		"List available CLI types, configured global providers and their models (keys are never exposed), and executor role templates. " +
		"Call this before agent_instance_create when binding a new executor to a global provider, model or template.",
	parameters: Type.Object({}),
	async execute() {
		const c = await daemon();
		const [{ types }, { providers }, { templates }] = await Promise.all([
			c.call("instances"),
			c.call("provider.list"),
			c.call("template.list"),
		]);
		const provLines = (providers ?? []).map(
			(p: any) =>
				`- ${p.id} (${p.name}): models [${(p.models ?? []).join(", ")}], enabled CLIs [${(p.types ?? []).join(", ")}]`,
		);
		const tplLines = (templates ?? []).map(
			(t: any) => `- ${t.id} (${t.name})${t.preset ? ` [${t.preset}]` : ""}: dir=${t.dir ?? "."} — ${t.role ?? ""}`,
		);
		const text = [
			`CLI types: ${(types ?? []).join(", ")}`,
			`\nProviders (${provLines.length}):\n${provLines.join("\n") || "(none configured)"}`,
			`\nTemplates (${tplLines.length}):\n${tplLines.join("\n") || "(none)"}`,
		].join("\n");
		return { content: [{ type: "text", text }], details: { types, providers, templates } };
	},
});

export const instancesTool = defineTool({
	name: "agent_instances",
	label: "Agent instances",
	description:
		"List this project's executors. Each one is a resident process of a CLI, pinned to one directory of the project.",
	parameters: Type.Object({}),
	async execute() {
		const c = await daemon();
		const { instances, types } = await c.call("instances");
		const rows = instances.map((i: any) => {
			const llm = i.provider ? `provider=${i.provider.id}/${i.provider.model}` : i.model ? `model=${i.model}` : "default model";
			return `${i.id}  [${i.type}]  ${i.alive ? "alive" : "stopped"}${i.busy ? ", busy" : ""}  (${llm}${i.template ? `, template=${i.template}` : ""})\n  cwd ${i.cwd ?? "-"}${i.role ? `\n  role: ${i.role}` : ""}`;
		});
		return {
			content: [{ type: "text", text: `${rows.join("\n") || "(no executors)"}\n\ntypes you can create: ${types.join(", ")}` }],
			details: { instances, types },
		};
	},
});

export const createInstanceTool = defineTool({
	name: "agent_instance_create",
	label: "Agent instance create",
	description:
		"Add an executor to this project: an instance of a CLI type, pinned to a directory inside the project, optionally bound to a global provider, model, reasoning effort and role template. " +
		"Call agent_catalog first if you need exact provider ids, model names or template ids.",
	parameters: Type.Object({
		id: Type.String({ description: "New instance name: letters, digits, - or _, starts with a letter." }),
		type: Type.String({ description: "mcode, dsh, pi, opencode, claude, codex, kimi or agy." }),
		cwd: Type.Optional(
			Type.String({
				description: 'Directory the executor works in, relative to the project root. Default ".".',
			}),
		),
		role: Type.Optional(Type.String({ description: "What this instance is for (defaults to template's role when template is set)." })),
		template: Type.Optional(Type.String({ description: "Executor template id from agent_catalog (e.g. benchmark-contestant, benchmark-judge)." })),
		provider: Type.Optional(Type.String({ description: "Global provider id from agent_catalog (e.g. opencode-go)." })),
		model: Type.Optional(Type.String({ description: "Model id on the chosen provider, or native CLI model id when provider is omitted." })),
		effort: Type.Optional(Type.String({ description: "Optional reasoning effort level (e.g. low, medium, high, max)." })),
	}),
	async execute(_id, params) {
		const c = await daemon();
		const r = await c.call("instance.create", {
			...params,
			cwd: params.cwd ?? ".",
		});
		const bound = r.provider ? ` [${r.provider.id}/${r.provider.model}]` : r.model ? ` [${r.model}]` : "";
		return { content: [{ type: "text", text: `created ${r.id} (${r.type})${bound} in ${r.cwd}` }], details: r };
	},
});
