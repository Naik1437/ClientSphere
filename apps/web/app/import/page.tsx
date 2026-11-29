"use client";
import { useState, type FormEvent } from "react";
import { api, errText } from "../lib";
import Shell from "../Shell";

export default function Import() {
  return <Shell title="Import">{() => <Wizard />}</Shell>;
}
function Wizard() {
  const [entity, setEntity] = useState<"leads" | "contacts">("leads");
  const [csv, setCsv] = useState("name,email,phone,source\n");
  const [pv, setPv] = useState<any>(null);
  const [done, setDone] = useState<any>(null);
  const [err, setErr] = useState("");
  const [key] = useState(() => crypto.randomUUID()); // one key per wizard session = retry-safe commit

  async function preview(e: FormEvent) {
    e.preventDefault(); setDone(null);
    const r = await api("/imports/preview", { method: "POST", json: { entity, csv } });
    if (!r.ok) { setErr(r.status === 422 ? "CSV rejected: check headers and size" : errText(r)); setPv(null); } else { setErr(""); setPv(r.data); }
  }
  async function commit() {
    const r = await api("/imports/commit", { method: "POST", json: { entity, csv, idempotencyKey: key } });
    if (!r.ok) setErr(errText(r)); else { setErr(""); setDone(r.data); }
  }
  return (
    <>
      <form onSubmit={preview} className="space-y-2">
        <label className="block text-sm">Type <select value={entity} onChange={(e) => setEntity(e.target.value as any)} className="ml-2 rounded border p-1"><option value="leads">Leads (name,email,phone,source,company)</option><option value="contacts">Contacts (firstName,lastName,email,phone,title)</option></select></label>
        <label className="block text-sm">CSV <textarea value={csv} onChange={(e) => setCsv(e.target.value)} rows={8} className="mt-1 w-full rounded border p-2 font-mono text-xs" /></label>
        <button className="rounded bg-slate-900 px-3 py-1 text-white">Preview</button>
      </form>
      {err && <p role="alert" className="mt-2 text-sm text-red-700">{err}</p>}
      {pv && (
        <section className="mt-4" aria-label="Preview">
          <p className="text-sm">Rows: {pv.total} · {Object.entries(pv.counts).map(([k, v]) => `${k}: ${v}`).join(" · ")}</p>
          <ul className="my-2 max-h-48 overflow-auto text-xs">{pv.rows.filter((r: any) => r.status !== "valid").map((r: any) => <li key={r.row}>Row {r.row}: {r.status} {r.errors.join(", ")}</li>)}</ul>
          {!done && <button onClick={commit} className="rounded bg-emerald-700 px-3 py-1 text-white">Confirm import</button>}
        </section>
      )}
      {done && <p role="status" className="mt-3 text-sm">Imported {done.created}, duplicates skipped {done.duplicates}, invalid {done.invalid}{done.replayed ? " (already processed)" : ""}.</p>}
    </>
  );
}
