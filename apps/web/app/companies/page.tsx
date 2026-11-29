"use client";
import EntityPage from "../EntityPage";

export default function Companies() {
  return <EntityPage title="Companies" path="/companies" headers={["Name", "Industry", "Contacts"]}
    columns={(r) => [r.name, r.industry ?? "", String((r.contacts ?? []).length)]}
    writeRoles={["SALES_REP", "SALES_MANAGER", "ADMIN"]}
    fields={[{ name: "name", label: "Name", required: true }, { name: "domain", label: "Domain" }, { name: "industry", label: "Industry" }]} />;
}
