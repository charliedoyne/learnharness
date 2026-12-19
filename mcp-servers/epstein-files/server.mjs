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

/** "EFTA00129126" / "efta00129126" → "efta-efta00129126"; other ids as given. */
export function documentId(id) {
	const raw = String(id ?? "").trim();
	const efta = /^(?:efta-)?(?:efta)?0*(\d{1,8})$/i.exec(raw.replace(/^efta-efta/i, "efta"));
	if (/^efta/i.test(raw) && efta) return `efta-efta${efta[1].padStart(8, "0")}`;
	if (!/^[a-z0-9][a-z0-9_-]{1,60}$/i.test(raw)) throw new Error(`Not a document id: ${raw}`);
	return raw;
}

/** The document page streams its data as React Server Component rows inside
 *  self.__next_f.push([1,"…"]) scripts; the OCR text is either inline in
 *  "ocrText" or a "$<row>" reference to a "<row>:T<hex bytes>," text row. */
export function ocrTextFromPage(html) {
	const pushes = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)].map((m) => JSON.parse(m[1]));
	const stream = pushes.join("");
	// The first "ocrText" is the UI label ("OCR Text"); the document's own is
	// a "$row" reference or the longest inline value.
	const values = [...stream.matchAll(/"ocrText":("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]));
	const value = values.find((v) => /^\$T?[0-9a-f]+$/.test(v)) ?? values.filter((v) => v !== "OCR Text").sort((x, y) => y.length - x.length)[0];
	if (!value) return null;
	if (!value.startsWith("$")) return value;
	const row = value.slice(1).replace(/^T/, "");
	const header = new RegExp(`(?<![0-9a-f])${row}:T([0-9a-f]+),`).exec(stream);
	if (!header) return null;
	const bytes = Buffer.from(stream.slice(header.index + header[0].length), "utf8");
	return bytes.subarray(0, parseInt(header[1], 16)).toString("utf8");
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

server.registerTool("get_epstein_document", {
	description: "Read the full OCR text of one Epstein-files document by its id or EFTA number (e.g. EFTA00129126, efta-efta00129126, d-14886), so you can quote it. Use this instead of opening justice.gov PDF links: those are age-gated and cannot be fetched. Long documents come in pages of max_chars; continue with offset.",
	inputSchema: {
		id: z.string().min(3).describe("Document id or EFTA number from a search result"),
		offset: z.number().int().min(0).default(0).describe("Character offset to start from"),
		max_chars: z.number().int().min(1000).max(40000).default(15000),
	},
}, async ({ id, offset, max_chars }) => {
	const docId = documentId(id);
	const response = await fetch(`https://epsteinexposed.com/documents/${encodeURIComponent(docId)}`, { headers: { "User-Agent": UA, Accept: "text/html" }, signal: AbortSignal.timeout(30_000) });
	if (!response.ok) throw new Error(`Epstein Exposed returned ${response.status} for ${docId}`);
	const html = await response.text();
	const full = ocrTextFromPage(html);
	const title = clean(/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? "").replace(/(?:\s*[-|–]\s*Epstein\s+(?:Exposed|Files))+\s*$/u, "");
	const ref = eftaOf(docId);
	if (!full) return text({ id: docId, ...(ref ? { efta: ref.efta, doj_pdf: ref.url } : {}), title, error: "No text found for this document (it may be an image-only page or the id may be wrong)." });
	const slice = full.slice(offset, offset + max_chars);
	return text({
		id: docId,
		...(ref ? { efta: ref.efta, doj_pdf: ref.url } : {}),
		title,
		page_url: `https://epsteinexposed.com/documents/${docId}`,
		total_chars: full.length,
		offset,
		...(offset + slice.length < full.length ? { next_offset: offset + slice.length } : {}),
		text: slice,
	});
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
