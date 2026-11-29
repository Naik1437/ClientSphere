"use client";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api, errText } from "./lib";
import Shell from "./Shell";

type Field = { name: string; label: string; type?: "text" | "email" | "number"; required?: boolean };
type Props = { extra?: (reload: () => void) => React.ReactNode; title: string; path: string; fields: Field[]; columns: (r: any) => string[]; headers: string[]; writeRoles: string[] };

// Generic list + create + delete page backed by the real API. States: loading / empty / error / validation.
export default function EntityPage(p: Props) {
  return <Shell title={p.title}>{(role) => <Inner {...p} canWrite={p.writeRoles.includes(role)} />}</Shell>;
}

function Inner({ title, path, fields, columns, headers, canWrite, extra }: Props & { canWrite: boolean }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [q, setQ] = useState("");
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    const r = await api(`${path}?limit=50${q ? `&q=${encodeURIComponent(q)}` : ""}`);
    if (!r.ok) { setErr(errText(r)); setRows([]); } else { setErr(""); setRows(r.data.data); }
  }, [path, q]);
  useEffect(() => { load(); }, [load]);

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget); const json: Record<string, unknown> = {};
    for (const fl of fields) { const v = String(f.get(fl.name) ?? "").trim(); if (v) json[fl.name] = fl.type === "number" ? Number(v) : v; }
    const r = await api(path, { method: "POST", json });
    if (!r.ok) { setErr(r.status === 409 ? "Duplicate: a record with this email/name already exists" : errText(r)); return; }
    (e.target as HTMLFormElement).reset(); setErr(""); load();
  }
  async function del(id: string) { const r = await api(`${path}/${id}`, { method: "DELETE" }); if (!r.ok) setErr(errText(r)); else load(); }

  return (
    <>
      <label className="mb-3 block text-sm">Search <input value={q} onChange={(e) => setQ(e.target.value)} className="ml-2 rounded border p-1" /></label>
      {err && <p role="alert" className="mb-2 text-sm text-red-700">{err}</p>}
      {rows === null ? <p role="status">Loading…</p> : rows.length === 0 ? <p>No {title.toLowerCase()} yet.</p> : (
        <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead><tr>{headers.map((h) => <th key={h} className="border-b p-2">{h}</th>)}<th /></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.id}>{columns(r).map((c, i) => <td key={i} className="border-b p-2">{c}</td>)}
            <td className="border-b p-2">{canWrite && <button onClick={() => del(r.id)} className="text-red-700 underline" aria-label={`Delete ${r.id}`}>Delete</button>}</td></tr>)}</tbody>
        </table></div>
      )}
      {canWrite && extra?.(load)}
      {canWrite && (
        <form onSubmit={add} className="mt-6 grid gap-2 sm:grid-cols-3" aria-label={`New ${title}`}>
          {fields.map((f) => (
            <label key={f.name} className="text-sm">{f.label}
              <input name={f.name} type={f.type ?? "text"} required={f.required} className="mt-1 w-full rounded border p-1" />
            </label>
          ))}
          <button className="self-end rounded bg-slate-900 p-2 text-white">Add</button>
        </form>
      )}
    </>
  );
}
