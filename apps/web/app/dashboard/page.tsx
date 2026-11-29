"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4006";
type Me = { sub: string; org: string; role: string };

export default function Dashboard() {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<"loading" | "error" | "ok">("loading");

  useEffect(() => {
    const t = sessionStorage.getItem("cs_access");
    if (!t) { router.replace("/login"); return; }
    fetch(`${API}/api/v1/me`, { headers: { authorization: `Bearer ${t}` } })
      .then(async (r) => { if (!r.ok) throw new Error(); setMe((await r.json()).user); setState("ok"); })
      .catch(() => setState("error"));
  }, [router]);

  return (
    <main className="mx-auto max-w-2xl p-6">
      <h1 className="mb-4 text-2xl font-semibold">Dashboard</h1>
      {state === "loading" && <p>Loading…</p>}
      {state === "error" && <p role="alert" className="text-red-700">Session invalid. <a className="underline" href="/login">Sign in</a></p>}
      {me && <p data-testid="role">Signed in as role <b>{me.role}</b></p>}
    </main>
  );
}
