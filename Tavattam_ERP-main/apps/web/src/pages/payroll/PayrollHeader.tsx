import { Calculator, FileText, Settings } from "lucide-react";
import { NavLink, useLocation } from "react-router-dom";
import { cn } from "../../lib/utils";

interface PayrollHeaderProps {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  onlyPayrollTab?: boolean;
  hideTabs?: boolean;
}

export function PayrollHeader({ title, action, onlyPayrollTab, hideTabs }: PayrollHeaderProps) {
  const location = useLocation();
  const shouldHideTabs =
    Boolean(hideTabs) ||
    Boolean(onlyPayrollTab) ||
    location.pathname.startsWith("/payroll/records");

  const tabs = [
    { label: "Configuration", to: "/payroll/configuration", icon: Settings },
    { label: "Calculation", to: "/payroll/calculation", icon: Calculator },
    { label: "Payroll", to: "/payroll/records", icon: FileText },
  ];

  return (
    <div className="mb-6 space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">{title}</h1>
          </div>
        </div>
        {action && <div className="flex items-center gap-2">{action}</div>}
      </div>

      {/* Module Submenu Navigation */}
      {!shouldHideTabs && (
        <div className="flex border-b border-[#E5EAF2]">
          {tabs.map(({ label, to, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                cn(
                  "inline-flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-semibold transition-all",
                  isActive
                    ? "border-[#345CF4] text-[#345CF4] font-bold"
                    : "border-transparent text-[#69768B] hover:text-[#17243B]",
                )
              }
            >
              <Icon size={16} />
              {label}
            </NavLink>
          ))}
        </div>
      )}
    </div>
  );
}

