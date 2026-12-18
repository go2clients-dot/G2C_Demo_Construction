import { useEffect, useState } from "react";
import {
  formatInr, getStatutoryOvertimeWage, payrollOvertimeSalaryComponents,
  type PayrollOvertimePaymentRules,
} from "@tavattam/shared";
import { Button, Card, ErrorNotice, Input } from "../../components/ui";
import { api } from "../../lib/api";

export const overtimeDayLabels = {
  WORKDAY: "Working day",
  WEEKLY_OFF: "Weekly off",
  HOLIDAY: "Holiday",
};

const componentLabels = {
  BASIC: "Basic",
  DA: "Dearness allowance",
  HRA: "House rent allowance",
  OTHER_ALLOWANCES: "Other allowances",
};

type EmployeeOption = { id: string; employeeCode: string; fullName: string };
type EmployeeOverride = PayrollOvertimePaymentRules["employeeOverrides"][number];

export function PayrollOvertimePaymentRulesSection({ rules, onChange }: {
  rules: PayrollOvertimePaymentRules;
  onChange(rules: PayrollOvertimePaymentRules): void;
}) {
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [employeeId, setEmployeeId] = useState("");
  const [employeeError, setEmployeeError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api<{ items: EmployeeOption[] }>("/payroll/employees", { signal: controller.signal })
      .then(({ items }) => setEmployees(items))
      .catch(() => { if (!controller.signal.aborted) setEmployeeError("Could not load employees for wage overrides"); });
    return () => controller.abort();
  }, []);

  const override = rules.employeeOverrides.find((item) => item.employeeId === employeeId);
  const applicableWage = getStatutoryOvertimeWage(rules, employeeId);
  function saveOverride(next: EmployeeOverride) {
    const others = rules.employeeOverrides.filter((item) => item.employeeId !== employeeId);
    const hasValues = Object.keys(next.rates).length > 0 || next.statutoryOrdinaryHourlyPaise !== undefined;
    onChange({ ...rules, employeeOverrides: hasValues ? [...others, next] : others });
  }

  return (
    <Card className="space-y-5 p-6">
      <h2 className="text-base font-semibold">Statutory Overtime Wage Basis</h2>
      <p className="text-sm text-stone-600">
        Assigned OT policies apply automatically. This wage basis carries forward from the effective month until it changes.
      </p>
      <fieldset className="grid gap-3 border-t border-stone-200 pt-4 sm:grid-cols-3">
        <legend className="sr-only">Salary and statutory wage basis</legend>
        <label className="block text-sm font-medium">
          Working-hour basis
          <select className="field" value={rules.workingTime.basis} onChange={(event) => {
            const basis = event.target.value as PayrollOvertimePaymentRules["workingTime"]["basis"];
            onChange({ ...rules, workingTime: { basis, minutes: basis === "FIXED_MONTHLY" ? 12_480 : 480 } });
          }}>
            <option value="PAYROLL_DIVISOR">Payroll divisor × standard daily hours</option>
            <option value="FIXED_MONTHLY">Fixed monthly hours</option>
          </select>
        </label>
        <label className="block text-sm font-medium">
          {rules.workingTime.basis === "FIXED_MONTHLY" ? "Standard monthly hours" : "Standard daily hours"}
          <Input type="number" min="1" max={rules.workingTime.basis === "FIXED_MONTHLY" ? 744 : 24}
            step="any" required value={rules.workingTime.minutes / 60 || ""}
            onChange={(event) => onChange({ ...rules, workingTime: {
              ...rules.workingTime, minutes: Math.round(Number(event.target.value) * 60),
            } })} />
        </label>
        <label className="block text-sm font-medium">
          Company statutory ordinary hourly wage (₹)
          <Input type="number" min="0.01" max="1000000" step="0.01" required={rules.enabled}
            value={rules.statutoryOrdinaryHourlyPaise ? rules.statutoryOrdinaryHourlyPaise / 100 : ""}
            onChange={(event) => onChange({ ...rules,
              statutoryOrdinaryHourlyPaise: event.target.value ? Math.round(Number(event.target.value) * 100) : null })} />
        </label>
      </fieldset>
      <fieldset>
        <legend className="text-sm font-medium">Salary components used for multipliers</legend>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
          {payrollOvertimeSalaryComponents.map((component) => {
            const checked = rules.salaryComponents.includes(component);
            return <label key={component} className="flex items-center gap-1.5 text-sm">
              <input type="checkbox" checked={checked} disabled={checked && rules.salaryComponents.length === 1}
                onChange={() => onChange({ ...rules, salaryComponents: checked
                  ? rules.salaryComponents.filter((entry) => entry !== component) : [...rules.salaryComponents, component] })} />
              {componentLabels[component]}
            </label>;
          })}
        </div>
      </fieldset>
      <div className="space-y-3 border-t border-stone-200 pt-4">
        <h3 className="text-sm font-semibold">Employee wage overrides</h3>
        {employeeError && <ErrorNotice message={employeeError} />}
        <select aria-label="Employee to override" className="field" value={employeeId} onChange={(event) => setEmployeeId(event.target.value)}>
          <option value="">Choose an employee</option>
          {employees.map((employee) => (
            <option key={employee.id} value={employee.id}>
              {employee.fullName} ({employee.employeeCode}){rules.employeeOverrides.some((item) => item.employeeId === employee.id && item.statutoryOrdinaryHourlyPaise) ? " • Wage override" : ""}
            </option>
          ))}
          {rules.employeeOverrides.filter((item) => !employees.some(({ id }) => id === item.employeeId)).map((item) => (
            <option key={item.employeeId} value={item.employeeId}>Unavailable employee ({item.employeeId})</option>
          ))}
        </select>
        {employeeId && <>
          {override?.statutoryOrdinaryHourlyPaise && <Button type="button" variant="secondary"
            onClick={() => saveOverride({ employeeId, rates: override.rates })}>Remove wage override</Button>}
          <label className="block text-sm font-medium">
            Employee statutory ordinary hourly wage (₹)
            <Input type="number" min="0.01" max="1000000" step="0.01" placeholder="Company wage"
              value={override?.statutoryOrdinaryHourlyPaise ? override.statutoryOrdinaryHourlyPaise / 100 : ""}
              onChange={(event) => saveOverride({ employeeId, rates: override?.rates ?? {},
                statutoryOrdinaryHourlyPaise: event.target.value ? Math.round(Number(event.target.value) * 100) : undefined })} />
          </label>
          <p className="text-xs text-slate-600">
            {applicableWage > 0
              ? `Applicable statutory ordinary hourly wage · ${formatInr(applicableWage)}`
              : "Statutory wage required before approved OT can be settled."}
          </p>
        </>}
      </div>
    </Card>
  );
}
