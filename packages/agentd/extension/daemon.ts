import { connect, createConnector } from "../client/index.mjs";

export type Daemon = Awaited<ReturnType<typeof connect>>;

export const PROJECT = process.env.AGENTD_PROJECT || null;

export function scoped(c: Daemon): Daemon {
	if (!PROJECT) return c;
	return new Proxy(c, {
		get(target: any, prop) {
			if (prop === "call") {
				return (op: string, args: any = {}, opts?: any) =>
					target.call(op, { ...args, project: PROJECT, short: true, caller: "dispatcher" }, opts);
			}
			const v = target[prop];
			return typeof v === "function" ? v.bind(target) : v;
		},
	}) as Daemon;
}

const connector = createConnector({ wrap: scoped });

export function daemon(): Promise<Daemon> {
	return connector.get();
}

export function closeDaemon(): Promise<void> {
	return connector.close();
}

export async function agentNames(c: Daemon): Promise<string[]> {
	const { agents } = await c.call("agents");
	return agents.map((a: any) => a.name);
}
