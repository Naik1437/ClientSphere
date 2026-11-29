"use client";
import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4006";

export default function Login() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true); setError("");
    const f = new FormData(e.currentTarget);
    try {
      const r = await fetch(`${API}/api/v1/auth/login`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ org: f.get("org"), email: f.get("email"), password: f.get("password") }),
      });
      if (!r.ok) { setError(r.status === 401 ? "Invalid credentials" : "Sign-in failed"); return; }
      const d = await r.json();
      sessionStorage.setItem("cs_access", d.accessToken);
      sessionStorage.setItem("cs_refresh", d.refreshToken);
      router.push("/dashboard");
    } catch { setError("API unreachable"); } finally { setBusy(false); }
  }

  return (
    <main className="mx-auto max-w-sm p-6 pt-24">
      <h1 className="mb-6 text-2xl font-semibold">ClientSphere</h1>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {(["org", "email", "password"] as const).map((n) => (
          <label key={n} className="block text-sm font-medium capitalize">{n}
            <input name={n} type={n === "password" ? "password" : n === "email" ? "email" : "text"} required
              className="mt-1 w-full rounded border border-slate-300 p-2" />
          </label>
        ))}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <button disabled={busy} className="w-full rounded bg-slate-900 p-2 text-white disabled:opacity-50">
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
