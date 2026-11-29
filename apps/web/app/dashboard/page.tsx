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
  const [conv, setConv] = useState<any[]>([]);
  const [prio, setPrio] = useState<any[]>([]);
  useEffect(() => {
    api("/dashboard").then((r) => (r.ok ? setD(r.data) : setErr(errText(r))));
    api("/analytics/conversion").then((r) => r.ok && setConv(r.data.stages));
    api("/analytics/lead-priority").then((r) => r.ok && setPrio(r.data.data));
  }, []);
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
        {f && <Tile label="Open pipeline" value={`$${Number(f.open_total).toLocaleString()}`} />}
        {f && <Tile label="Weighted forecast" value={`$${Number(f.weighted_total).toLocaleString()}`} />}
        {f && <Tile label="Win rate" value={f.win_rate == null ? "n/a" : `${Math.round(f.win_rate * 100)}%`} />}
      </div>
      {d.pipeline && (d.pipeline.length === 0 ? <p className="mt-4">No opportunities yet.</p> : (
        <table className="mt-6 w-full text-left text-sm"><caption className="mb-1 text-left font-semibold">Pipeline by stage</caption>
          <thead><tr><th className="border-b p-2">Stage</th><th className="border-b p-2">Deals</th><th className="border-b p-2">Value</th></tr></thead>
          <tbody>{d.pipeline.map((s: any) => <tr key={s.stage}><td className="border-b p-2">{s.stage}</td><td className="border-b p-2">{s.count}</td><td className="border-b p-2">${s.amount.toLocaleString()}</td></tr>)}</tbody></table>
      ))}
      {conv.length > 0 && (
        <table className="mt-6 w-full text-left text-sm"><caption className="mb-1 text-left font-semibold">Stage conversion</caption>
          <thead><tr><th className="border-b p-2">Stage</th><th className="border-b p-2">Advanced</th><th className="border-b p-2">Lost</th><th className="border-b p-2">Rate</th></tr></thead>
          <tbody>{conv.map((s: any) => <tr key={s.stage}><td className="border-b p-2">{s.stage}</td><td className="border-b p-2">{s.advanced}</td><td className="border-b p-2">{s.lost}</td><td className="border-b p-2">{s.conversion == null ? "n/a" : `${Math.round(s.conversion * 100)}%`}</td></tr>)}</tbody></table>
      )}
      {prio.length > 0 && (
        <table className="mt-6 w-full text-left text-sm"><caption className="mb-1 text-left font-semibold">Lead priority (top {Math.min(5, prio.length)})</caption>
          <tbody>{prio.slice(0, 5).map((l: any) => <tr key={l.id}><td className="border-b p-2">{l.name}</td><td className="border-b p-2">{l.priority}</td><td className="border-b p-2 text-xs">{Object.entries(l.explain).map(([k, v]) => `${k}=${v}`).join(", ")}</td></tr>)}</tbody></table>
      )}
      {f && <p className="mt-3 text-xs text-slate-600">Assumptions: {f.assumptions}</p>}
    </>
  );
}
