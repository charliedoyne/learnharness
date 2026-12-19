/** Per-lesson MCP sources (fork, 2026-12-19): off by default, switched on per
 *  chat, and the bundled Epstein files server starts and lists its tools
 *  (no network: tools are listed, not called). */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-mcp-"));
process.env.LH_DATA_DIR = dir;
const { closeMcpClients, mcpContributionsForChat, serversForChat, setChatServers } = await import("../src/server/mcp-servers.ts");
after(() => closeMcpClients());

test("servers are off for every lesson until switched on, and only for that lesson", async () => {
	assert.deepEqual(serversForChat("chat_a"), [{ id: "epstein-files", label: "Epstein files", enabled: false }]);
	assert.equal((await mcpContributionsForChat("chat_a")).tools.length, 0);
	setChatServers("chat_a", ["epstein-files", "not-a-server"]);
	assert.deepEqual(serversForChat("chat_a").map((s) => s.enabled), [true]);
	assert.deepEqual(serversForChat("chat_b").map((s) => s.enabled), [false]);
	const saved = JSON.parse(fs.readFileSync(path.join(dir, "mcp-servers.json"), "utf8"));
	assert.deepEqual(saved, { servers: {}, sessions: { chat_a: ["epstein-files"] } }, "defaults are not copied into the file");
	setChatServers("chat_a", []);
	assert.deepEqual(serversForChat("chat_a").map((s) => s.enabled), [false]);
});

test("a switched-on server contributes its tools and guidance; reserved names are not shadowed", async () => {
	setChatServers("chat_c", ["epstein-files"]);
	const c = await mcpContributionsForChat("chat_c", ["search_flight_logs"]);
	assert.deepEqual(c.failed, []);
	assert.deepEqual(c.tools.map((t) => t.name).sort(), ["get_epstein_document", "list_epstein_documents", "search_epstein_files"]);
	assert.match(c.instructions.join(" "), /EFTA/);
	assert.equal((c.tools[0]!.parameters as { type?: string }).type, "object");
});
