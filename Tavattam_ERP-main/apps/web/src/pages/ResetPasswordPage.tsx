import { useState, useEffect, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { CheckCircle2, AlertCircle, Eye, EyeOff, Lock, ArrowRight, ShieldCheck } from "lucide-react";
import { Button, Card, Input } from "../components/ui";
import { api } from "../lib/api";

export function ResetPasswordPage() {
  const [searchParams] = useSearchParams();
  const token = searchParams.get("token") || "";

  const [validating, setValidating] = useState(true);
  const [tokenValid, setTokenValid] = useState(false);
  const [targetEmail, setTargetEmail] = useState("");
  const [targetName, setTargetName] = useState("");
  const [validationError, setValidationError] = useState("");

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    if (!token) {
      setValidating(false);
      setTokenValid(false);
      setValidationError("Missing password reset token. Please use the complete link sent to your email.");
      return;
    }

    let isMounted = true;
    api<{ valid: boolean; email: string; displayName?: string }>(
      `/auth/reset-password/validate?token=${encodeURIComponent(token)}`
    )
      .then((res) => {
        if (!isMounted) return;
        setTokenValid(true);
        setTargetEmail(res.email);
        setTargetName(res.displayName || "");
        setValidating(false);
      })
      .catch((err) => {
        if (!isMounted) return;
        setTokenValid(false);
        setValidationError(err.message || "This password reset link is invalid or has expired.");
        setValidating(false);
      });

    return () => {
      isMounted = false;
    };
  }, [token]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitError("");

    if (!password) {
      setSubmitError("Please enter a new password.");
      return;
    }

    if (password.length < 8) {
      setSubmitError("Password must be at least 8 characters long.");
      return;
    }

    if (password !== confirmPassword) {
      setSubmitError("Passwords do not match.");
      return;
    }

    if (targetEmail && password.toLowerCase() === targetEmail.toLowerCase()) {
      setSubmitError("Password cannot be identical to your email address.");
      return;
    }

    setIsSubmitting(true);
    try {
      await api<{ success: boolean; message: string }>("/auth/reset-password/confirm", {
        method: "POST",
        body: JSON.stringify({
          token,
          password,
        }),
      });
      setSuccess(true);
    } catch (err: any) {
      setSubmitError(err.message || "Failed to reset password. Please try again or request a new link.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-stone-100 p-4 font-sans text-stone-900">
      <div className="w-full max-w-md space-y-6">
        <div className="text-center">
          <div className="inline-flex h-12 w-12 items-center justify-center rounded-xl bg-amber-600 text-white shadow-md">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-2xl font-bold tracking-tight text-stone-900">
            G2C Construction
          </h1>
          <p className="mt-1 text-sm text-stone-500">
            Permanent Password Setup
          </p>
        </div>

        <Card className="p-6 sm:p-8 bg-white shadow-lg border-stone-200">
          {validating ? (
            <div className="py-12 text-center space-y-3">
              <div className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-amber-600 border-r-transparent align-[-0.125em]" />
              <p className="text-sm font-medium text-stone-600">Verifying reset link...</p>
            </div>
          ) : !tokenValid ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800">
                <AlertCircle className="h-5 w-5 shrink-0 text-red-600 mt-0.5" />
                <div>
                  <h3 className="font-semibold text-red-900">Link Invalid or Expired</h3>
                  <p className="mt-1 text-xs text-red-700 leading-relaxed">
                    {validationError}
                  </p>
                </div>
              </div>
              <p className="text-xs text-stone-500 leading-relaxed">
                Password reset links are single-use and expire after 24 hours. If you need assistance, please contact your administrator to receive a new reset link.
              </p>
              <div className="pt-2">
                <Link to="/login" className="block w-full">
                  <Button variant="secondary" className="w-full justify-center">
                    Return to Login
                  </Button>
                </Link>
              </div>
            </div>
          ) : success ? (
            <div className="space-y-5 text-center py-4">
              <div className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                <CheckCircle2 className="h-8 w-8" />
              </div>
              <div>
                <h2 className="text-lg font-bold text-stone-900">Password Updated Successfully</h2>
                <p className="mt-1.5 text-xs text-stone-600 max-w-xs mx-auto leading-relaxed">
                  Your permanent password has been established. You can now log in directly to your authorized dashboard.
                </p>
              </div>
              <div className="pt-2">
                <Link to="/login" className="block w-full">
                  <Button className="w-full justify-center gap-2">
                    Proceed to Login <ArrowRight size={16} />
                  </Button>
                </Link>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div className="rounded-lg bg-stone-50 border border-stone-200 p-3.5 space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                  Account
                </div>
                <div className="text-sm font-semibold text-stone-900">
                  {targetName ? `${targetName} (${targetEmail})` : targetEmail}
                </div>
              </div>

              {submitError && (
                <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-700 flex items-start gap-2">
                  <AlertCircle size={15} className="text-red-500 shrink-0 mt-0.5" />
                  <span>{submitError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  New Permanent Password
                </label>
                <div className="relative mt-1">
                  <Input
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Enter new permanent password"
                    className="pr-10 font-mono text-sm"
                    autoFocus
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600 p-1"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <p className="mt-1 text-xs text-stone-500">
                  Must be at least 8 characters long.
                </p>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Confirm Password
                </label>
                <Input
                  type={showPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  className="mt-1 font-mono text-sm"
                  required
                />
              </div>

              <div className="pt-2">
                <Button
                  type="submit"
                  disabled={isSubmitting}
                  className="w-full justify-center"
                >
                  {isSubmitting ? "Updating Password..." : "Set Permanent Password"}
                </Button>
              </div>

              <div className="pt-2 text-center">
                <Link to="/login" className="text-xs text-stone-500 hover:text-stone-800 underline">
                  Back to Sign In
                </Link>
              </div>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}

