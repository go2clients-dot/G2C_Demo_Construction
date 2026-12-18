import { ArrowRight, Package, Receipt, Sparkles } from "lucide-react";
import { Dialog } from "./ui";

export interface ExpenseTypeSelectionModalProps {
  open: boolean;
  onClose: () => void;
  onSelect: (type: "MATERIAL" | "OTHER") => void;
}

export function ExpenseTypeSelectionModal({
  open,
  onClose,
  onSelect,
}: ExpenseTypeSelectionModalProps) {
  return (
    <Dialog open={open} onClose={onClose} title="Select Expense Type">
      <div className="space-y-4 py-2">
        <p className="text-xs text-[#69768B]">
          Choose the category of payment or purchase you want to record.
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {/* Option 1: Material Expenses */}
          <button
            type="button"
            onClick={() => onSelect("MATERIAL")}
            className="group flex flex-col justify-between rounded-xl border-2 border-[#E5EAF2] bg-white p-4 text-left transition-all duration-150 hover:border-[#345CF4] hover:bg-[#F5F8FF] hover:shadow-md focus:outline-none focus:ring-2 focus:ring-[#345CF4] focus:ring-offset-2"
          >
            <div>
              <div className="flex items-center justify-between">
                <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-[#345CF4]/10 text-[#345CF4] transition-colors group-hover:bg-[#345CF4] group-hover:text-white">
                  <Package size={22} />
                </div>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-[#69768B] group-hover:bg-[#345CF4]/10 group-hover:text-[#345CF4]">
                  Materials
                </span>
              </div>

              <h3 className="mt-3 text-sm font-bold text-[#17243B] group-hover:text-[#345CF4]">
                Material Expenses
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[#69768B]">
                Cement, steel, sand, aggregate, plumbing, electrical, and other vendor materials with line items, quantities, and rates.
              </p>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-[11px] font-semibold text-[#345CF4]">
              <span>Record Material Bill</span>
              <ArrowRight
                size={14}
                className="transition-transform group-hover:translate-x-1"
              />
            </div>
          </button>

          {/* Option 2: Other Expenses */}
          <button
            type="button"
            onClick={() => onSelect("OTHER")}
            className="group flex flex-col justify-between rounded-xl border-2 border-[#E5EAF2] bg-white p-4 text-left transition-all duration-150 hover:border-[#16A085] hover:bg-[#F2FAF8] hover:shadow-md focus:outline-none focus:ring-2 focus:ring-[#16A085] focus:ring-offset-2"
          >
            <div>
              <div className="flex items-center justify-between">
                <div className="flex h-11 w-11 items-center justify-center rounded-lg bg-[#16A085]/10 text-[#16A085] transition-colors group-hover:bg-[#16A085] group-hover:text-white">
                  <Receipt size={22} />
                </div>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-[#69768B] group-hover:bg-[#16A085]/10 group-hover:text-[#16A085]">
                  General & Direct
                </span>
              </div>

              <h3 className="mt-3 text-sm font-bold text-[#17243B] group-hover:text-[#16A085]">
                Other Expenses
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[#69768B]">
                Transportation, worker food, advances given, site operations, office bills, and miscellaneous cash or bank payments.
              </p>
            </div>

            <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-[11px] font-semibold text-[#16A085]">
              <span>Record Other Expense</span>
              <ArrowRight
                size={14}
                className="transition-transform group-hover:translate-x-1"
              />
            </div>
          </button>
        </div>

        <div className="flex items-center gap-2 rounded-lg bg-[#F5F7FB] px-3 py-2 text-[11px] text-[#69768B]">
          <Sparkles size={14} className="text-[#345CF4] shrink-0" />
          <span>
            Advances and non-expense movements are tracked cleanly without inflating project cost totals.
          </span>
        </div>
      </div>
    </Dialog>
  );
}

export default ExpenseTypeSelectionModal;
