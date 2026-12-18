import { useEffect, useState } from "react";
import {
  CheckCircle2,
  FileText,
  Percent,
  ReceiptIndianRupee,
  Save,
  ShieldCheck,
  Sliders,
} from "lucide-react";
import { Link } from "react-router-dom";
import { DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES, type PayrollOvertimePaymentRules } from "@tavattam/shared";
import { PayrollOvertimePaymentRulesSection } from "./payroll/PayrollOvertimePaymentRules";
import { Button, Card, ErrorNotice, Input } from "../components/ui";
import { useAuth } from "../auth";
import { api, ApiClientError } from "../lib/api";
import { OfficeAttendanceLocationSection } from "./AdminSettingsPage";
import { cn } from "../lib/utils";

interface PayrollSettings {
  effectiveFrom: string;
  payrollDivisorMode: "CALENDAR_DAYS" | "FIXED_30" | "FIXED_26";
  customDivisor: number | null;
  pfWageCeilingPaise: number;
  pfEmployeeRatePercent: number;
  pfEmployerRatePercent: number;
  pfRestrictToCeiling: boolean;
  esiWageCeilingPaise: number;
  esiEmployeeRatePercent: number;
  esiEmployerRatePercent: number;
  ptRulesJson: string;
  showPfColumn?: boolean;
  showEsiColumn?: boolean;
  showPtColumn?: boolean;
  isActive: boolean;
  overtimePaymentRules?: PayrollOvertimePaymentRules;
  automatedPayrollEnabled?: boolean;
}

const DEFAULT_FORM: PayrollSettings = {
  effectiveFrom: "2024-01-01",
  payrollDivisorMode: "CALENDAR_DAYS",
  customDivisor: null,
  pfWageCeilingPaise: 1500000,
  pfEmployeeRatePercent: 12.0,
  pfEmployerRatePercent: 12.0,
  pfRestrictToCeiling: true,
  esiWageCeilingPaise: 2100000,
  esiEmployeeRatePercent: 0.75,
  esiEmployerRatePercent: 3.25,
  ptRulesJson: "[]",
  showPfColumn: true,
  showEsiColumn: true,
  showPtColumn: true,
  isActive: true,
};

function paiseToRupees(paise: number): string {
  return (paise / 100).toString();
}

function rupeesToPaise(rupees: string): number {
  const val = parseFloat(rupees);
  if (isNaN(val) || val < 0) return 0;
  return Math.round(val * 100);
}

interface ToggleSwitchProps {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  description?: string;
}

function ToggleSwitch({ id, checked, onChange, label, description }: ToggleSwitchProps) {
  return (
    <div className="flex items-center justify-between gap-4 p-4 rounded-lg border border-stone-200 bg-stone-50/50 hover:bg-stone-50 transition-colors">
      <div className="space-y-0.5">
        <div className="flex items-center gap-2">
          <label htmlFor={id} className="text-sm font-semibold text-stone-900 cursor-pointer">
            {label}
          </label>
          <span
            className={cn(
              "inline-flex items-center px-2 py-0.5 rounded text-[11px] font-bold tracking-wide uppercase",
              checked ? "bg-emerald-100 text-emerald-800" : "bg-stone-200 text-stone-600"
            )}
          >
            {checked ? "Enabled (ON)" : "Disabled (OFF)"}
          </span>
        </div>
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 focus:ring-stone-900 focus:ring-offset-2",
          checked ? "bg-stone-900" : "bg-stone-300"
        )}
      >
        <span
          className={cn(
            "pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow ring-0 transition duration-200 ease-in-out",
            checked ? "translate-x-5" : "translate-x-0"
          )}
        />
      </button>
    </div>
  );
}

