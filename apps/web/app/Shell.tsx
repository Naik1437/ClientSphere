"use client";
import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { api, NAV } from "./lib";

// Auth guard + role-aware navigation. Server still enforces every permission; this only hides links.
export default function Shell({ title, children }: { title: string; children: (role: string) => ReactNode }) {
  const router = useRouter();
  const [role, setRole] = useState<string | null>(null);
  useEffect(() => {
    if (!sessionStorage.getItem("cs_access")) { router.replace("/login"); return; }
    api("/me").then((r) => (r.ok ? setRole(r.data.user.role) : router.replace("/login")));
  }, [router]);
  if (!role) return <p className="p-6" role="status">Loading…</p>;
  const logout = async () => {
    await api("/auth/logout", { method: "POST", json: { refreshToken: sessionStorage.getItem("cs_refresh") ?? "" } });
    sessionStorage.clear(); router.replace("/login");
  };
  return (
    <div>
      <header className="flex flex-wrap items-center gap-4 border-b bg-white px-6 py-3">
        <b>ClientSphere</b>
        <nav aria-label="Main" className="flex flex-wrap gap-3 text-sm">
          {NAV.filter((n) => n.roles.includes(role)).map((n) => <a key={n.href} href={n.href} className="underline-offset-2 hover:underline">{n.label}</a>)}
        </nav>
        <span className="ml-auto text-xs text-slate-600" data-testid="role">{role}</span>
        <button onClick={logout} className="text-sm underline">Sign out</button>
      </header>
      <main className="mx-auto max-w-5xl p-6">
        <h1 className="mb-4 text-2xl font-semibold">{title}</h1>
        {children(role)}
      </main>
    </div>
  );
}
