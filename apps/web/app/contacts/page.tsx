"use client";
import { useState, type FormEvent } from "react";
import EntityPage from "../EntityPage";
import { api, errText } from "../lib";

function LinkForm({ reload }: { reload: () => void }) {
  const [msg, setMsg] = useState("");
  async function link(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const un = f.get("mode") === "unlink";
    const [cs, cos] = await Promise.all([
      api(`/contacts?q=${encodeURIComponent(String(f.get("contact")))}&limit=1`),
      api(`/companies?q=${encodeURIComponent(String(f.get("company")))}&limit=1`),
    ]);
    const c = cs.data?.data?.[0], co = cos.data?.data?.[0];
    if (!c || !co) { setMsg("Contact or company not found"); return; }
    const r = un
      ? await api(`/contacts/${c.id}/companies/${co.id}`, { method: "DELETE" })
      : await api(`/contacts/${c.id}/companies`, { method: "POST", json: { companyId: co.id } });
    setMsg(r.ok ? (un ? "Unlinked" : "Linked") : r.status === 409 ? "Already linked" : errText(r));
    reload();
  }
  return (
    <form onSubmit={link} className="mt-6 flex flex-wrap items-end gap-2" aria-label="Link contact to company">
      <label className="text-sm">Contact (name/email)<input name="contact" required className="mt-1 block rounded border p-1" /></label>
      <label className="text-sm">Company name<input name="company" required className="mt-1 block rounded border p-1" /></label>
      <select name="mode" aria-label="Action" className="rounded border p-1"><option value="link">Link</option><option value="unlink">Unlink</option></select>
      <button className="rounded bg-slate-900 px-3 py-1 text-white">Apply</button>
      {msg && <span role="status" className="text-sm">{msg}</span>}
    </form>
  );
}

export default function Contacts() {
  return <EntityPage title="Contacts" path="/contacts" headers={["Name", "Email", "Phone", "Companies"]}
    columns={(r) => [`${r.firstName} ${r.lastName}`, r.email ?? "", r.phone ?? "(hidden/none)", (r.companies ?? []).map((c: any) => c.company.name).join(", ")]}
    writeRoles={["SALES_REP", "SALES_MANAGER", "MARKETING", "ADMIN"]} extra={(reload) => <LinkForm reload={reload} />}
    fields={[{ name: "firstName", label: "First name", required: true }, { name: "lastName", label: "Last name", required: true }, { name: "email", label: "Email", type: "email" }, { name: "title", label: "Title" }]} />;
}
