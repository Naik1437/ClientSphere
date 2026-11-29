"use client";
import EntityPage from "../EntityPage";

export default function Leads() {
  return <EntityPage title="Leads" path="/leads" headers={["Name", "Email", "Source", "Status", "Score"]}
    columns={(r) => [r.name, r.email ?? "", r.source ?? "", r.status, r.score == null ? "—" : String(r.score)]}
    writeRoles={["SALES_REP", "SALES_MANAGER", "MARKETING", "ADMIN"]}
    fields={[{ name: "name", label: "Name", required: true }, { name: "email", label: "Email", type: "email" }, { name: "phone", label: "Phone" }, { name: "source", label: "Source (web/referral/event)" }, { name: "company", label: "Company" }, { name: "engagement", label: "Engagement 0-10", type: "number" }]} />;
}
