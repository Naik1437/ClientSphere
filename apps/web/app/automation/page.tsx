"use client";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, errText } from "../lib";
import Shell from "../Shell";

export default function Automation() {
  return <Shell title="Automation">{() => <Rules />}</Shell>;
}
function Rules() {
  const [rules, setRules] = useState<any[] | null>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([api("/automation/rules"), api("/automation/runs")]);
    if (!a.ok) { setErr(errText(a)); setRules([]); return; }
    setRules(a.data.data); setRuns(b.ok ? b.data.data : []); setErr("");
  }, []);
  useEffect(() => { load(); }, [load]);
  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = new FormData(e.currentTarget);
    const r = await api("/automation/rules", { method: "POST", json: { name: f.get("name"), trigger: "opportunity.stage_changed", conditions: [{ field: "stage", op: "eq", value: f.get("stage") }], action: { type: "create_task", title: f.get("title") }, delayMs: Number(f.get("delay") || 0) * 1000 } });
    if (!r.ok) setErr(errText(r)); else { (e.target as HTMLFormElement).reset(); load(); }
  }
  const toggle = async (r: any) => { await api(`/automation/rules/${r.id}`, { method: "PATCH", json: { enabled: !r.enabled } }); load(); };
  const retry = async (id: string) => { const r = await api(`/automation/runs/${id}/retry`, { method: "POST" }); setErr(r.ok ? "" : errText(r)); load(); };
  if (rules === null) return <p role="status">Loading…</p>;
  return (
    <>
      {err && <p role="alert" className="mb-2 text-sm text-red-700">{err}</p>}
      <form onSubmit={add} className="mb-6 grid gap-2 sm:grid-cols-5" aria-label="New rule">
        <input name="name" required placeholder="Rule name" aria-label="Rule name" className="rounded border p-1" />
        <input name="stage" required placeholder="When stage = (e.g. Proposal)" aria-label="Stage" className="rounded border p-1" />
        <input name="title" required placeholder="Create task titled" aria-label="Task title" className="rounded border p-1" />
        <input name="delay" type="number" min="0" placeholder="Delay (s)" aria-label="Delay seconds" className="rounded border p-1" />
        <button className="rounded bg-slate-900 text-white">Add rule</button>
      </form>
      {rules.length === 0 ? <p>No rules yet.</p> : <ul className="mb-6 text-sm">{rules.map((r) => <li key={r.id} className="flex gap-3 border-b py-1"><span className="flex-1">{r.name} — {r.trigger} → {r.action.type} (delay {r.delayMs / 1000}s)</span><button onClick={() => toggle(r)} className="underline">{r.enabled ? "Disable" : "Enable"}</button></li>)}</ul>}
      <h2 className="mb-2 font-semibold">Recent runs</h2>
      <ul className="text-sm">{runs.slice(0, 20).map((r) => <li key={r.id} className="border-b py-1">{r.status} (depth {r.depth}) {r.error && <span className="text-red-700">{r.error}</span>} {r.status === "FAILED" && <button onClick={() => retry(r.id)} className="underline">Retry</button>}</li>)}</ul>
    </>
  );
}
