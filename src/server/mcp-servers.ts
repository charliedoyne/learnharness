/**
 * Local MCP servers, switched on per lesson (fork, 2026-12-19).
 *
 * The registry lives in <data>/mcp-servers.json:
 *
 *   {
 *     "servers": { "<id>": { "label": "…", "command": "…", "args": [...], "env": {...}, "instructions": "…" } },
 *     "sessions": { "<chatId>": ["<id>", …] }
 *   }
 *
 * A server is never used unless a lesson switches it on ("sessions"), so a
 * topic-specific source (the bundled Epstein files server) stays out of
 * every other lesson. Switched-on servers' tools join that lesson's
 * teacher/prober/practice agent and its research jobs, next to web search.
 *
 * "${repo}" in a command, arg or cwd expands to this clone's root, and
 * "${node}" to the running Node binary, so bundled servers need no paths.
 * Clients are started lazily, kept on globalThis (Next dev reloads modules)
 * and restarted when the server's config changes or the process exits.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { PATHS } from "../../config.ts";

export interface McpServerConfig {
	label?: string;
	command: string;
	args?: string[];
	env?: Record<string, string>;
	cwd?: string;
	/** Extra guidance appended to the agents' instructions when switched on. */
	instructions?: string;
}

export interface McpRegistry {
	servers: Record<string, McpServerConfig>;
	sessions: Record<string, string[]>;
}

export interface McpServerSummary {
	id: string;
	label: string;
	enabled: boolean;
}

const REGISTRY_FILE = () => path.join(/* turbopackIgnore: true */ PATHS.data, "mcp-servers.json");
const ID = /^[a-z0-9][a-z0-9_-]{0,40}$/;

/** Shipped with the fork; seeded into a new registry, never switched on. */
export const DEFAULT_SERVERS: Record<string, McpServerConfig> = {
	"epstein-files": {
		label: "Epstein files",
		command: "${node}",
		args: ["${repo}/mcp-servers/epstein-files/server.mjs"],
		instructions: "This lesson is grounded on the released Epstein files. For any factual claim about the Epstein case, search them (search_epstein_files, list_epstein_documents, search_flight_logs) as well as the web, and read a document's full text with get_epstein_document before quoting it. Never pass justice.gov PDF links to pdf or web_fetch_pdf: they are age-gated and cannot be downloaded; get_epstein_document gives the same document's text. Cite each claim drawn from the files with its EFTA number and justice.gov PDF link (or the document id when there is no EFTA number), and say plainly when the files do not support a claim or only a secondary source does. The search index is a third-party site (epsteinexposed.com), so treat its summaries as leads and quote the document text.",
	},
};

export function readRegistry(): McpRegistry {
	let parsed: Partial<McpRegistry> = {};
	try { parsed = JSON.parse(fs.readFileSync(REGISTRY_FILE(), "utf8")) as Partial<McpRegistry>; }
	catch { /* missing or unreadable: start from the defaults */ }
	const servers = { ...DEFAULT_SERVERS, ...(parsed.servers ?? {}) };
	const sessions: Record<string, string[]> = {};
	for (const [chatId, ids] of Object.entries(parsed.sessions ?? {})) {
		if (Array.isArray(ids)) sessions[chatId] = ids.filter((id): id is string => typeof id === "string" && id in servers);
	}
	return { servers, sessions };
}

function writeRegistry(registry: McpRegistry): void {
	const file = REGISTRY_FILE();
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const temp = `${file}.${process.pid}.tmp`;
	// Shipped defaults stay in code (so updates reach them) unless edited.
	const servers = Object.fromEntries(Object.entries(registry.servers)
		.filter(([id, server]) => JSON.stringify(server) !== JSON.stringify(DEFAULT_SERVERS[id])));
	fs.writeFileSync(temp, `${JSON.stringify({ servers, sessions: registry.sessions }, null, "\t")}\n`);
	fs.renameSync(temp, file);
}

export function serversForChat(chatId: string): McpServerSummary[] {
	const { servers, sessions } = readRegistry();
	const enabled = new Set(sessions[chatId] ?? []);
	return Object.entries(servers).map(([id, server]) => ({ id, label: server.label || id, enabled: enabled.has(id) }));
}

export function setChatServers(chatId: string, ids: string[]): McpServerSummary[] {
	const registry = readRegistry();
	const valid = [...new Set(ids)].filter((id) => ID.test(id) && id in registry.servers);
	if (valid.length) registry.sessions[chatId] = valid;
	else delete registry.sessions[chatId];
	writeRegistry(registry);
	return serversForChat(chatId);
}

// ─── clients ────────────────────────────────────────────────────────────────

interface LiveClient {
	key: string;
	ready: Promise<{ client: Client; tools: McpToolInfo[] }>;
}

interface McpToolInfo {
	name: string;
	description?: string;
	inputSchema: Record<string, unknown>;
}

