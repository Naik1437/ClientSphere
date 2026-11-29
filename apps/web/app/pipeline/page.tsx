"use client";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, errText } from "../lib";
import Shell from "../Shell";

export default function Pipeline() {
  return <Shell title="Pipeline">{(role) => <Board canWrite={["SALES_REP", "SALES_MANAGER", "ADMIN"].includes(role)} />}</Shell>;
}

function Board({ canWrite }: { canWrite: boolean }) {
  const [stages, setStages] = useState<any[]>([]);
  const [opps, setOpps] = useState<any[] | null>(null);
  const [sel, setSel] = useState<any | null>(null);
  const [timeline, setTimeline] = useState<any[]>([]);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    const [p, o] = await Promise.all([api("/pipelines"), api("/opportunities?limit=100")]);
    if (!p.ok || !o.ok) { setErr(errText(p.ok ? o : p)); setOpps([]); return; }
    setStages(p.data.data[0]?.stages ?? []); setOpps(o.data.data); setErr("");
  }, []);
  useEffect(() => { load(); }, [load]);

  async function move(o: any, stageId: string) {
    const r = await api(`/opportunities/${o.id}/move`, { method: "POST", json: { stageId, revision: o.revision } });
    setErr(r.ok ? "" : r.status === 409 ? `Move not allowed (${errText(r)})` : errText(r)); load();
  }
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = new FormData(e.currentTarget);
    const r = await api("/opportunities", { method: "POST", json: { title: f.get("title"), amount: Number(f.get("amount") || 0) } });
    if (!r.ok) setErr(errText(r)); else { (e.target as HTMLFormElement).reset(); load(); }
  }
  async function open(o: any) { setSel(o); const r = await api(`/timeline/opportunities/${o.id}`); setTimeline(r.ok ? r.data.data : []); }
  async function note(e: FormEvent<HTMLFormElement>) {
    e.preventDefault(); const f = new FormData(e.currentTarget);
    const r = await api("/activities", { method: "POST", json: { type: f.get("type"), subject: f.get("subject"), opportunityId: sel.id } });
    if (r.ok) { (e.target as HTMLFormElement).reset(); open(sel); } else setErr(errText(r));
  }
  if (opps === null) return <p role="status">Loading…</p>;
  const idx = (o: any) => stages.findIndex((s) => s.id === o.stageId);
  return (
    <>
      {err && <p role="alert" className="mb-2 text-sm text-red-700">{err}</p>}
      {opps.length === 0 && <p>No opportunities yet.</p>}
      <div className="grid gap-3 md:grid-cols-3 lg:grid-cols-6">
        {stages.map((s, si) => (
          <section key={s.id} aria-label={s.name} className="rounded border bg-white p-2">
            <h2 className="mb-2 text-sm font-semibold">{s.name} <span className="text-slate-500">({opps.filter((o) => o.stageId === s.id).length})</span></h2>
            {opps.filter((o) => o.stageId === s.id).map((o) => (
              <article key={o.id} className="mb-2 rounded border p-2 text-sm">
                <button className="text-left font-medium underline" onClick={() => open(o)}>{o.title}</button>
                <div>${Number(o.amount).toLocaleString()}</div>
                {canWrite && !s.isWon && !s.isLost && (
                  <div className="mt-1 flex gap-2 text-xs">
                    {si > 0 && <button onClick={() => move(o, stages[idx(o) - 1].id)} aria-label={`Move ${o.title} back`}>◀</button>}
                    {si < stages.length - 2 && <button onClick={() => move(o, stages[idx(o) + 1].id)} aria-label={`Move ${o.title} forward`}>▶</button>}
                    <button onClick={() => move(o, stages.find((x) => x.isLost).id)} className="text-red-700">Lost</button>
                  </div>
                )}
              </article>
            ))}
          </section>
        ))}
      </div>
      {canWrite && (
        <form onSubmit={create} className="mt-6 flex flex-wrap gap-2" aria-label="New opportunity">
          <input name="title" required placeholder="Title" aria-label="Title" className="rounded border p-1" />
          <input name="amount" type="number" min="0" placeholder="Amount" aria-label="Amount" className="rounded border p-1" />
          <button className="rounded bg-slate-900 px-3 text-white">Add opportunity</button>
        </form>
      )}
      {sel && (
        <section className="mt-6 rounded border bg-white p-4" aria-label="Opportunity detail">
          <h2 className="font-semibold">{sel.title} — {stages.find((s) => s.id === sel.stageId)?.name}</h2>
          <p className="text-sm text-slate-600">Team members: {sel.members?.length ?? 0}</p>
          {canWrite && (
            <form onSubmit={note} className="my-3 flex gap-2">
              <select name="type" aria-label="Type" className="rounded border p-1"><option>NOTE</option><option>CALL</option><option>EMAIL</option><option>FOLLOWUP</option></select>
              <input name="subject" required placeholder="Subject" aria-label="Subject" className="flex-1 rounded border p-1" />
              <button className="rounded bg-slate-900 px-3 text-white">Log</button>
            </form>
          )}
          <ul className="text-sm">{timeline.length === 0 ? <li>No activity yet.</li> : timeline.map((t) => <li key={t.id} className="border-t py-1">[{t.kind}] {t.subject ?? t.title} <span className="text-slate-500">{new Date(t.at).toLocaleString()}</span></li>)}</ul>
        </section>
      )}
    </>
  );
}
