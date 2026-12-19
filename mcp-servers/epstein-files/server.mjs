#!/usr/bin/env node
/**
 * Epstein files MCP server (fork, 2026-12-19). Read-only search over the
 * Epstein Exposed public API (epsteinexposed.com), a third-party
 * full-text index of the DOJ Epstein Files Transparency Act release
 * (EFTA documents), House Oversight releases, court filings and emails.
 *
 * Every hit carries its EFTA number (when it has one) and the matching
 * justice.gov PDF link, so answers can cite the original document. Plain
 * HTTPS GETs only: no browser impersonation, no keys, nothing written.
 *
 * Run: node mcp-servers/epstein-files/server.mjs   (stdio)
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const API = "https://epsteinexposed.com/api/v1";
const UA = "LearnHarness-epstein-files-mcp/0.1";

// DOJ dataset ranges (EFTA number → DataSet N), from the public
// rhowardstone/Epstein-research-data efta_dataset_mapping.csv.
const DATASETS = [
	[1, 1, 3158], [2, 3159, 3857], [3, 3858, 5586], [4, 5705, 8320], [5, 8409, 8528], [6, 8529, 8998],
	[7, 9016, 9664], [8, 9676, 39023], [9, 39025, 1262781], [10, 1262782, 2205654], [11, 2205655, 2730264], [12, 2730265, 2731783],
];

/** "efta-02087324" / "efta-efta02087324" / "EFTA02087324" → { efta, url } */
export function eftaOf(id) {
	const match = /efta-?(?:efta)?0*(\d{1,8})/i.exec(String(id ?? ""));
	if (!match) return null;
	const n = Number(match[1]);
	const efta = `EFTA${String(n).padStart(8, "0")}`;
	const set = DATASETS.find(([, lo, hi]) => n >= lo && n <= hi);
	return { efta, url: set ? `https://www.justice.gov/epstein/files/DataSet%20${set[0]}/${efta}.pdf` : null };
}

const clean = (text) => String(text ?? "").replace(/<\/?mark>/g, "").replace(/\s+/g, " ").trim();

async function get(path, params) {
	const url = new URL(API + path);
	for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== "") url.searchParams.set(key, String(value));
	const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(30_000) });
	const body = await response.text();
	let json;
	try { json = JSON.parse(body); } catch { throw new Error(`Epstein Exposed API returned ${response.status} (not JSON)`); }
	if (!response.ok || json.status !== "ok") throw new Error(`Epstein Exposed API error ${response.status}: ${clean(json.error ?? body).slice(0, 200)}`);
	return json;
}

function cite(hit) {
	const ref = eftaOf(hit.id);
	return {
		id: hit.id,
		...(ref ? { efta: ref.efta, doj_pdf: ref.url } : {}),
		title: clean(hit.title ?? hit.subject) || undefined,
		date: hit.date,
		source: hit.source,
		category: hit.category,
		source_url: hit.sourceUrl,
		text: clean(hit.snippet ?? hit.summary).slice(0, 1200) || undefined,
	};
}

const text = (value) => ({ content: [{ type: "text", text: JSON.stringify(value, null, 1) }] });

const server = new McpServer({ name: "epstein-files", version: "0.1.0" }, {
	instructions: "Search the released Epstein files. Cite every claim drawn from them with its EFTA number (or document id) and link, and say when the files do not support a claim.",
});

server.registerTool("search_epstein_files", {
	description: "Full-text search of the released Epstein files: DOJ EFTA documents, House Oversight releases, court filings and Epstein's emails. Returns matching passages with their EFTA number and justice.gov PDF link where available. Use specific names, places and phrases; quote phrases for exact matches.",
	inputSchema: {
		query: z.string().min(2).describe("Search words or a quoted phrase"),
		kind: z.enum(["all", "documents", "emails"]).default("all").describe("Search documents, emails, or both"),
		page: z.number().int().min(1).max(50).default(1),
	},
}, async ({ query, kind, page }) => {
	const json = await get("/search", { q: query, type: kind === "all" ? undefined : kind, page, per_page: 10 });
	const out = {};
	for (const [group, value] of Object.entries(json.data ?? {})) {
		const results = Array.isArray(value?.results) ? value.results : [];
		// The index lists some EFTA documents twice under two id spellings.
		const seen = new Set();
		out[group] = results.map(cite).filter((hit) => { const key = hit.efta ?? hit.id; if (seen.has(key)) return false; seen.add(key); return true; });
		if (value?.total !== undefined) out[`${group}_total`] = value.total;
	}
	return text({ query, page, results: out, note: "Third-party index (epsteinexposed.com); verify key claims against the DOJ PDF." });
});

server.registerTool("list_epstein_documents", {
	description: "List Epstein-case documents with summaries, filtered by text and by source (doj-release, efta, fbi, court-filing, house-oversight). Good for an overview of what exists on a topic; use search_epstein_files for exact passages.",
	inputSchema: {
		query: z.string().optional().describe("Optional words to match"),
		source: z.enum(["doj-release", "efta", "fbi", "court-filing", "house-oversight"]).optional(),
		page: z.number().int().min(1).max(50).default(1),
	},
}, async ({ query, source, page }) => {
	const json = await get("/documents", { q: query, source, page, per_page: 15 });
	return text({ query, source, page, total: json.meta?.total, documents: (json.data ?? []).map(cite) });
});

server.registerTool("search_flight_logs", {
	description: "Search Epstein's flight logs by passenger name, year, origin or destination.",
	inputSchema: {
		passenger: z.string().optional(),
		year: z.number().int().min(1990).max(2020).optional(),
		origin: z.string().optional(),
		destination: z.string().optional(),
		page: z.number().int().min(1).max(50).default(1),
	},
}, async ({ passenger, year, origin, destination, page }) => {
	const json = await get("/flights", { passenger, year, origin, destination, page, per_page: 25 });
	return text({ page, total: json.meta?.total, flights: json.data ?? [] });
});

if (import.meta.url === `file://${process.argv[1]}`) {
	await server.connect(new StdioServerTransport());
}
