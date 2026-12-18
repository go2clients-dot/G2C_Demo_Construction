import { ShieldCheck } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Navigate } from "react-router-dom";
import { useAuth } from "../auth";
import { Button, Card, ErrorNotice, Input } from "../components/ui";

export function SuperAdminLoginPage() {
  const { user, loginSuperAdmin } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  if (user?.role === "SUPER_ADMIN") return <Navigate to="/dashboard" replace />;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      await loginSuperAdmin(email.trim(), password);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Sign in failed. Please try again.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-gradient-to-b from-blue-50 via-slate-50 to-white px-4 py-8">
      <Card className="w-full max-w-sm border border-blue-100 bg-white p-6 shadow-xl shadow-blue-950/5 sm:p-8">
        <div className="mb-6">
          <div className="mb-4 grid size-11 place-items-center rounded-xl bg-blue-50 text-blue-700" aria-hidden>
            <ShieldCheck size={23} />
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Super Admin Login</h1>
        </div>

        <form className="space-y-4" onSubmit={submit} aria-busy={busy}>
          {error && <ErrorNotice message={error} />}
          <label className="grid gap-1.5 text-sm font-medium text-slate-700">
            Email address
            <Input type="email" autoComplete="username" value={email} onChange={event => setEmail(event.target.value)}
              maxLength={254} required disabled={busy} />
          </label>
          <label className="grid gap-1.5 text-sm font-medium text-slate-700">
            Password
            <Input type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)}
              maxLength={128} required disabled={busy} />
          </label>
          <Button type="submit" className="mt-2 w-full" disabled={busy}>
            {busy ? "Signing in…" : "Sign In"}
          </Button>
        </form>
      </Card>
    </main>
  );
}
