"use client";
import { useEffect, useState } from "react";
import { api, errText } from "../lib";
import Shell from "../Shell";

export default function Dashboard() {
  return <Shell title="Dashboard">{() => <Stats />}</Shell>;
}
const Tile = ({ label, value }: { label: string; value: string | number }) => (
  <div className="rounded border bg-white p-3"><div className="text-xs text-slate-600">{label}</div><div className="text-xl font-semibold">{value}</div></div>
);
function Stats() {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api("/dashboard").then((r) => (r.ok ? setD(r.data) : setErr(errText(r)))); }, []);
  if (err) return <p role="alert" className="text-red-700">{err}</p>;
  if (!d) return <p role="status">Loading…</p>;
  const f = d.forecast;
  return (
    <>
      <p className="mb-3 text-sm" data-testid="dash-role">Signed in as role <b>{d.role}</b></p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {d.leads && <Tile label="Leads" value={d.leads.total} />}
        {d.contacts != null && <Tile label="Contacts" value={d.contacts} />}
        {d.companies != null && <Tile label="Companies" value={d.companies} />}
        {d.openTasks != null && <Tile label="Open tasks" value={d.openTasks} />}
        {f && <Tile label="Open pipeline" value={`$${f.open_total.toLocaleString()}`} />}
        {f && <Tile label="Weighted forecast" value={`$${f.weighted_total.toLocaleString()}`} />}
        {f && <Tile label="Win rate" value={f.win_rate == null ? "n/a" : `${Math.round(f.win_rate * 100)}%`} />}
      </div>
      {d.pipeline && (d.pipeline.length === 0 ? <p className="mt-4">No opportunities yet.</p> : (
        <table className="mt-6 w-full text-left text-sm"><caption className="mb-1 text-left font-semibold">Pipeline by stage</caption>
          <thead><tr><th className="border-b p-2">Stage</th><th className="border-b p-2">Deals</th><th className="border-b p-2">Value</th></tr></thead>
          <tbody>{d.pipeline.map((s: any) => <tr key={s.stage}><td className="border-b p-2">{s.stage}</td><td className="border-b p-2">{s.count}</td><td className="border-b p-2">${s.amount.toLocaleString()}</td></tr>)}</tbody></table>
      ))}
      {f && <p className="mt-3 text-xs text-slate-600">Assumptions: {f.assumptions}</p>}
    </>
  );
}
