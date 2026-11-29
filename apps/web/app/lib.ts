// Vercel Services exposes the API at the same origin under /api. Docker/local
// builds continue to provide an absolute NEXT_PUBLIC_API_URL.
export const API = process.env.NEXT_PUBLIC_API_URL ?? "";
export type Res<T = any> = { ok: boolean; status: number; data: T };

const store = () => (typeof window === "undefined" ? null : window.sessionStorage);

async function raw(path: string, init: RequestInit, token: string | null) {
  return fetch(`${API}/api/v1${path}`, { ...init, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) } });
}
// Calls the API with the stored access token; on 401 tries one refresh-token rotation, then retries.
export async function api<T = any>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<Res<T>> {
  const s = store();
  const opts: RequestInit = { ...init, body: init.json !== undefined ? JSON.stringify(init.json) : init.body };
  let r = await raw(path, opts, s?.getItem("cs_access") ?? null);
  if (r.status === 401 && s?.getItem("cs_refresh")) {
    const rr = await raw("/auth/refresh", { method: "POST", body: JSON.stringify({ refreshToken: s.getItem("cs_refresh") }) }, null);
    if (rr.ok) {
      const d = await rr.json();
      s.setItem("cs_access", d.accessToken); s.setItem("cs_refresh", d.refreshToken);
      r = await raw(path, opts, d.accessToken);
    }
  }
  const text = r.status === 204 ? "" : await r.text();
  return { ok: r.ok, status: r.status, data: text ? JSON.parse(text) : (null as T) };
}
export const errText = (r: Res) => (r.data?.error?.code ? String(r.data.error.code).replace(/_/g, " ") : `error ${r.status}`);

export const NAV: { href: string; label: string; roles: string[] }[] = [
  { href: "/dashboard", label: "Dashboard", roles: ["SALES_REP", "SALES_MANAGER", "MARKETING", "SUPPORT", "ADMIN"] },
  { href: "/leads", label: "Leads", roles: ["SALES_REP", "SALES_MANAGER", "MARKETING", "ADMIN"] },
  { href: "/contacts", label: "Contacts", roles: ["SALES_REP", "SALES_MANAGER", "MARKETING", "SUPPORT", "ADMIN"] },
  { href: "/companies", label: "Companies", roles: ["SALES_REP", "SALES_MANAGER", "MARKETING", "SUPPORT", "ADMIN"] },
  { href: "/pipeline", label: "Pipeline", roles: ["SALES_REP", "SALES_MANAGER", "ADMIN"] },
  { href: "/import", label: "Import", roles: ["SALES_REP", "SALES_MANAGER", "MARKETING", "ADMIN"] },
  { href: "/automation", label: "Automation", roles: ["SALES_MANAGER", "ADMIN"] },
];
