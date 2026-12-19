"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MenuShell } from "@/components/menu-shell";
import { ModelPickerPill } from "@/components/model-picker-pill";
import { Hint } from "@/components/ui/hint";

interface SourceServer { id: string; label: string; enabled: boolean }

/** Per-lesson MCP sources (fork, 2026-12-19): a pill beside the model
 *  picker. Every server starts off; switching one on adds its tools to this
 *  lesson's teacher and research only (src/server/mcp-servers.ts). */
export function SourcesControl({ chatId }: { chatId: string }) {
	const containerRef = useRef<HTMLDivElement>(null);
	const [servers, setServers] = useState<SourceServer[] | null>(null);
	const [open, setOpen] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let live = true;
		fetch(`/api/mcp?chatId=${encodeURIComponent(chatId)}`)
			.then((res) => res.ok ? res.json() : Promise.reject(new Error(String(res.status))))
			.then((body: { servers: SourceServer[] }) => { if (live) setServers(body.servers); })
			.catch(() => { if (live) setServers([]); });
		return () => { live = false; };
	}, [chatId]);

	const toggle = useCallback(async (id: string) => {
		if (!servers) return;
		const enabled = servers.filter((s) => (s.id === id ? !s.enabled : s.enabled)).map((s) => s.id);
		setError(null);
		try {
			const res = await fetch("/api/mcp", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chatId, enabled }) });
			const body = await res.json() as { servers?: SourceServer[]; error?: string };
			if (!res.ok || !body.servers) throw new Error(body.error || "Could not save");
			setServers(body.servers);
		} catch (err) { setError(err instanceof Error ? err.message : "Could not save"); }
	}, [chatId, servers]);

	if (!servers || servers.length === 0) return null;
	const on = servers.filter((s) => s.enabled);
	const label = on.length === 0 ? "sources" : on.length === 1 ? on[0]!.label : `${on.length} sources`;
	return (
		<div ref={containerRef} className="relative flex items-center" data-testid="sources-control">
			<Hint label="Extra sources for this lesson (MCP servers)" side="bottom">
				<ModelPickerPill aria-expanded={open} onClick={() => { setOpen((o) => !o); setError(null); }}>{label}</ModelPickerPill>
			</Hint>
			{open && (
				<MenuShell anchorRef={containerRef} testid="sources-menu" preferredSide="up"
					onClose={() => { setOpen(false); return "closed"; }}
					menuClass="flex w-64 flex-col rounded-xl border bg-card p-2 text-xs shadow-xl">
					<div className="px-1.5 pb-1.5 text-muted-foreground">Sources for this lesson only. Research and teaching use them alongside the web.</div>
					{servers.map((server) => (
						<label key={server.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 hover:bg-accent">
							<input type="checkbox" checked={server.enabled} onChange={() => { void toggle(server.id); }} />
							<span>{server.label}</span>
						</label>
					))}
					{error && <div className="px-1.5 pt-1 text-destructive">{error}</div>}
				</MenuShell>
			)}
		</div>
	);
}
