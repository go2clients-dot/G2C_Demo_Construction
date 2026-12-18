import { ChevronDown, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/utils";

export interface DepartmentOption {
  id: string;
  name: string;
  code?: string | null;
}

export interface DepartmentMultiSelectProps {
  departments: DepartmentOption[];
  selectedIds?: string[];
  defaultSelected?: string[];
  onChange?: (selectedIds: string[]) => void;
  name?: string;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}

export function DepartmentMultiSelect({
  departments,
  selectedIds,
  defaultSelected,
  onChange,
  name = "departmentIds",
  placeholder = "Select departments",
  className,
  disabled = false,
}: DepartmentMultiSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [internalSelected, setInternalSelected] = useState<string[]>(
    defaultSelected ?? [],
  );
  const containerRef = useRef<HTMLDivElement>(null);

  const isControlled = selectedIds !== undefined;
  const effectiveSelected = isControlled ? selectedIds : internalSelected;

  // Sync internal state when defaultSelected changes (e.g. switching edited stage)
  const defaultSelectedKey = defaultSelected ? defaultSelected.join(",") : "";
  useEffect(() => {
    if (!isControlled) {
      setInternalSelected(defaultSelected ?? []);
    }
  }, [defaultSelectedKey, isControlled]);

  // Handle parent form reset (e.g. form.reset() on successful creation)
  useEffect(() => {
    const form = containerRef.current?.closest("form");
    if (!form) return;
    const handleReset = () => {
      const resetValue = defaultSelected ?? [];
      if (!isControlled) {
        setInternalSelected(resetValue);
      }
      onChange?.(resetValue);
    };
    form.addEventListener("reset", handleReset);
    return () => form.removeEventListener("reset", handleReset);
  }, [defaultSelected, isControlled, onChange]);

  // Click outside and Escape key to close dropdown
  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (event: MouseEvent | TouchEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setIsOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("touchstart", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("touchstart", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [isOpen]);

  const updateSelection = (next: string[]) => {
    if (!isControlled) {
      setInternalSelected(next);
    }
    onChange?.(next);
  };

  const toggle = (id: string) => {
    const next = effectiveSelected.includes(id)
      ? effectiveSelected.filter((item) => item !== id)
      : [...effectiveSelected, id];
    updateSelection(next);
  };

  const clearAll = () => {
    updateSelection([]);
  };

  const selectAll = () => {
    updateSelection(departments.map((d) => d.id));
  };

  const selectedDepartments = departments.filter((d) =>
    effectiveSelected.includes(d.id),
  );

  return (
    <div ref={containerRef} className="relative w-full">
      {/* Hidden inputs for standard FormData submission */}
      {name &&
        effectiveSelected.map((id) => (
          <input key={id} type="hidden" name={name} value={id} />
        ))}

      {/* Trigger button */}
      <button
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen((prev) => !prev)}
        className={cn(
          "field flex h-10 w-full items-center justify-between gap-2 px-3 text-left transition-colors cursor-pointer select-none rounded-lg border border-[#E5EAF2]",
          isOpen && "border-[#345CF4] ring-2 ring-[#345CF4]/20",
          disabled && "cursor-not-allowed opacity-50",
          className,
        )}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
      >
        <div className="flex flex-1 items-center gap-1.5 overflow-hidden">
          {selectedDepartments.length === 0 ? (
            <span className="truncate text-[#8F9CAE]">{placeholder}</span>
          ) : selectedDepartments.length <= 2 ? (
            <span className="truncate text-[#17243B] font-semibold text-xs">
              {selectedDepartments.map((d) => d.name).join(", ")}
            </span>
          ) : (
            <>
              <span className="truncate text-[#17243B] font-semibold text-xs">
                {selectedDepartments[0]?.name}, {selectedDepartments[1]?.name}
              </span>
              <span className="inline-flex shrink-0 items-center rounded-full bg-[#345CF4]/10 px-1.5 py-0.5 text-xs font-bold text-[#345CF4]">
                +{selectedDepartments.length - 2}
              </span>
            </>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {effectiveSelected.length > 0 && !disabled && (
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                clearAll();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.stopPropagation();
                  e.preventDefault();
                  clearAll();
                }
              }}
              className="grid h-5 w-5 place-items-center rounded-full text-[#8F9CAE] hover:bg-slate-100 hover:text-[#17243B] transition-colors"
              title="Clear all"
              aria-label="Clear selected departments"
            >
              <X size={13} />
            </span>
          )}
          <ChevronDown
            size={16}
            className={cn(
              "text-[#8F9CAE] transition-transform duration-150",
              isOpen && "rotate-180 text-[#17243B]",
            )}
          />
        </div>
      </button>

      {/* Floating Dropdown Menu */}
      {isOpen && (
        <div
          className="absolute left-0 top-full mt-1.5 w-full min-w-[220px] rounded-xl border border-[#E5EAF2] bg-white shadow-xl z-50 py-1 animate-modal-pop"
          role="listbox"
          aria-multiselectable="true"
        >
          {departments.length > 1 && (
            <div className="flex items-center justify-between border-b border-[#E5EAF2] px-3 py-1.5 text-xs text-[#69768B] bg-[#F5F7FB]">
              <span>
                {effectiveSelected.length} of {departments.length} selected
              </span>
              <div className="flex items-center gap-2">
                {effectiveSelected.length < departments.length && (
                  <button
                    type="button"
                    onClick={selectAll}
                    className="font-bold text-[#345CF4] hover:underline"
                  >
                    Select all
                  </button>
                )}
                {effectiveSelected.length > 0 && (
                  <button
                    type="button"
                    onClick={clearAll}
                    className="text-[#69768B] hover:text-[#17243B] hover:underline"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="max-h-56 overflow-y-auto p-1 space-y-0.5 overscroll-contain">
            {departments.map((dept) => {
              const checked = effectiveSelected.includes(dept.id);
              return (
                <label
                  key={dept.id}
                  className={cn(
                    "flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs cursor-pointer select-none transition-colors",
                    checked
                      ? "bg-[#345CF4]/8 text-[#17243B] font-semibold"
                      : "text-[#69768B] hover:bg-[#F5F7FB] hover:text-[#17243B]",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(dept.id)}
                    className="h-4 w-4 rounded border-[#D5DFEC] text-[#345CF4] accent-[#345CF4] focus:ring-[#345CF4] cursor-pointer"
                  />
                  <span className="flex-1 truncate">{dept.name}</span>
                  {dept.code && (
                    <span className="text-[10px] font-mono text-[#8F9CAE] uppercase">
                      {dept.code}
                    </span>
                  )}
                </label>
              );
            })}

            {departments.length === 0 && (
              <p className="p-3 text-center text-xs text-[#8F9CAE]">
                No departments available
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
