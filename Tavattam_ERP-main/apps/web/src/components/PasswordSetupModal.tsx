import { useEffect, useState, type FormEvent } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Lock,
  Mail,
  RefreshCw,
  Shield,
  ShieldAlert,
  Sparkles,
  User,
  X,
} from "lucide-react";
import { Badge, Button, Card, Input } from "./ui";
import { api } from "../lib/api";

export interface PasswordSetupModalUser {
  id: string;
  userId?: string;
  clientId?: string;
  employeeId?: string;
  email: string;
  fullName?: string;
  displayName?: string;
  role?: string;
  setupToken?: string;
  setupUrl?: string;
}

interface PasswordSetupModalProps {
  open: boolean;
  user: PasswordSetupModalUser | null;
  title?: string;
  subtitle?: string;
  onClose: () => void;
  onSuccess?: (message: string) => void;
}

function generateRandomSecurePassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789!@#$%&*";
  let pwd = "Tav#";
  for (let i = 0; i < 10; i++) {
    pwd += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return pwd;
}

export function PasswordSetupModal({
  open,
  user,
  title = "Password Setup & Reset",
  subtitle = "Initiate secure one-time setup link or establish credentials for this account.",
  onClose,
  onSuccess,
}: PasswordSetupModalProps) {
  const [activeTab, setActiveTab] = useState<"link" | "manual">("link");
  const [setupToken, setSetupToken] = useState<string>("");
  const [setupUrl, setSetupUrl] = useState<string>("");
  const [loadingToken, setLoadingToken] = useState(false);

  // Manual password state
  const [manualPassword, setManualPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(true);
  const [submittingPassword, setSubmittingPassword] = useState(false);

  // Notice & error states
  const [copiedLink, setCopiedLink] = useState(false);
  const [copiedCreds, setCopiedCreds] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  const targetId = user?.userId || user?.id || user?.clientId || user?.employeeId || "";
  const targetEmail = user?.email || "";
  const targetName = user?.fullName || user?.displayName || "User";

  // Initialize or fetch setup token when modal opens
  useEffect(() => {
    if (!open || !user) {
      setSetupToken("");
      setSetupUrl("");
      setManualPassword("");
      setErrorMsg("");
      setSuccessMsg("");
      setCopiedLink(false);
      setCopiedCreds(false);
      return;
    }

    if (user.setupToken && user.setupUrl) {
      setSetupToken(user.setupToken);
      setSetupUrl(user.setupUrl);
      return;
    }

    // Fetch setup token from backend
    const fetchToken = async () => {
      if (!targetId) return;
      try {
        setLoadingToken(true);
        setErrorMsg("");
        const res = await api<{
          success: boolean;
          token: string;
          setupUrl: string;
        }>(`/admin/users/${targetId}/setup-token`, {
          method: "POST",
        });
        if (res.token) {
          setSetupToken(res.token);
          setSetupUrl(res.setupUrl);
        }
      } catch (err: any) {
        // Fallback: If user has no token yet or rate-limited, default to manual tab
        setActiveTab("manual");
      } finally {
        setLoadingToken(false);
      }
    };

    void fetchToken();
  }, [open, user, targetId]);

  if (!open || !user) return null;

  const fullSetupLink = setupUrl
    ? `${window.location.origin}${setupUrl}`
    : setupToken
      ? `${window.location.origin}/reset-password?token=${setupToken}`
      : "";

  const handleCopyLink = async () => {
    if (!fullSetupLink) return;
    try {
      await navigator.clipboard.writeText(fullSetupLink);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2500);
    } catch {
      // ignore
    }
  };

  const handleGeneratePassword = () => {
    setManualPassword(generateRandomSecurePassword());
  };

  const handleSetManualPassword = async (e: FormEvent) => {
    e.preventDefault();
    setErrorMsg("");
    setSuccessMsg("");

    const pwd = manualPassword.trim();
    if (!pwd) {
      setErrorMsg("Please enter a password.");
      return;
    }

    if (pwd.length < 8) {
      setErrorMsg("Password must be at least 8 characters long.");
      return;
    }

    if (targetEmail && pwd.toLowerCase() === targetEmail.toLowerCase()) {
      setErrorMsg("Password cannot be identical to the user's email address.");
      return;
    }

    try {
      setSubmittingPassword(true);
      await api<{ success: boolean; message?: string }>(
        `/admin/users/${targetId}/reset-password`,
        {
          method: "POST",
          body: JSON.stringify({
            password: pwd,
            isPermanent: !mustChangePassword,
            temporaryPassword: mustChangePassword ? pwd : undefined,
          }),
        }
      );

      const msg = `Password set successfully for ${targetEmail}.`;
      setSuccessMsg(msg);
      if (onSuccess) onSuccess(msg);
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to set password. Please try again.");
    } finally {
      setSubmittingPassword(false);
    }
  };

  const handleCopyCredentials = async () => {
    if (!manualPassword) return;
    const creds = `Email: ${targetEmail}\nPassword: ${manualPassword}`;
    try {
      await navigator.clipboard.writeText(creds);
      setCopiedCreds(true);
      setTimeout(() => setCopiedCreds(false), 2500);
    } catch {
      // ignore
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <Card className="erp-modal-surface w-full max-w-lg p-6 bg-white shadow-2xl animate-in fade-in zoom-in-95 border border-stone-200">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-stone-100 pb-3">
          <div>
            <div className="flex items-center gap-2">
              <div className="h-7 w-7 rounded-lg bg-amber-500/10 text-amber-600 flex items-center justify-center">
                <KeyRound size={16} />
              </div>
              <h3 className="font-semibold text-stone-900 text-base">{title}</h3>
            </div>
            <p className="text-xs text-stone-500 mt-1">{subtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-stone-400 hover:text-stone-600 p-1 rounded-md hover:bg-stone-100 transition-colors"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* Target Account Info */}
        <div className="mt-4 rounded-xl bg-stone-50 border border-stone-200 p-3.5 space-y-1.5 text-xs text-stone-700">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-stone-900 text-sm flex items-center gap-1.5">
              <User size={14} className="text-stone-400" />
              {targetName}
            </span>
            {user.role && <Badge value={user.role} />}
          </div>
          <div className="flex items-center gap-1.5 font-mono text-stone-600">
            <Mail size={13} className="text-stone-400" />
            <span>{targetEmail}</span>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="mt-4 flex border-b border-stone-200 gap-4 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setActiveTab("link")}
            className={`pb-2.5 transition-all flex items-center gap-1.5 border-b-2 ${
              activeTab === "link"
                ? "border-amber-600 text-amber-700"
                : "border-transparent text-stone-500 hover:text-stone-800"
            }`}
          >
            <Link2 size={14} />
            One-Time Setup Link
            <span className="text-[10px] bg-emerald-50 text-emerald-700 px-1.5 py-0.2 rounded font-normal border border-emerald-200">
              Recommended
            </span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("manual")}
            className={`pb-2.5 transition-all flex items-center gap-1.5 border-b-2 ${
              activeTab === "manual"
                ? "border-amber-600 text-amber-700"
                : "border-transparent text-stone-500 hover:text-stone-800"
            }`}
          >
            <Shield size={14} />
            Direct Password Entry
          </button>
        </div>

        {/* TAB 1: One-Time Setup Link */}
        {activeTab === "link" && (
          <div className="mt-4 space-y-3.5">
            <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 p-3.5 space-y-2 text-xs text-emerald-950">
              <div className="font-semibold flex items-center gap-1.5 text-emerald-900">
                <Sparkles size={14} className="text-emerald-600" />
                Secure One-Time Password Setup Link
              </div>
              <p className="text-[11px] text-emerald-800 leading-relaxed">
                The user will be prompted to set their own permanent password before accessing protected ERP features. The link is single-use and expires in 24 hours.
              </p>

              {loadingToken ? (
                <div className="py-3 text-center text-xs text-stone-500 flex items-center justify-center gap-2">
                  <RefreshCw size={14} className="animate-spin" />
                  Generating secure token…
                </div>
              ) : fullSetupLink ? (
                <div className="space-y-2 pt-1">
                  <div className="p-2 bg-white rounded-lg border border-emerald-200 font-mono text-[11px] text-stone-700 break-all select-all">
                    {fullSetupLink}
                  </div>
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <Button
                      type="button"
                      variant="primary"
                      onClick={handleCopyLink}
                      className="bg-emerald-700 hover:bg-emerald-800 text-xs h-8 px-3"
                    >
                      {copiedLink ? (
                        <>
                          <Check size={13} /> Copied Setup Link!
                        </>
                      ) : (
                        <>
                          <Copy size={13} /> Copy Setup Link
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-xs text-amber-700 bg-amber-50 p-2 rounded border border-amber-200">
                  Could not generate one-time link. Please use the Direct Password Entry tab below.
                </p>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: Direct Password Entry */}
        {activeTab === "manual" && (
          <form onSubmit={handleSetManualPassword} className="mt-4 space-y-3.5">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-semibold text-stone-700 uppercase tracking-wider">
                  Password <span className="text-red-500">*</span>
                </label>
                <button
                  type="button"
                  onClick={handleGeneratePassword}
                  className="text-[11px] font-semibold text-amber-700 hover:text-amber-800 flex items-center gap-1"
                >
                  <Sparkles size={11} /> Generate Strong Password
                </button>
              </div>
              <div className="relative">
                <Input
                  type={showPassword ? "text" : "password"}
                  value={manualPassword}
                  onChange={(e) => setManualPassword(e.target.value)}
                  placeholder="Minimum 8 characters"
                  required
                  className="pr-10 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3 top-2.5 text-stone-400 hover:text-stone-600"
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </div>

            <label className="flex items-start gap-2 text-xs text-stone-700 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={mustChangePassword}
                onChange={(e) => setMustChangePassword(e.target.checked)}
                className="mt-0.5 rounded border-stone-300 text-amber-600 focus:ring-amber-500"
              />
              <span>Require user to change password on first login (Must change password)</span>
            </label>

            {manualPassword && (
              <div className="rounded-lg bg-stone-50 border border-stone-200 p-2.5 text-xs font-mono space-y-1">
                <div className="flex items-center justify-between text-stone-600">
                  <span>Email: {targetEmail}</span>
                </div>
                <div className="flex items-center justify-between text-stone-800 font-bold">
                  <span>Password: {manualPassword}</span>
                  <button
                    type="button"
                    onClick={handleCopyCredentials}
                    className="text-[11px] text-amber-700 hover:underline flex items-center gap-1 font-sans"
                  >
                    {copiedCreds ? <Check size={12} /> : <Copy size={12} />}
                    {copiedCreds ? "Copied" : "Copy"}
                  </button>
                </div>
              </div>
            )}

            {errorMsg && (
              <p className="text-xs text-red-600 font-medium bg-red-50 p-2 rounded border border-red-200">
                {errorMsg}
              </p>
            )}

            {successMsg && (
              <p className="text-xs text-emerald-700 font-medium bg-emerald-50 p-2 rounded border border-emerald-200 flex items-center gap-1.5">
                <CheckCircle2 size={14} />
                {successMsg}
              </p>
            )}

            <div className="flex justify-end pt-1">
              <Button
                type="submit"
                variant="primary"
                disabled={submittingPassword || !manualPassword.trim()}
                className="text-xs h-8 px-4"
              >
                {submittingPassword ? "Setting Password…" : "Save Password"}
              </Button>
            </div>
          </form>
        )}

        {/* Footer */}
        <div className="mt-5 flex items-center justify-between border-t border-stone-100 pt-3">
          <span className="text-[11px] text-stone-500">
            Account created successfully.
          </span>
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            className="text-xs h-8 px-4"
          >
            Done
          </Button>
        </div>
      </Card>
    </div>
  );
}
