/**
 * POST /api/uploads — browser/clipboard attachments (fork, 2026-12-19).
 *
 * The attach button, file drops and pasted screenshots normally insert the
 * file's own local path (desktop bridge). A browser tab, or a clipboard
 * image, has no path, so the bytes come here instead: each file is saved
 * under <data>/uploads/<date>/ and its absolute path goes back to the
 * composer, which inserts it like any other file path. The agent then reads
 * it with its normal read tool (images included).
 *
 * Multipart form data, field "files". Same 25 MB cap as notes import.
 */
import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { PATHS } from "../../../config.ts";
import { MAX_IMPORT_BODY_BYTES, MAX_IMPORT_BYTES } from "@/lib/notes-import-limits.ts";
import { FormBodyLimitError, readBoundedFormData } from "@/lib/bounded-form-data.ts";

export const dynamic = "force-dynamic";

/** Keep a readable, path-safe base name; never trust the client's name for location. */
export function safeUploadName(name: string, type: string): string {
	const base = path.basename(name.replace(/\\/g, "/")).normalize("NFC");
	let clean = base.replace(/[\x00-\x1f\x7f/:"*?<>|]+/g, "-").replace(/^[.\s-]+/, "").trim().slice(-120);
	if (!clean || clean === "image.png" || clean === "image") {
		const ext = type.startsWith("image/") ? `.${type.slice(6).replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "")}` : "";
		clean = `pasted${ext || path.extname(clean)}`;
	}
	return clean;
}

export async function POST(request: Request) {
	let form: FormData;
	try {
		form = await readBoundedFormData(request, MAX_IMPORT_BODY_BYTES);
	} catch (error) {
		if (error instanceof FormBodyLimitError) return Response.json({ error: "Files are too large (25 MB in all at most)." }, { status: 413 });
		return Response.json({ error: "Could not read the upload." }, { status: 400 });
	}
	const files = form.getAll("files").filter((entry): entry is File => entry instanceof File);
	if (files.length === 0) return Response.json({ error: "No files in the upload." }, { status: 400 });
	if (files.reduce((total, file) => total + file.size, 0) > MAX_IMPORT_BYTES) {
		return Response.json({ error: "Files are too large (25 MB in all at most)." }, { status: 413 });
	}
	const now = new Date();
	const day = now.toISOString().slice(0, 10);
	const dir = path.join(/* turbopackIgnore: true */ PATHS.data, "uploads", day);
	await fs.mkdir(dir, { recursive: true });
	const paths: string[] = [];
	for (const file of files) {
		const stamp = now.toISOString().slice(11, 19).replace(/:/g, "");
		const name = `${stamp}-${randomBytes(3).toString("hex")}-${safeUploadName(file.name, file.type)}`;
		const target = path.join(dir, name);
		await fs.writeFile(target, Buffer.from(await file.arrayBuffer()), { flag: "wx" });
		paths.push(target);
	}
	return Response.json({ paths }, { headers: { "Cache-Control": "no-store" } });
}