const POOL_KEY = Symbol.for("lh.mcpClients");
function pool(): Map<string, LiveClient> {
	const g = globalThis as Record<symbol, Map<string, LiveClient> | undefined>;
	return (g[POOL_KEY] ??= new Map());
}

function expand(value: string): string {
	return value.replaceAll("${repo}", PATHS.root).replaceAll("${node}", process.execPath);
}

function connect(id: string, server: McpServerConfig): LiveClient {
	const key = JSON.stringify(server);
	const existing = pool().get(id);
	if (existing?.key === key) return existing;
	if (existing) void existing.ready.then(({ client }) => client.close()).catch(() => undefined);
	const ready = (async () => {
		const transport = new StdioClientTransport({
			command: expand(server.command),
			args: (server.args ?? []).map(expand),
			// The SDK passes only a safe default env; add the user's PATH so
			// npx/uvx-style servers resolve like they do in a terminal.
			env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), ...(server.env ?? {}) },
			...(server.cwd ? { cwd: expand(server.cwd) } : {}),
			stderr: "pipe",
		});
		const client = new Client({ name: "learnharness", version: "1.0.0" });
		client.onclose = () => { if (pool().get(id)?.key === key) pool().delete(id); };
		await client.connect(transport);
		const { tools } = await client.listTools();
		return { client, tools: tools as McpToolInfo[] };
	})();
	const live = { key, ready };
	pool().set(id, live);
	ready.catch((error: unknown) => {
		console.error(`[mcp ${id}] failed to start:`, error instanceof Error ? error.message : error);
		if (pool().get(id) === live) pool().delete(id);
	});
	return live;
}

/** MCP result content → plain text for the model (images become a note). */
function resultText(content: unknown): string {
	if (!Array.isArray(content)) return "";
	return content.map((part: { type?: string; text?: string; resource?: { text?: string; uri?: string } }) => {
		if (part.type === "text") return part.text ?? "";
		if (part.type === "resource") return part.resource?.text ?? `[resource ${part.resource?.uri ?? ""}]`;
		return `[${part.type ?? "unknown"} content omitted]`;
	}).join("\n");
}

function toAgentTool(serverId: string, live: LiveClient, info: McpToolInfo): AgentTool<any> {
	const { $schema: _schema, ...parameters } = info.inputSchema ?? {};
	return {
		name: info.name,
		label: info.name,
		// No server name here: models then invent "mcp__<server>__<tool>" names.
		description: info.description ?? info.name,
		parameters: { type: "object", properties: {}, ...parameters } as AgentTool<any>["parameters"],
		execute: async (_toolCallId, input, signal) => {
			try {
				const { client } = await live.ready;
				const result = await client.callTool({ name: info.name, arguments: (input ?? {}) as Record<string, unknown> }, undefined, { signal, timeout: 120_000 });
				const text = resultText(result.content) || "(no content)";
				return { content: [{ type: "text", text: result.isError ? `${info.name} failed: ${text}` : text }], details: null };
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return { content: [{ type: "text", text: `${info.name} failed: ${message}` }], details: null };
			}
		},
	};
}

export interface ChatMcpContributions {
	tools: AgentTool<any>[];
	instructions: string[];
	/** Switched-on servers that could not start (shown to nobody but the log). */
	failed: string[];
}

const EMPTY: ChatMcpContributions = { tools: [], instructions: [], failed: [] };

/** The tools and instructions of the servers switched on for this lesson.
 *  Never throws: a server that will not start is skipped and logged.
 *  `reserved` names (builtin tools) are never shadowed. */
export async function mcpContributionsForChat(chatId: string | undefined, reserved: Iterable<string> = []): Promise<ChatMcpContributions> {
	if (!chatId) return EMPTY;
	const { servers, sessions } = readRegistry();
	const ids = sessions[chatId] ?? [];
	if (ids.length === 0) return EMPTY;
	const taken = new Set(reserved);
	const out: ChatMcpContributions = { tools: [], instructions: [], failed: [] };
	for (const id of ids) {
		const server = servers[id];
		if (!server) continue;
		const live = connect(id, server);
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const { tools } = await Promise.race([
				live.ready,
				new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out starting")), 20_000); }),
			]).finally(() => clearTimeout(timer));
			for (const info of tools) {
				if (taken.has(info.name)) continue;
				taken.add(info.name);
				out.tools.push(toAgentTool(id, live, info));
			}
			if (server.instructions) out.instructions.push(server.instructions);
		} catch (error) {
			console.error(`[mcp ${id}] unavailable for ${chatId}:`, error instanceof Error ? error.message : error);
			out.failed.push(id);
		}
	}
	return out;
}

/** Stop every running MCP server (tests; process shutdown). */
export async function closeMcpClients(): Promise<void> {
	const live = [...pool().values()];
	pool().clear();
	await Promise.all(live.map((entry) => entry.ready.then(({ client }) => client.close()).catch(() => undefined)));
}
