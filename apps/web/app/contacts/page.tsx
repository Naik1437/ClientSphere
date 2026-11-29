"use client";
import EntityPage from "../EntityPage";

export default function Contacts() {
  return <EntityPage title="Contacts" path="/contacts" headers={["Name", "Email", "Phone", "Companies"]}
    columns={(r) => [`${r.firstName} ${r.lastName}`, r.email ?? "", r.phone ?? "(hidden/none)", (r.companies ?? []).map((c: any) => c.company.name).join(", ")]}
    writeRoles={["SALES_REP", "SALES_MANAGER", "MARKETING", "ADMIN"]}
    fields={[{ name: "firstName", label: "First name", required: true }, { name: "lastName", label: "Last name", required: true }, { name: "email", label: "Email", type: "email" }, { name: "title", label: "Title" }]} />;
}
