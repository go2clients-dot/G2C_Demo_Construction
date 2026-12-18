import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "../auth";
import { Button, Card, Dialog, ErrorNotice, Input } from "../components/ui";
import { api } from "../lib/api";

type Account = { id: string; displayName: string; email: string; isActive: boolean | number };
type Editor = { mode: "create" } | { mode: "edit" | "password"; account: Account };

export function OwnerAccountsSection() {
  const { user } = useAuth();
  const [accounts, setAccounts] = useState<Account[]>();
  const [editor, setEditor] = useState<Editor>();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const authorized = user?.role === "SUPER_ADMIN";

  useEffect(() => {
    if (!authorized) return;
    const controller = new AbortController();
    void api<{ items: Account[] }>("/admin/users?scope=owners", { signal: controller.signal })
      .then(result => setAccounts(result.items))
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not load Owners.");
      });
    return () => controller.abort();
  }, [authorized, revision]);

  if (!authorized) return null;

  function open(next: Editor) {
    setName(next.mode === "create" ? "" : next.account.displayName);
    setEmail("");
    setPassword("");
    setError("");
    setNotice("");
    setEditor(next);
  }

  async function change(action: () => Promise<unknown>, message: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
      setEditor(undefined);
      setPassword("");
      setNotice(message);
      setRevision(previous => previous + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not save the change.");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!editor) return;
    if (editor.mode === "create") {
      void change(() => api("/admin/users", { method: "POST",
        body: JSON.stringify({ fullName: name, email, password, role: "OWNER", mustChangePassword: false }) }),
      "Owner created.");
    } else if (editor.mode === "edit") {
      void change(() => api(`/admin/users/${editor.account.id}`, { method: "PATCH", body: JSON.stringify({ displayName: name }) }),
        "Owner updated.");
    } else {
      void change(() => api(`/admin/users/${editor.account.id}/reset-password`, { method: "POST",
        body: JSON.stringify({ temporaryPassword: password, isPermanent: false }) }), "Temporary password updated.");
    }
  }

  return <Card className="space-y-4 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold text-slate-900">Owners</h2>
      <Button type="button" disabled={busy} onClick={() => open({ mode: "create" })}>Add Owner</Button>
    </div>
    {error && !editor && <ErrorNotice message={error} />}
    {notice && <p role="status" className="text-sm text-emerald-800">{notice}</p>}
    {!accounts ? <p className="text-sm text-slate-600">{error ? "Owners are unavailable." : "Loading Owners…"}</p> :
      accounts.length === 0 ? <p className="text-sm text-slate-600">No Owners yet.</p> :
      <ul className="divide-y divide-slate-100">
        {accounts.map(account => <li key={account.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div className="min-w-0 break-words text-sm">
            <p className="font-semibold text-slate-900">{account.displayName}</p>
            <p className="text-slate-600">{account.email} · {account.isActive ? "Active" : "Inactive"}</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => open({ mode: "edit", account })}>Edit</Button>
            <Button type="button" variant="secondary" disabled={busy || !account.isActive}
              onClick={() => open({ mode: "password", account })}>Reset Password</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => void change(
              () => api(`/admin/users/${account.id}/disable`, { method: "POST", body: JSON.stringify({ disabled: Boolean(account.isActive) }) }),
              account.isActive ? "Owner deactivated." : "Owner reactivated.",
            )}>{account.isActive ? "Deactivate" : "Reactivate"}</Button>
          </div>
        </li>)}
      </ul>}
    <Dialog open={Boolean(editor)} title={editor?.mode === "create" ? "Add Owner" : editor?.mode === "edit" ? "Edit Owner" : "Reset Owner Password"}
      onClose={() => { if (!busy) { setEditor(undefined); setPassword(""); setError(""); } }} className="max-w-md">
      <form className="space-y-4" onSubmit={submit}>
        {error && <ErrorNotice message={error} />}
        {editor?.mode !== "password" && <label className="grid gap-1.5 text-sm font-medium">Name
          <Input required minLength={2} maxLength={120} disabled={busy} value={name} onChange={event => setName(event.target.value)} />
        </label>}
        {editor?.mode === "create" && <label className="grid gap-1.5 text-sm font-medium">Email
          <Input required type="email" maxLength={254} disabled={busy} value={email} onChange={event => setEmail(event.target.value)} />
        </label>}
        {editor?.mode !== "edit" && <label className="grid gap-1.5 text-sm font-medium">{editor?.mode === "create" ? "Permanent password" : "Temporary password"}
          <Input required type="password" autoComplete="new-password" minLength={8} maxLength={128}
            disabled={busy} value={password} onChange={event => setPassword(event.target.value)} />
        </label>}
        <div className="flex justify-end">
          <Button type="submit" disabled={busy}>Save</Button>
        </div>
      </form>
    </Dialog>
  </Card>;
}