export function PayrollSettingsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { user } = useAuth();
  const [settings, setSettings] = useState<PayrollSettings>(DEFAULT_FORM);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Form field strings for controlled inputs
  const [pfCeilingRupees, setPfCeilingRupees] = useState("15000");
  const [esiCeilingRupees, setEsiCeilingRupees] = useState("21000");

  const fetchSettings = async (effectiveMonth?: string) => {
    try {
      setLoading(true);
      setError(null);
      const [year, month] = effectiveMonth?.split("-") ?? [];
      const res = await api<{ settings: PayrollSettings }>(year && month
        ? `/payroll/settings?year=${year}&month=${month}` : "/payroll/settings");
      const s = res.settings;
      setSettings({
        ...s,
        effectiveFrom: effectiveMonth ? `${effectiveMonth}-01` : s.effectiveFrom,
        showPfColumn: s.showPfColumn ?? true,
        showEsiColumn: s.showEsiColumn ?? true,
        showPtColumn: s.showPtColumn ?? true,
      });
      setPfCeilingRupees(paiseToRupees(s.pfWageCeilingPaise));
      setEsiCeilingRupees(paiseToRupees(s.esiWageCeilingPaise));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : (err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchSettings();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setSaving(true);
      setError(null);
      setSuccess(null);

      const payload = {
        ...settings,
        effectiveFrom: `${settings.effectiveFrom.slice(0, 7)}-01`,
        pfWageCeilingPaise: rupeesToPaise(pfCeilingRupees),
        esiWageCeilingPaise: rupeesToPaise(esiCeilingRupees),
        showPfColumn: Boolean(settings.showPfColumn),
        showEsiColumn: Boolean(settings.showEsiColumn),
        showPtColumn: Boolean(settings.showPtColumn),
      };

      const res = await api<{ success: boolean; settings: PayrollSettings }>("/payroll/settings", {
        method: "PUT",
        body: JSON.stringify(payload),
      });

      setSettings({
        ...res.settings,
        showPfColumn: res.settings.showPfColumn ?? true,
        showEsiColumn: res.settings.showEsiColumn ?? true,
        showPtColumn: res.settings.showPtColumn ?? true,
      });
      setSuccess("Payroll settings have been saved successfully.");
      setTimeout(() => setSuccess(null), 4000);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="p-8 text-center text-sm text-stone-500">
        Loading payroll settings...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      {!embedded ? (
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-stone-200 pb-5">
          <div>
            <nav className="mb-2 flex items-center gap-1.5 text-xs text-stone-500">
              <Link to="/settings" className="hover:text-[#345CF4] transition-colors font-medium">
                Settings
              </Link>
              <span>/</span>
              <span className="text-stone-900 font-semibold">Payroll Settings</span>
            </nav>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-stone-900">
                Payroll Settings
              </h1>
              <span className="inline-flex items-center gap-1 rounded bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-800 ring-1 ring-inset ring-amber-200">
                <ShieldCheck size={12} /> Admin Only
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Link
              to="/payroll/configuration"
              className="inline-flex items-center gap-1.5 rounded-md border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              <FileText size={14} /> Go to Payroll Configuration
            </Link>
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between border-b border-stone-200 pb-3">
          <p className="text-xs text-stone-500">Configure Provident Fund, ESI, and statutory deductions.</p>
          <Link
            to="/payroll/configuration"
            className="inline-flex items-center gap-1.5 rounded-md border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50"
          >
            <FileText size={14} /> Go to Payroll Configuration
          </Link>
        </div>
      )}

      {error && <ErrorNotice message={error} />}
      {success && (
        <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <CheckCircle2 size={16} />
          {success}
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-6">
        {/* Section 1: Column Visibility Controls */}
        <Card className="p-6">
          <div className="flex items-center gap-2 mb-4">
            <Sliders size={20} className="text-stone-800" />
            <h2 className="text-base font-semibold text-stone-900">
              Column Visibility & Deduction Controls
            </h2>
          </div>

          <div className="space-y-3">
            <ToggleSwitch
              id="switch-pf"
              label="Enable PF (Provident Fund)"
              checked={settings.showPfColumn ?? true}
              onChange={(checked) => setSettings({ ...settings, showPfColumn: checked })}
              description="When enabled, the PF column and amounts are visible across payroll tables. When disabled, the PF column is hidden."
            />

            <ToggleSwitch
              id="switch-esi"
              label="Enable ESI (Employee State Insurance)"
              checked={settings.showEsiColumn ?? true}
              onChange={(checked) => setSettings({ ...settings, showEsiColumn: checked })}
              description="When enabled, the ESI column and amounts are visible across payroll tables. When disabled, the ESI column is hidden."
            />

            <ToggleSwitch
              id="switch-pt"
              label="Enable PT (Professional Tax)"
              checked={settings.showPtColumn ?? true}
              onChange={(checked) => setSettings({ ...settings, showPtColumn: checked })}
              description="When enabled, Professional Tax columns and breakdown items are shown where applicable. When disabled, PT is excluded from deductions display."
            />
          </div>
        </Card>

        {/* Section 2: Statutory Rules & Settings */}
        <Card className="p-6">
          <div className="flex items-center gap-2 mb-4">
            <Percent size={20} className="text-stone-800" />
            <h2 className="text-base font-semibold text-stone-900">
              Statutory Rules & Settings
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Effective payroll month *
              </label>
              <Input
                type="month"
                required
                min="2020-01"
                max="2100-12"
                value={settings.effectiveFrom.slice(0, 7)}
                onChange={(e) => setSettings({ ...settings, effectiveFrom: e.target.value ? `${e.target.value}-01` : "" })}
              />
              <Button type="button" variant="secondary" className="mt-2"
                disabled={saving || !settings.effectiveFrom}
                onClick={() => void fetchSettings(settings.effectiveFrom.slice(0, 7))}>
                Load settings for month
              </Button>
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Payroll Divisor Mode *
              </label>
              <select
                value={settings.payrollDivisorMode}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    payrollDivisorMode: e.target.value as any,
                  })
                }
                className="w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 focus:outline-none focus:ring-1 focus:ring-stone-900"
              >
                <option value="CALENDAR_DAYS">Actual Days in Month (28 - 31 days)</option>
                <option value="FIXED_30">Fixed 30 Days</option>
                <option value="FIXED_26">Fixed 26 Working Days</option>
              </select>
            </div>

            {/* PF Settings */}
            <div className="rounded-lg border border-stone-200 bg-stone-50/50 p-4 space-y-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700 flex items-center gap-1.5">
                <ReceiptIndianRupee size={14} /> Provident Fund (PF) Statutory Rules
              </h3>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">
                    Employee Rate (%)
                  </label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={settings.pfEmployeeRatePercent.toString()}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        pfEmployeeRatePercent: parseFloat(e.target.value) || 0,
                      })
                    }
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">
                    Employer Rate (%)
                  </label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={settings.pfEmployerRatePercent.toString()}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        pfEmployerRatePercent: parseFloat(e.target.value) || 0,
                      })
                    }
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  PF Statutory Wage Ceiling (₹)
                </label>
                <Input
                  type="number"
                  min="0"
                  step="100"
                  value={pfCeilingRupees}
                  onChange={(e) => setPfCeilingRupees(e.target.value)}
                />
              </div>

              <label className="flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={settings.pfRestrictToCeiling}
                  onChange={(e) =>
                    setSettings({ ...settings, pfRestrictToCeiling: e.target.checked })
                  }
                  className="h-4 w-4 rounded border-stone-300 text-stone-900 focus:ring-stone-900"
                />
                <span className="text-xs text-stone-700">
                  Restrict PF calculation to statutory wage ceiling (₹{pfCeilingRupees})
                </span>
              </label>
            </div>

            {/* ESI Settings */}
            <div className="rounded-lg border border-stone-200 bg-stone-50/50 p-4 space-y-4">
              <h3 className="text-xs font-bold uppercase tracking-wider text-stone-700 flex items-center gap-1.5">
                <ReceiptIndianRupee size={14} /> Employee State Insurance (ESI) Rules
              </h3>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">
                    Employee Rate (%)
                  </label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={settings.esiEmployeeRatePercent.toString()}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        esiEmployeeRatePercent: parseFloat(e.target.value) || 0,
                      })
                    }
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-stone-700 mb-1">
                    Employer Rate (%)
                  </label>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={settings.esiEmployerRatePercent.toString()}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        esiEmployerRatePercent: parseFloat(e.target.value) || 0,
                      })
                    }
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-700 mb-1">
                  ESI Wage Eligibility Ceiling (₹)
                </label>
                <Input
                  type="number"
                  min="0"
                  step="100"
                  value={esiCeilingRupees}
                  onChange={(e) => setEsiCeilingRupees(e.target.value)}
                />
              </div>
            </div>
          </div>
        </Card>

        <Card className="p-6">
          <ToggleSwitch id="automated-payroll" label="Automated Payroll"
            description="Generate drafts explicitly in Payroll Records. Only employees who pass readiness checks are included."
            checked={Boolean(settings.automatedPayrollEnabled)}
            onChange={(automatedPayrollEnabled) => setSettings((current) => ({ ...current, automatedPayrollEnabled }))} />
        </Card>

        <PayrollOvertimePaymentRulesSection
          rules={settings.overtimePaymentRules ?? DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES}
          onChange={(overtimePaymentRules) => setSettings((current) => ({ ...current, overtimePaymentRules }))}
        />

        {/* Action Button */}
        <div className="flex justify-end gap-3">
          <Button type="submit" disabled={saving} className="px-6">
            <Save size={16} className="mr-1.5" />
            {saving ? "Saving Settings..." : "Save Settings"}
          </Button>
        </div>
      </form>

      {(user?.role === "ADMIN" || user?.role === "SUPER_ADMIN" || user?.role === "OWNER") && (
        <div className="pt-4 border-t border-stone-200"><OfficeAttendanceLocationSection /></div>
      )}
    </div>
  );
}

