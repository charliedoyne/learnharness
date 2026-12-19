/** Browser/clipboard attachments: send the bytes to /api/uploads and get back
 *  the saved files' absolute paths, ready to insert as file-path chips. */
export async function uploadFiles(files: File[]): Promise<string[]> {
	const form = new FormData();
	for (const file of files) form.append("files", file, file.name || "pasted");
	const response = await fetch("/api/uploads", { method: "POST", body: form });
	const body = await response.json().catch(() => ({})) as { paths?: string[]; error?: string };
	if (!response.ok || !Array.isArray(body.paths)) throw new Error(body.error || "Upload failed.");
	return body.paths;
}
