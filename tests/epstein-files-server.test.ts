/** The bundled Epstein files MCP server's offline helpers (fork, 2026-12-19). */
import assert from "node:assert/strict";
import { test } from "node:test";
const { documentId, eftaOf, ocrTextFromPage } = await import("../mcp-servers/epstein-files/server.mjs");

const push = (text: string) => `<script>self.__next_f.push([1,${JSON.stringify(text)}])</script>`;

test("EFTA numbers map to ids and justice.gov dataset links", () => {
	assert.equal(documentId("EFTA00129126"), "efta-efta00129126");
	assert.equal(documentId("efta-efta00129126"), "efta-efta00129126");
	assert.equal(documentId("d-14886"), "d-14886");
	assert.throws(() => documentId("../etc/passwd"));
	assert.deepEqual(eftaOf("efta-efta00129126"), { efta: "EFTA00129126", url: "https://www.justice.gov/epstein/files/DataSet%209/EFTA00129126.pdf" });
	assert.equal(eftaOf("d-14886"), null);
});

test("OCR text comes from the document's own row, not the UI label", () => {
	const body = "OFFICIAL RECORD \nnaïve – text";
	const bytes = Buffer.byteLength(body, "utf8").toString(16);
	const html = push(`1:{"labels":{"ocrText":"OCR Text"}}\n`) + push(`2:["doc",{"ocrText":"$63"}] (d-1).63:T${bytes},`) + push(body) + push("64:null\n");
	assert.equal(ocrTextFromPage(html), body);
	assert.equal(ocrTextFromPage(push(`1:{"ocrText":"OCR Text"}`) + push(`2:{"ocrText":"inline document text"}`)), "inline document text");
	assert.equal(ocrTextFromPage("<html></html>"), null);
});
