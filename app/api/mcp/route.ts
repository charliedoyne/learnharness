/**
 * GET  /api/mcp?chatId=…            → { servers: [{ id, label, enabled }] }
 * PUT  /api/mcp { chatId, enabled }  → same, after switching this lesson's servers
 *
 * Per-lesson MCP sources (fork, 2026-12-19; src/server/mcp-servers.ts).
 */
import { serversForChat, setChatServers } from "@/src/server";

export const dynamic = "force-dynamic";

const CHAT_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function GET(request: Request) {
	const chatId = new URL(request.url).searchParams.get("chatId") ?? "";
	if (!CHAT_ID.test(chatId)) return Response.json({ error: "chatId required" }, { status: 400 });
	return Response.json({ servers: serversForChat(chatId) }, { headers: { "Cache-Control": "no-store" } });
}

export async function PUT(request: Request) {
	const body = await request.json().catch(() => null) as { chatId?: unknown; enabled?: unknown } | null;
	const chatId = typeof body?.chatId === "string" ? body.chatId : "";
	if (!CHAT_ID.test(chatId)) return Response.json({ error: "chatId required" }, { status: 400 });
	if (!Array.isArray(body?.enabled) || !body.enabled.every((id) => typeof id === "string")) {
		return Response.json({ error: "enabled must be a list of server ids" }, { status: 400 });
	}
	return Response.json({ servers: setChatServers(chatId, body.enabled as string[]) }, { headers: { "Cache-Control": "no-store" } });
}
