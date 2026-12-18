import { MasterActions, MasterIconButton, MasterSearch, MasterStatus, MasterTable, masterAddClass, masterFilterClass, masterListClass, masterRowClass, masterSurfaceClass, masterToolbarClass } from "../components/configuration/MasterTable";
import { EmployeeFieldPopover } from "../components/EmployeeFieldPopover";
import { EmployeeModuleAccess, getEditableEmployeeAccess, getEmployeeAccessDefaults } from "../components/EmployeeModuleAccess";
import { EmployeeFormDialog, readMonthlySalary, type EmployeeFieldErrors, type EmployeeFormTab } from "../components/EmployeeFormDialog";
import { PolicyInfo } from "../components/attendance/EmployeeLatePolicySettings";
import { EmployeeAttendanceConfigurationSection, type EmployeeAttendanceValidation } from "../components/attendance/EmployeeAttendanceConfigurationSection";
import type { EmployeeAttendanceConfiguration, EmployeeDraftForm } from "@tavattam/shared";
import { AlertCircle, AlertTriangle, Building2, Calendar, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Copy, CornerDownRight, CornerUpLeft, Eye, EyeOff, FolderKanban, GripVertical, KeyRound, Loader2, LogOut, Mail, MapPin, Pencil, Phone, Plus, Search, ShieldCheck, Tag, Trash2, UserRound, Users, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { formatInr, passwordChangeSchema, rupeesToPaise, generateDepartmentCode, getEmployeeAccessGroups, hasWorkspaceModule, isWorkspaceModule, getDefaultModulesForPlanAndRole, clientPortalCompatibilityDefaults, clientPortalNewClientDefaults, type ClientPortalPermissionValues } from "@tavattam/shared";
import { useAuth } from "../auth";
import { Button, Card, Dialog, Dropdown, EmptyState, ErrorNotice, Input, selectionPillClassName } from "../components/ui";
import { DepartmentMultiSelect } from "../components/DepartmentMultiSelect";
import { ConfirmDeleteDialog, DeleteButton } from "../components/ConfirmDeleteDialog";
import { ProfilePhotoUpload } from "../components/ProfilePhotoUpload";
import { api, ApiClientError, setCsrfToken } from "../lib/api";
import { cn } from "../lib/utils";
import { ClientPortalPermissionsEditor } from "../components/ClientPortalPermissionsEditor";
import { ModernSelect } from "./NewProjectPage";
import { buildCalendarMonthGrid, formatCalendarMonthYear, localIsoDate, parseIsoYearMonth, shiftCalendarMonth } from "../lib/dates";


interface DepartmentSearchComboboxProps {
  departments: Array<{ id: string; name: string; code?: string; isActive?: boolean }>;
  value?: string | null;
  departmentName?: string | null;
  onChange: (deptId: string | null, deptName: string | null) => void;
  onDepartmentCreated?: (newDept: any) => void;
  placeholder?: string;
  name?: string;
  className?: string;
  disabled?: boolean;
}

function DepartmentSearchCombobox({
  departments,
  value,
  departmentName,
  onChange,
  onDepartmentCreated,
  placeholder = "Search or add department...",
  name = "departmentId",
  className,
  disabled = false,
}: DepartmentSearchComboboxProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (value) {
      const match = departments.find((d) => d.id === value);
      if (match) {
        setSearch(match.name);
        return;
      }
    }
    if (departmentName) {
      setSearch(departmentName);
      return;
    }
    if (!value) {
      setSearch("");
    }
  }, [value, departmentName, departments]);

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
        const currentMatch = departments.find((d) => d.id === value);
        if (currentMatch) {
          setSearch(currentMatch.name);
        } else if (departmentName) {
          setSearch(departmentName);
        } else if (!value) {
          setSearch("");
        }
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("touchstart", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("touchstart", handleClickOutside);
    };
  }, [isOpen, value, departmentName, departments]);

  const query = search.trim().toLowerCase();
  const filtered = query
    ? departments.filter((d) => d.name.toLowerCase().includes(query))
    : departments;
  const exactMatch = departments.find(
    (d) => d.name.trim().toLowerCase() === query
  );

  const handleSelect = (dept: { id: string; name: string }) => {
    onChange(dept.id, dept.name);
    setSearch(dept.name);
    setIsOpen(false);
    setCreateError(null);
  };

  const handleCreate = async () => {
    const trimmed = search.trim();
    if (!trimmed || isCreating) return;
    if (exactMatch) {
      handleSelect(exactMatch);
      return;
    }
    setIsCreating(true);
    setCreateError(null);
    try {
      const res = await api<{ id: string; name: string; code: string; isActive?: boolean }>("/admin/departments", {
        method: "POST",
        body: JSON.stringify({ name: trimmed }),
      });
      onDepartmentCreated?.(res);
      onChange(res.id, res.name);
      setSearch(res.name);
      setIsOpen(false);
    } catch (err: any) {
      setCreateError(err.message || "Failed to create department");
    } finally {
      setIsCreating(false);
    }
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChange(null, null);
    setSearch("");
    setIsOpen(false);
    inputRef.current?.focus();
  };

  return (
    <div ref={containerRef} className={cn("relative w-full", className)}>
      <input type="hidden" name={name} value={value || ""} />
      <input type="hidden" name="department" value={search || ""} />

      <div className="relative flex items-center">
        <input
          ref={inputRef}
          type="text"
          value={search}
          disabled={disabled || isCreating}
          placeholder={placeholder}
          onFocus={() => {
            if (!disabled) setIsOpen(true);
          }}
          onChange={(e) => {
            setSearch(e.target.value);
            if (!isOpen) setIsOpen(true);
            if (createError) setCreateError(null);
            if (!e.target.value.trim()) {
              onChange(null, null);
            }
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setIsOpen(false);
            } else if (e.key === "Enter") {
              if (isOpen) {
                e.preventDefault();
                if (exactMatch) {
                  handleSelect(exactMatch);
                } else if (query && !exactMatch) {
                  void handleCreate();
                } else if (filtered[0]) {
                  handleSelect(filtered[0]);
                }
              }
            }
          }}
          className="field w-full pr-16"
        />

        <div className="absolute right-2 flex items-center gap-1 text-stone-400">
          {search && !disabled && (
            <button
              type="button"
              onClick={handleClear}
              className="p-1 hover:text-stone-700 transition rounded"
              title="Clear department"
              aria-label="Clear department"
            >
              <X size={14} />
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              if (!disabled) {
                setIsOpen(!isOpen);
                inputRef.current?.focus();
              }
            }}
            className="p-1 hover:text-stone-700 transition rounded"
            aria-label="Toggle department list"
          >
            <ChevronDown size={14} className={cn("transition-transform duration-200", isOpen && "rotate-180")} />
          </button>
        </div>
      </div>

      {createError && (
        <p className="mt-1 text-xs font-medium text-red-600">{createError}</p>
      )}

      {isOpen && !disabled && (
        <div className="absolute z-40 mt-1 max-h-60 w-full overflow-auto rounded-lg border border-stone-200 bg-white py-1 text-sm shadow-lg">
          {filtered.length > 0 ? (
            filtered.map((dept) => {
              const isSelected = dept.id === value;
              return (
                <button
                  key={dept.id}
                  type="button"
                  onClick={() => handleSelect(dept)}
                  className={cn(
                    "flex w-full items-center justify-between px-3.5 py-2 text-left hover:bg-stone-50 transition-colors",
                    isSelected && "bg-blue-50/70 font-semibold text-[#345CF4]"
                  )}
                >
                  <span className="truncate">
                    {dept.name}
                    {dept.isActive === false && (
                      <span className="ml-2 text-xs text-stone-400 italic font-normal">
                        (Inactive)
                      </span>
                    )}
                  </span>
                  {isSelected && <Check size={14} className="text-[#345CF4] shrink-0" />}
                </button>
              );
            })
          ) : !query ? (
            <div className="px-3.5 py-2.5 text-xs text-stone-500 italic">
              No departments found.
            </div>
          ) : null}

          {/* Add "[typed department name]" option */}
          {query.length > 0 && !exactMatch && (
            <button
              type="button"
              disabled={isCreating}
              onClick={() => void handleCreate()}
              className="flex w-full items-center gap-2 border-t border-stone-100 px-3.5 py-2 text-left text-xs font-semibold text-[#345CF4] hover:bg-blue-50/60 transition-colors"
            >
              <Plus size={14} className="shrink-0" />
              <span className="truncate">
                {isCreating ? "Creating department..." : `Add "${search.trim()}"`}
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface DepartmentSearchMultiSelectProps {
  departments: Array<{ id: string; name: string; code?: string; isActive?: boolean }>;
  selectedIds: string[];
  onChange: (selectedIds: string[], selectedNames: string[]) => void;
  placeholder?: string;
  name?: string;
  className?: string;
  disabled?: boolean;
  labelId?: string;
}

function DepartmentSearchMultiSelect({
  departments,
  selectedIds,
  onChange,
  placeholder = "Search or select departments...",
  name = "departmentIds",
  className,
  disabled = false,
  labelId,
}: DepartmentSearchMultiSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [isSearching, setIsSearching] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Display only active departments. Do not show deleted or archived departments.
  const activeDepartments = useMemo(() => {
    return departments.filter(
      (d) =>
        Boolean(d.isActive) &&
        !d.name.includes("[Archived") &&
        !d.name.includes("[Deleted")
    );
  }, [departments]);

  const selectedDepartments = useMemo(() => {
    return activeDepartments.filter((d) => selectedIds.includes(d.id));
  }, [activeDepartments, selectedIds]);

  const commaSeparatedText = selectedDepartments.map((d) => d.name).join(", ");

  useEffect(() => {
    if (!isOpen) return;
    const handleClickOutside = (e: MouseEvent | TouchEvent) => {
      if (!containerRef.current?.contains(e.target as Node) && !menuRef.current?.contains(e.target as Node)) {
        setIsOpen(false);
        setIsSearching(false);
        setSearch("");
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setIsOpen(false);
        setIsSearching(false);
        setSearch("");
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

  const query = search.trim().toLowerCase();
  const filtered = query
    ? activeDepartments.filter(
        (d) =>
          d.name.toLowerCase().includes(query) ||
          (d.code && d.code.toLowerCase().includes(query))
      )
    : activeDepartments;

  const handleToggle = (deptId: string) => {
    const nextIds = selectedIds.includes(deptId)
      ? selectedIds.filter((id) => id !== deptId)
      : [...selectedIds, deptId];
    const nextNames = activeDepartments
      .filter((d) => nextIds.includes(d.id))
      .map((d) => d.name);
    onChange(nextIds, nextNames);
  };

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    onChange([], []);
    setSearch("");
    setIsSearching(false);
    inputRef.current?.focus();
  };

  const handleSelectAll = () => {
    const allIds = activeDepartments.map((d) => d.id);
    const allNames = activeDepartments.map((d) => d.name);
    onChange(allIds, allNames);
  };

  return (
    <div ref={containerRef} className={cn("relative w-full", className)}>
      {selectedIds.map((id) => (
        <input key={id} type="hidden" name={name} value={id} />
      ))}
      <input type="hidden" name="department" value={commaSeparatedText} />
      <input type="hidden" name="departmentId" value={selectedIds[0] || ""} />

      <div className="relative flex items-center">
        <input
          ref={inputRef}
          aria-labelledby={labelId}
          type="text"
          value={isSearching ? search : commaSeparatedText}
          disabled={disabled}
          placeholder={isSearching ? commaSeparatedText || placeholder : placeholder}
          title={commaSeparatedText || placeholder}
          onFocus={() => {
            if (!disabled) setIsOpen(true);
          }}
          onClick={() => {
            if (!disabled) setIsOpen(true);
          }}
          onChange={(e) => {
            setIsSearching(true);
            setSearch(e.target.value);
            if (!isOpen) setIsOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setIsOpen(false);
              setIsSearching(false);
              setSearch("");
            }
          }}
          className="field w-full pr-16 truncate"
        />

        <div className="absolute right-2 flex items-center gap-1 text-stone-400">
          {selectedIds.length > 0 && !disabled && (
            <button
              type="button"
              onClick={handleClear}
              className="p-1 hover:text-stone-700 transition rounded"
              title="Clear all selected departments"
              aria-label="Clear all selected departments"
            >
              <X size={14} />
            </button>
          )}
          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              if (isOpen) {
                setIsOpen(false);
                setIsSearching(false);
                setSearch("");
              } else {
                setIsOpen(true);
                inputRef.current?.focus();
              }
            }}
            className="p-1 hover:text-stone-700 transition rounded"
            aria-label="Toggle department list"
          >
            <ChevronDown size={14} className={cn("transition-transform duration-200", isOpen && "rotate-180")} />
          </button>
        </div>
      </div>

      {isOpen && !disabled && (
        <EmployeeFieldPopover anchor={containerRef} popup={menuRef} className="max-h-60 py-1 text-sm">
          {activeDepartments.length > 1 && (
            <div className="flex items-center justify-between border-b border-[#E5EAF2] px-3 py-1.5 text-xs text-[#69768B] bg-[#F5F7FB]">
              <span>
                {selectedIds.length} of {activeDepartments.length} selected
              </span>
              <div className="flex items-center gap-2">
                {selectedIds.length < activeDepartments.length && (
                  <button
                    type="button"
                    onClick={handleSelectAll}
                    className="font-bold text-[#345CF4] hover:underline"
                  >
                    Select all
                  </button>
                )}
                {selectedIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onChange([], [])}
                    className="text-[#69768B] hover:text-[#17243B] hover:underline"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="p-1 space-y-0.5">
            {filtered.length > 0 ? (
              filtered.map((dept) => {
                const isSelected = selectedIds.includes(dept.id);
                return (
                  <label
                    key={dept.id}
                    className={cn(
                      "flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-xs cursor-pointer select-none transition-colors",
                      isSelected
                        ? "bg-[#345CF4]/8 text-[#17243B] font-semibold"
                        : "text-[#69768B] hover:bg-[#F5F7FB] hover:text-[#17243B]"
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => handleToggle(dept.id)}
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
              })
            ) : (
              <div className="p-3 text-center text-xs text-[#8F9CAE]">
                No active departments found
              </div>
            )}
          </div>
        </EmployeeFieldPopover>
      )}
    </div>
  );
}

type EmployeeStageOption = {
  id: string;
  name: string;
  isActive?: boolean;
  departmentId?: string | null;
  departmentIds?: string[];
  subStages?: EmployeeStageOption[];
};

function belongsToDepartment(stage: EmployeeStageOption, departmentId: string, inherits = false) {
  if (stage.departmentIds?.length) return stage.departmentIds.includes(departmentId);
  return stage.departmentId ? stage.departmentId === departmentId : inherits;
}

function getEmployeeDepartmentStages(stages: EmployeeStageOption[] | undefined, departmentId: string | null) {
  if (!departmentId) return [];
  const available = (stage: EmployeeStageOption) =>
    stage.isActive !== false && !stage.name.includes("[Archived") && !stage.name.includes("[Deleted");
  return (stages ?? []).filter((stage) => available(stage) && belongsToDepartment(stage, departmentId))
    .map((stage) => ({
      ...stage,
      subStages: (stage.subStages ?? []).filter((sub) => available(sub) && belongsToDepartment(sub, departmentId, true)),
    }));
}

function getEmployeeStageIds(stages: ReturnType<typeof getEmployeeDepartmentStages>) {
  return {
    stageIds: stages.map(({ id }) => id),
    subStageIds: stages.flatMap(({ subStages }) => subStages.map(({ id }) => id)),
  };
}

function AssignStagesSection({
  stages, selectedStageIds, selectedSubStageIds, onToggleMasterStage, onToggleSubStage,
}: {
  stages: ReturnType<typeof getEmployeeDepartmentStages>;
  selectedStageIds: string[];
  selectedSubStageIds: string[];
  onToggleMasterStage: (stage: EmployeeStageOption) => void;
  onToggleSubStage: (stageId: string, subId: string) => void;
}) {
  return (
    <section aria-labelledby="employee-stages-label" className="min-w-0 space-y-3 sm:col-span-2">
      <h3 id="employee-stages-label" className="text-sm font-semibold text-stone-800">Assigned Stages</h3>
      {stages.length === 0 ? (
        <p className="text-xs text-stone-500">No stages available for this department.</p>
      ) : (
        <div className="flex flex-wrap items-start gap-x-5 gap-y-3">
          {stages.map((stage) => (
            <div key={stage.id} className="flex min-w-0 max-w-full flex-col items-start gap-1.5">
              <button type="button" aria-pressed={selectedStageIds.includes(stage.id)}
                onClick={() => onToggleMasterStage(stage)} className={cn(selectionPillClassName, "min-h-8 px-3 py-1")}>
                {stage.name}
              </button>
              {stage.subStages.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pl-3" role="group" aria-label={`${stage.name} substages`}>
                  {stage.subStages.map((sub) => (
                    <button key={sub.id} type="button" aria-pressed={selectedSubStageIds.includes(sub.id)}
                      onClick={() => onToggleSubStage(stage.id, sub.id)} className={cn(selectionPillClassName, "min-h-7 px-2.5 py-0.5")}>
                      {sub.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function formatRoleLabel(role?: string) {
  if (!role) return "";
  if (role === "SUPER_ADMIN") return "Super Admin";
  if (role === "ADMIN") return "Admin";
  if (role === "CLIENT") return "Client";
  if (role === "EMPLOYEE") return "Employee";
  return role
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function UserRoleBadge({ role }: { role?: string }) {
  const label = formatRoleLabel(role);
  let colorStyles = "bg-stone-50 text-stone-600 ring-stone-200/80";

  if (role === "SUPER_ADMIN") {
    colorStyles = "bg-blue-50 text-blue-700 ring-blue-200/70";
  } else if (role === "ADMIN") {
    colorStyles = "bg-[#E0EFFF] text-[#0043D9] ring-indigo-200/70";
  } else if (role === "CLIENT") {
    colorStyles = "bg-emerald-50 text-emerald-700 ring-emerald-200/70";
  } else if (role === "EMPLOYEE") {
    colorStyles = "bg-blue-50 text-blue-700 ring-blue-200/70";
  }

  return (
    <span
      className={cn(
        "inline-flex items-center rounded-md px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset tracking-normal shrink-0",
        colorStyles,
      )}
    >
      {label}
    </span>
  );
}

type RoleOption = { value: string; label: string; disabled?: boolean };

function RoleDropdown({
  value,
  options,
  onChange,
  labelId,
  disabled = false,
}: {
  value: string;
  options: RoleOption[];
  onChange: (value: string) => void;
  labelId: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.value === value);

  useEffect(() => {
    if (!open) return;
    const closeOnOutsideClick = (event: MouseEvent | TouchEvent) => {
      if (!containerRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); }
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("touchstart", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("touchstart", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative w-full">
      <button
        type="button"
        disabled={disabled}
        aria-labelledby={labelId}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
        className={cn(
          "flex h-10 w-full items-center justify-between rounded-xl border bg-white px-3 text-left text-sm transition-all focus:outline-none focus:ring-2 focus:ring-[#345CF4]/20 focus:border-[#345CF4]",
          open ? "border-[#345CF4] ring-2 ring-[#345CF4]/20" : "border-stone-200 hover:border-stone-300",
          disabled && "cursor-not-allowed bg-stone-50 text-stone-400 opacity-60",
        )}
      >
        <span className={cn("truncate", selected ? "font-medium text-stone-900" : "text-stone-400")}>
          {selected?.label ?? "Select role"}
        </span>
        <ChevronDown size={16} className={cn("shrink-0 text-stone-400 transition-transform duration-150", open && "rotate-180 text-[#345CF4]")} />
      </button>
      {open && !disabled && (
        <EmployeeFieldPopover anchor={containerRef} popup={menuRef} role="listbox" className="max-h-56 p-1.5">
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              role="option"
              aria-selected={option.value === value}
              disabled={option.disabled}
              onClick={() => {
                if (option.disabled) return;
                onChange(option.value);
                setOpen(false);
              }}
              className={cn(
                "flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm transition-colors",
                option.disabled ? "cursor-not-allowed text-stone-400" : "text-stone-700 hover:bg-stone-50 hover:text-stone-900",
                option.value === value && "bg-blue-50/70 font-semibold text-[#345CF4]",
              )}
            >
              <span>{option.label}</span>
              {option.value === value && <Check size={14} className="shrink-0 text-[#345CF4]" />}
            </button>
          ))}
        </EmployeeFieldPopover>
      )}
    </div>
  );
}

const DATE_PICKER_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DATE_PICKER_WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

function formatDatePickerValue(isoDate: string) {
  if (!isoDate) return "Select date";
  const [year, month, day] = isoDate.split("-");
  return `${day}/${month}/${year}`;
}

function JoiningDatePicker({ value, onChange, labelId }: { value: string; onChange: (value: string) => void; labelId: string }) {
  const today = localIsoDate();
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [viewMonth, setViewMonth] = useState(() => parseIsoYearMonth(value || today));
  useEffect(() => {
    if (!open) return;
    const closeOnOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!containerRef.current?.contains(target) && !popupRef.current?.contains(target)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setOpen(false); } };
    document.addEventListener("pointerdown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  const cells = useMemo(() => buildCalendarMonthGrid(viewMonth.year, viewMonth.month), [viewMonth.year, viewMonth.month]);
  const years = useMemo(() => Array.from({ length: 21 }, (_, index) => Number(today.slice(0, 4)) - 10 + index), [today]);
  const selectDate = (isoDate: string) => {
    onChange(isoDate);
    setOpen(false);
  };

  return (
    <div ref={containerRef} className="relative w-full">
      <input type="hidden" name="joiningDate" value={value} />
      <button ref={triggerRef} type="button" aria-labelledby={labelId} aria-haspopup="dialog" aria-expanded={open} onClick={() => { setViewMonth(parseIsoYearMonth(value || today)); setOpen((current) => !current); }} className={cn("flex h-10 w-full items-center justify-between gap-2 rounded-xl border bg-white px-3 text-left text-sm transition-all focus:outline-none focus:ring-2 focus:ring-[#345CF4]/20 focus:border-[#345CF4]", open ? "border-[#345CF4] ring-2 ring-[#345CF4]/20" : "border-stone-200 hover:border-stone-300")}>
        <span className={cn("truncate", value ? "font-medium text-stone-900" : "text-stone-400")}><Calendar size={15} className="mr-2 inline-block text-[#345CF4]" />{formatDatePickerValue(value)}</span>
        <ChevronDown size={16} className={cn("shrink-0 text-stone-400 transition-transform", open && "rotate-180 text-[#345CF4]")} />
      </button>
      {open && (
        <EmployeeFieldPopover anchor={triggerRef} popup={popupRef} width={280} role="dialog" label="Joining date calendar" className="p-2.5">
          <div className="flex items-center justify-between gap-1.5 border-b border-stone-100 pb-2.5">
            <button type="button" onClick={() => setViewMonth((previous) => shiftCalendarMonth(previous.year, previous.month, -1))} className="rounded-md border border-stone-200 p-1 text-stone-600 hover:bg-stone-50" aria-label="Previous month"><ChevronLeft size={14} /></button>
            <div className="flex min-w-0 flex-1 gap-1">
              <select value={viewMonth.month} onChange={(event) => setViewMonth((previous) => ({ ...previous, month: Number(event.target.value) }))} className="min-w-0 flex-1 rounded-md border border-stone-200 bg-white px-1.5 py-1 text-[11px] font-semibold text-stone-800 focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]">
                {DATE_PICKER_MONTHS.map((month, index) => <option key={month} value={index}>{month}</option>)}
              </select>
              <select value={viewMonth.year} onChange={(event) => setViewMonth((previous) => ({ ...previous, year: Number(event.target.value) }))} className="w-16 rounded-md border border-stone-200 bg-white px-1.5 py-1 text-[11px] font-semibold text-stone-800 focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]">
                {years.map((year) => <option key={year} value={year}>{year}</option>)}
              </select>
            </div>
            <button type="button" onClick={() => setViewMonth((previous) => shiftCalendarMonth(previous.year, previous.month, 1))} className="rounded-md border border-stone-200 p-1 text-stone-600 hover:bg-stone-50" aria-label="Next month"><ChevronRight size={14} /></button>
          </div>
          <div className="mt-2.5 grid grid-cols-7 gap-y-0.5">
            {DATE_PICKER_WEEKDAYS.map((day) => <span key={day} className="py-1 text-center text-[10px] font-semibold uppercase text-stone-400">{day}</span>)}
            {cells.map((cell) => {
              const isSelected = cell.isoDate === value;
              const isToday = cell.isoDate === today;
              return <button key={cell.isoDate} type="button" onClick={() => selectDate(cell.isoDate)} aria-label={formatDatePickerValue(cell.isoDate)} aria-pressed={isSelected} className={cn("relative h-8 rounded-lg text-xs transition-colors", cell.inCurrentMonth ? "text-stone-800 hover:bg-stone-100" : "text-stone-300 hover:bg-stone-50", isSelected && "bg-[#345CF4] font-bold text-white hover:bg-[#2347D6]", isToday && !isSelected && "font-bold ring-1 ring-inset ring-[#345CF4]/60")}>{cell.dayOfMonth}</button>;
            })}
          </div>
          <div className="mt-2.5 flex items-center justify-between border-t border-stone-100 pt-2">
            <button type="button" onClick={() => selectDate(today)} className="rounded-md px-1.5 py-1 text-xs font-semibold text-[#345CF4] hover:bg-blue-50">Today</button>
            <span className="text-[11px] font-medium text-stone-500">{value ? formatDatePickerValue(value) : "No date selected"}</span>
          </div>
        </EmployeeFieldPopover>
      )}
    </div>
  );
}

type EmployeeDraftSummary = { id: string; name: string | null };
type EmployeeDraft = {
  id: string;
  version: number;
  form: EmployeeDraftForm;
  documents: { id: string; fileName: string }[];
};

const employeeDraftTextFields = [
  "fullName", "email", "contactNumber", "emergencyContactNumber", "designation", "address",
  "joiningDate", "salary", "bankAccountHolderName", "bankName", "bankAccountNumber", "bankIfscCode", "bankBranchName",
] as const;

export function EmployeesPage({ scope = "employees" }: { scope?: "employees" | "clients" } = {}) {
  const { user: currentUser, plan } = useAuth();
  const navigate = useNavigate();
  const [search, setSearch] = useState("");

  const canViewTracking =
    currentUser?.role === "SUPER_ADMIN" ||
    currentUser?.role === "ADMIN" ||
    Boolean(currentUser?.permissions?.includes("tracking.view"));
  const [items, setItems] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [error, setError] = useState("");
  const canManageAttendance = Boolean(plan?.valid && plan.features.includes("employee_attendance_automation") &&
    (currentUser?.role === "SUPER_ADMIN" || currentUser?.role === "OWNER" ||
      (currentUser?.role === "ADMIN" && currentUser.permissions?.includes("settings.manage"))));
  const [addAttendance, setAddAttendance] = useState<EmployeeAttendanceConfiguration>({});
  const [editAttendance, setEditAttendance] = useState<EmployeeAttendanceConfiguration>({});
  const [addAttendanceValidation, setAddAttendanceValidation] = useState<EmployeeAttendanceValidation>();
  const [editAttendanceValidation, setEditAttendanceValidation] = useState<EmployeeAttendanceValidation>();
  const canManageDrafts = Boolean((currentUser?.role === "SUPER_ADMIN" || currentUser?.role === "ADMIN" || currentUser?.role === "OWNER") &&
    currentUser.permissions?.includes("users.read") && currentUser.permissions?.includes("users.create"));
  const [employeeDrafts, setEmployeeDrafts] = useState<EmployeeDraftSummary[]>([]);
  const [employeeDraft, setEmployeeDraft] = useState<EmployeeDraft | null>(null);
  const [draftToDelete, setDraftToDelete] = useState<EmployeeDraftSummary | null>(null);
  const [deletingDraft, setDeletingDraft] = useState(false);
  const [deleteDraftError, setDeleteDraftError] = useState("");
  const [openAdd, setOpenAdd] = useState(false);
  const [editingUser, setEditingUser] = useState<any | null>(null);
  const [selectedDeptId, setSelectedDeptId] = useState<string | null>(null);
  const [selectedStageIds, setSelectedStageIds] = useState<string[]>([]);
  const [selectedSubStageIds, setSelectedSubStageIds] = useState<string[]>([]);
  const [addFormVersion, setAddFormVersion] = useState(0);
  const [addClientPermissions, setAddClientPermissions] = useState<ClientPortalPermissionValues>({ ...clientPortalNewClientDefaults });
  const [editClientPermissions, setEditClientPermissions] = useState<ClientPortalPermissionValues>({ ...clientPortalCompatibilityDefaults });
  const [originalClientPermissions, setOriginalClientPermissions] = useState<ClientPortalPermissionValues>({ ...clientPortalCompatibilityDefaults });

  const [editSelectedDeptId, setEditSelectedDeptId] = useState<string | null>(null);
  const [editSelectedStageIds, setEditSelectedStageIds] = useState<string[]>([]);
  const [editSelectedSubStageIds, setEditSelectedSubStageIds] = useState<string[]>([]);
  const [profileDocuments, setProfileDocuments] = useState<any[]>([]);
  const [selectedDocumentFiles, setSelectedDocumentFiles] = useState<File[]>([]);
  const [documentsBusy, setDocumentsBusy] = useState(false);
  const [addJoiningDate, setAddJoiningDate] = useState("");
  const [editJoiningDate, setEditJoiningDate] = useState("");
  const openingEdit = useRef(false);
  const [loadingEdit, setLoadingEdit] = useState(false);

  const resetAddForm = () => {
    setEmployeeDraft(null);
    setAddAttendance({});
    setAddAttendanceValidation(undefined);
    setSelectedDeptId(null);
    setSelectedStageIds([]);
    setSelectedSubStageIds([]);
    setSelectedDocumentFiles([]);
    setAddJoiningDate("");
    setAddClientPermissions({ ...clientPortalNewClientDefaults });
  };

  const changeDepartment = (departmentId: string | null, editing: boolean) => {
    const currentId = editing ? editSelectedDeptId : selectedDeptId;
    if (departmentId === currentId) return;
    (editing ? setEditSelectedDeptId : setSelectedDeptId)(departmentId);
    if (editing && departmentId && !allStages) return;

    const { stageIds, subStageIds } = getEmployeeStageIds(getEmployeeDepartmentStages(allStages, departmentId));
    const setStages = editing ? setEditSelectedStageIds : setSelectedStageIds;
    const setSubStages = editing ? setEditSelectedSubStageIds : setSelectedSubStageIds;
    setStages((previous) => previous.filter((id) => stageIds.includes(id)));
    setSubStages((previous) => previous.filter((id) => subStageIds.includes(id)));
  };

  const handleToggleMasterStage = (stage: EmployeeStageOption) => {
    const isMasterSelected = selectedStageIds.includes(stage.id);
    const subIds = (stage.subStages || []).map((s) => s.id);
    if (isMasterSelected) {
      setSelectedStageIds((prev) => prev.filter((id) => id !== stage.id));
      setSelectedSubStageIds((prev) => prev.filter((id) => !subIds.includes(id)));
    } else {
      setSelectedStageIds((prev) => [...prev, stage.id]);
    }
  };

  const handleToggleSubStage = (stageId: string, subId: string) => {
    const isSubSelected = selectedSubStageIds.includes(subId);
    if (isSubSelected) {
      setSelectedSubStageIds((prev) => prev.filter((id) => id !== subId));
    } else {
      setSelectedSubStageIds((prev) => [...prev, subId]);
      if (!selectedStageIds.includes(stageId)) {
        setSelectedStageIds((prev) => [...prev, stageId]);
      }
    }
  };

  const handleEditToggleMasterStage = (stage: EmployeeStageOption) => {
    const isMasterSelected = editSelectedStageIds.includes(stage.id);
    const subIds = (stage.subStages || []).map((s) => s.id);
    if (isMasterSelected) {
      setEditSelectedStageIds((prev) => prev.filter((id) => id !== stage.id));
      setEditSelectedSubStageIds((prev) => prev.filter((id) => !subIds.includes(id)));
    } else {
      setEditSelectedStageIds((prev) => [...prev, stage.id]);
    }
  };

  const handleEditToggleSubStage = (stageId: string, subId: string) => {
    const isSubSelected = editSelectedSubStageIds.includes(subId);
    if (isSubSelected) {
      setEditSelectedSubStageIds((prev) => prev.filter((id) => id !== subId));
    } else {
      setEditSelectedSubStageIds((prev) => [...prev, subId]);
      if (!editSelectedStageIds.includes(stageId)) {
        setEditSelectedStageIds((prev) => [...prev, stageId]);
      }
    }
  };

  const [addFormRole, setAddFormRole] = useState<string>(scope === "clients" ? "CLIENT" : "EMPLOYEE");
  const [editFormRole, setEditFormRole] = useState<string>("EMPLOYEE");
  const [addFormModules, setAddFormModules] = useState<string[]>([]);
  const [editFormModules, setEditFormModules] = useState<string[]>([]);

  const openEditModal = async (item: any) => {
    if (openingEdit.current) return;
    openingEdit.current = true;
    setLoadingEdit(true);
    setError("");
    try {
      if (item.role === "CLIENT") {
        if (item.clientId) {
          const result = await api<{ permissions: ClientPortalPermissionValues }>(`/admin/clients/${item.clientId}/permissions`);
          setEditClientPermissions(result.permissions);
          setOriginalClientPermissions(result.permissions);
        }
        setEditingUser(item);
        return;
      }

      const [details, stages, documents] = await Promise.all([
        api<{ departmentNames: string | null; departmentId: string | null; requiresDepartmentSelection: boolean;
          salaryPaise: number | null; joiningDate: string | null; bankAccountHolderName: string | null }>(`/admin/users/${item.id}/employee-form`),
        item.employeeId ? api<{ assignedStageTemplateIds: string[]; assignedSubStageTemplateIds: string[] }>(`/admin/employees/${item.employeeId}/stages`) : null,
        api<{ items: any[] }>(`/admin/users/${item.id}/documents`).catch((reason) => {
          setError(reason instanceof Error ? reason.message : "Unable to load profile documents");
          return { items: [] };
        }),
      ]);
      const name = details.departmentNames?.trim().toLowerCase();
      const namedDepartment = name && departments.find((d) => d.name.toLowerCase() === name);
      const formDepartmentId = details.requiresDepartmentSelection ? null
        : (details.departmentId ?? namedDepartment?.id ?? null);
      const stageTemplateIds = stages?.assignedStageTemplateIds ?? item.stageTemplateIds ?? [];
      const subStageTemplateIds = stages?.assignedSubStageTemplateIds ?? [];

      setEditAttendance({});
      setEditAttendanceValidation(undefined);
      setProfileDocuments(documents.items);
      setSelectedDocumentFiles([]);
      setEditJoiningDate(details.joiningDate ?? "");
      setEditFormRole(item.role);
      const storedModules: string[] = item.moduleIds ?? getDefaultModulesForPlanAndRole(item.role, plan?.name);
      const workspaceOptions = getEmployeeAccessGroups(plan, item.role).flatMap(({ options }) => options)
        .map(({ id }) => id).filter(isWorkspaceModule);
      const moduleIds = [...new Set([...storedModules.filter((id) => !isWorkspaceModule(id)),
        ...workspaceOptions.filter((id) => hasWorkspaceModule({ role: item.role, modules: storedModules }, id))])];
      setEditFormModules(moduleIds);
      setEditSelectedDeptId(formDepartmentId);
      setEditSelectedStageIds(stageTemplateIds);
      setEditSelectedSubStageIds(subStageTemplateIds);
      setEditingUser({ ...item, ...details, formDepartmentId, stageTemplateIds, subStageTemplateIds, moduleIds });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to load employee details");
    } finally {
      openingEdit.current = false;
      setLoadingEdit(false);
    }
  };
  const [allStages, setAllStages] = useState<EmployeeStageOption[]>();
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string>("");
  const [generatedCredentials, setGeneratedCredentials] = useState<{
    title: string;
    subtitle: string;
    userName: string;
    email: string;
    password: string;
    mustChangePassword?: boolean;
  } | null>(null);
  const [copiedCredentials, setCopiedCredentials] = useState(false);
  const [showCredPassword, setShowCredPassword] = useState(true);
  const [userToDelete, setUserToDelete] = useState<any | null>(null);
  const [isDeletingUser, setIsDeletingUser] = useState(false);
  const [deleteUserError, setDeleteUserError] = useState<string | null>(null);

  const load = () =>
    api<{ items: any[] }>(`/admin/users?scope=${scope}`)
      .then((result) => setItems(result.items))
      .catch((reason) => setError(reason.message));

  const loadDrafts = () => api<{ items: EmployeeDraftSummary[] }>("/admin/employee-drafts")
    .then((result) => setEmployeeDrafts(result.items))
    .catch((reason) => setError(reason instanceof Error ? reason.message : "Unable to load employee drafts."));

  useEffect(() => {
    if (scope === "employees" && canManageDrafts) void loadDrafts();
  }, [scope, canManageDrafts]);

  const openEmployeeDraft = async (id: string) => {
    if (openingEdit.current) return;
    openingEdit.current = true;
    setLoadingEdit(true);
    setError("");
    setSuccessNotice("");
    try {
      const draft = await api<EmployeeDraft>(`/admin/employee-drafts/${id}`);
      resetAddForm();
      setEmployeeDraft(draft);
      setSelectedDeptId(draft.form.departmentId ?? null);
      setSelectedStageIds(draft.form.stageTemplateIds ?? []);
      setSelectedSubStageIds(draft.form.subStageTemplateIds ?? []);
      setAddJoiningDate(draft.form.joiningDate ?? "");
      setAddAttendance(draft.form.attendanceConfiguration ?? {});
      setAddFormRole(draft.form.role);
      setAddFormModules(draft.form.moduleIds ?? getDefaultModulesForPlanAndRole(draft.form.role, plan?.name));
      setOpenAdd(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to open the employee draft.");
    } finally {
      openingEdit.current = false;
      setLoadingEdit(false);
    }
  };

  const persistEmployeeDraft = async (data: FormData) => {
    const form: EmployeeDraftForm = {
      ...Object.fromEntries(employeeDraftTextFields.map((field) => [field, String(data.get(field) ?? "")])),
      departmentId: selectedDeptId,
      stageTemplateIds: selectedStageIds,
      subStageTemplateIds: selectedSubStageIds,
      role: addFormRole === "ADMIN" ? "ADMIN" : "EMPLOYEE",
      moduleIds: addFormModules,
      attendanceConfiguration: addAttendance,
      attendanceVerificationDefaultsOff: employeeDraft ? employeeDraft.form.attendanceVerificationDefaultsOff : true,
    };
    const payload = new FormData();
    payload.set("draft", JSON.stringify({
      form, version: employeeDraft?.version, documentIds: employeeDraft?.documents.map(({ id }) => id) ?? [],
    }));
    selectedDocumentFiles.forEach((file) => payload.append("file", file));
    const url = employeeDraft ? `/admin/employee-drafts/${employeeDraft.id}` : "/admin/employee-drafts";
    const saved = await api<Omit<EmployeeDraft, "form">>(url, { method: employeeDraft ? "PUT" : "POST", body: payload });
    return { ...saved, form };
  };

  const saveEmployeeDraft = async (data: FormData) => {
    await persistEmployeeDraft(data);

    setOpenAdd(false);
    resetAddForm();
    setError("");
    setSuccessNotice("Employee draft saved.");
    await loadDrafts();
  };

  const deleteEmployeeDraft = async () => {
    if (!draftToDelete || deletingDraft) return;
    setDeletingDraft(true);
    setDeleteDraftError("");
    try {
      await api(`/admin/employee-drafts/${draftToDelete.id}`, { method: "DELETE" });
      setDraftToDelete(null);
      setError("");
      setSuccessNotice("Employee draft deleted.");
      await loadDrafts();
    } catch (reason) {
      setDeleteDraftError(reason instanceof Error ? reason.message : "Unable to delete the employee draft.");
    } finally {
      setDeletingDraft(false);
    }
  };

  const loadDepartments = () =>
    api<{ items: any[] }>("/admin/departments?activeOnly=true")
      .then((result) => setDepartments((result.items || []).filter((d: any) => d.isActive !== false)))
      .catch(() => { });

  const loadStages = () =>
    api<{ items: EmployeeStageOption[] }>("/admin/stage-templates")
      .then((result) => setAllStages(result.items))
      .catch(() => { });

  useEffect(() => {
    void loadDepartments();
    void loadStages();
  }, []);

  useEffect(() => { void load(); }, [scope]);

  const employees = items.filter(
    (item) =>
      item.role !== "SUPER_ADMIN" &&
      item.role !== "OWNER" &&
      item.role !== "CLIENT" &&
      item.employmentStatus !== "INACTIVE" &&
      item.isActive !== 0 &&
      item.isActive !== false,
  );
  const clients = items.filter(
    (item) => item.role === "CLIENT",
  );
  const displayedItems = scope === "employees" ? employees : clients;
  const filteredDisplayedItems = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return displayedItems;
    return displayedItems.filter((item) => [
      item.displayName,
      item.fullName,
      item.email,
      item.contactNumber,
      item.clientContactNumber,
      item.designation,
      item.role,
    ].some((value) => String(value || "").toLowerCase().includes(query)));
  }, [displayedItems, search]);

  const submitCreate = async (data: FormData) => {
    const isAdministrator = addFormRole === "ADMIN";
    const role = isAdministrator ? "ADMIN" : addFormRole;
    const eligibleModules = new Set<string>(getEmployeeAccessGroups(plan, role).flatMap(({ options }) => options.map(({ id }) => id)));

    const payload: Record<string, any> = {
      fullName: String(data.get("fullName") || "").trim(),
      email: String(data.get("email") || "").trim(),
      departmentId: selectedDeptId,
      employeeForm: true,
      role,
      moduleIds: addFormModules.filter((id) => eligibleModules.has(id)),
      address: String(data.get("address") || "").trim() || null,
    };

    const contactNumber = String(data.get("contactNumber") || "").trim();
    const designation = String(data.get("designation") || "").trim();
    if (contactNumber) payload.contactNumber = contactNumber;
    if (designation) payload.designation = designation;
    for (const field of ["emergencyContactNumber", "bankAccountHolderName", "bankAccountNumber", "bankName", "bankIfscCode", "bankBranchName"]) {
      const value = String(data.get(field) || "").trim();
      payload[field] = value || null;
    }
    {
      payload.salaryPaise = readMonthlySalary(data);
      payload.joiningDate = (data.get("joiningDate") ? String(data.get("joiningDate")).trim() : "") || new Date().toISOString().split("T")[0];
      const { stageIds, subStageIds } = getEmployeeStageIds(getEmployeeDepartmentStages(allStages, selectedDeptId));
      payload.stageTemplateIds = selectedStageIds.filter((id) => stageIds.includes(id));
      payload.subStageTemplateIds = selectedSubStageIds.filter((id) => subStageIds.includes(id));
    }

    if (canManageAttendance && Object.keys(addAttendance).length) payload.attendanceConfiguration = addAttendance;
    let completingDraft = employeeDraft;
    if (completingDraft && selectedDocumentFiles.length) {
      completingDraft = await persistEmployeeDraft(data);
      setEmployeeDraft(completingDraft);
      setSelectedDocumentFiles([]);
    }
    const res = await api<{
      id: string;
      employeeId?: string;
      temporaryPassword?: string;
      setupToken?: string;
      setupUrl?: string;
      alreadyCompleted?: boolean;
    }>("/admin/users", {
      method: "POST",
      body: JSON.stringify({
        ...payload, mustChangePassword: false,
        draftCompletion: completingDraft ? {
          id: completingDraft.id, version: completingDraft.version,
          documentIds: completingDraft.documents.map(({ id }) => id),
        } : undefined,
      }),
    });
    return {
      userId: res.id,
      skipDocumentUpload: Boolean(completingDraft),
      complete: async () => {
        setError("");
        setSuccessNotice(res.alreadyCompleted ? "This draft has already been completed."
          : isAdministrator ? "Administrator created successfully." : "Employee created successfully.");
        setOpenAdd(false);
        resetAddForm();
        setAddFormRole("EMPLOYEE");
        setAddFormModules([]);
        await Promise.all([load(), ...(completingDraft ? [loadDrafts()] : [])]);
        if (res.alreadyCompleted) return;
        window.scrollTo({ top: 0, behavior: "smooth" });
        const initialPassword = res.temporaryPassword || payload.email;
        setGeneratedCredentials({
          title: isAdministrator ? "Administrator Created Successfully" : "Employee Created Successfully",
          subtitle: isAdministrator
            ? "Please copy and share these login credentials with the user."
            : "The employee's registered email address has been set as their permanent password. They can change it anytime from their profile settings.",
          userName: payload.fullName,
          email: payload.email,
          password: initialPassword,
          mustChangePassword: false,
        });
      },
    };
  };

  const submitCreateClient = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    setSuccessNotice("");
    const data = new FormData(event.currentTarget);
    const fullName = String(data.get("fullName") || "").trim();
    const email = String(data.get("email") || "").trim();
    const contactNumber = String(data.get("contactNumber") || "").trim();
    const address = String(data.get("address") || "").trim();

    try {
      const res = await api<{
        id: string;
        clientId?: string;
        temporaryPassword?: string;
        clientCode?: string;
        setupToken?: string;
        setupUrl?: string;
      }>("/admin/clients", {
        method: "POST",
        body: JSON.stringify({ fullName, email, contactNumber, address: address || undefined, permissions: addClientPermissions }),
      });
      setError("");
      const initialPassword = res.temporaryPassword || email;
      setSuccessNotice(`Client registered successfully. Login credentials: Email: ${email}`);
      setOpenAdd(false);
      setAddFormRole("CLIENT");
      setAddFormModules(getDefaultModulesForPlanAndRole("CLIENT", plan?.name));
      await load();
      window.scrollTo({ top: 0, behavior: "smooth" });
      setGeneratedCredentials({
        title: "Client Registered Successfully",
        subtitle: "Please copy and share these credentials with the client.",
        userName: fullName,
        email,
        password: initialPassword,
        mustChangePassword: false,
      });
    } catch (reason) {
      setSuccessNotice("");
      setError(reason instanceof Error ? reason.message : "Unable to register client");
    }
  };

  const submitEditClient = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingUser?.clientId) return;
    setError("");
    setSuccessNotice("");
    const data = new FormData(event.currentTarget);
    try {
      const changed = JSON.stringify(editClientPermissions) !== JSON.stringify(originalClientPermissions);
      if (changed) {
        const impact = await api<{ projectApprovals: number; stageApprovals: number; documentApprovals: number; restrictedAccess: string[] }>(`/admin/clients/${editingUser.clientId}/permissions/impact`, {
          method: "POST",
          body: JSON.stringify({ permissions: editClientPermissions }),
        });
        const effects = [
          impact.projectApprovals ? `${impact.projectApprovals} pending project approval(s) will return to internal review` : "",
          impact.stageApprovals ? `${impact.stageApprovals} pending stage approval(s) will return to internal review` : "",
          impact.documentApprovals ? `${impact.documentApprovals} pending document approval(s) will be routed internally` : "",
          impact.restrictedAccess.length ? "Selected client portal access will be removed immediately" : "",
        ].filter(Boolean);
        if (effects.length && !window.confirm(`Confirm permission changes:\n\n${effects.join(".\n")}\n\nNo project, stage, document, or payment will be automatically approved.`)) return;
      }
      await api(`/admin/clients/${editingUser.clientId}`, {
        method: "PATCH",
        body: JSON.stringify({
          fullName: String(data.get("displayName") || "").trim(),
          contactNumber: String(data.get("contactNumber") || editingUser.clientContactNumber || "").trim(),
          permissions: editClientPermissions,
        }),
      });
      setEditingUser(null);
      setSuccessNotice("Client and portal permissions updated successfully.");
      await load();
      window.dispatchEvent(new Event("client-permissions-updated"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update client");
    }
  };

  const submitEdit = async (data: FormData) => {
    if (editingUser.requiresDepartmentSelection && !editSelectedDeptId) {
      throw new ApiClientError("Select one department before saving this employee.", 422, "EMPLOYEE_DEPARTMENT_SELECTION_REQUIRED");
    }
    const departmentChanged = editSelectedDeptId !== editingUser.formDepartmentId;
    const stagesChanged = allStages && (
      JSON.stringify(editSelectedStageIds) !== JSON.stringify(editingUser.stageTemplateIds) ||
      JSON.stringify(editSelectedSubStageIds) !== JSON.stringify(editingUser.subStageTemplateIds)
    );
    const { stageIds, subStageIds } = getEmployeeStageIds(getEmployeeDepartmentStages(allStages, editSelectedDeptId));
    const validStageTemplateIds = editSelectedStageIds.filter((id) => stageIds.includes(id));
    const validSubStageTemplateIds = editSelectedSubStageIds.filter((id) => subStageIds.includes(id));

    const changedOptional = (name: string) => {
      const value = String(data.get(name) ?? "").trim() || null;
      return value === (editingUser[name] || null) ? undefined : value;
    };
    const salaryPaise = readMonthlySalary(data);
    const originalModules: string[] = editingUser.moduleIds;
    const moduleAccessChanges = {
      add: editFormModules.filter((id) => !originalModules.includes(id)),
      remove: originalModules.filter((id) => !editFormModules.includes(id)),
    };
    // A change to a legacy parent leaves the independently displayed child as selected in the form.
    if (!originalModules.includes("workspace_access_explicit")) {
      for (const [parent, child] of [["projects", "gallery"], ["user_management", "clients"]]) {
        if (!parent || !child || originalModules.includes(parent) === editFormModules.includes(parent)) continue;
        const changes = editFormModules.includes(child) ? moduleAccessChanges.add : moduleAccessChanges.remove;
        if (!changes.includes(child)) changes.push(child);
      }
    }
    await api(`/admin/users/${editingUser.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        displayName: String(data.get("displayName") || "").trim(),
        contactNumber: changedOptional("contactNumber"),
        designation: changedOptional("designation"),
        address: changedOptional("address"),
        emergencyContactNumber: changedOptional("emergencyContactNumber"),
        bankAccountNumber: changedOptional("bankAccountNumber"),
        bankAccountHolderName: changedOptional("bankAccountHolderName"),
        bankName: changedOptional("bankName"),
        bankIfscCode: changedOptional("bankIfscCode"),
        bankBranchName: changedOptional("bankBranchName"),
        salaryPaise: salaryPaise !== editingUser.salaryPaise ? salaryPaise : undefined,
        employeeForm: editingUser.employeeId ? true : undefined,
        joiningDate: editJoiningDate && editJoiningDate !== editingUser.joiningDate ? editJoiningDate : undefined,
        attendanceConfiguration: canManageAttendance && editingUser.employeeId &&
          !["OWNER", "SUPER_ADMIN", "CLIENT"].includes(editFormRole) && Object.keys(editAttendance).length ? editAttendance : undefined,
        departmentId: departmentChanged || (stagesChanged && !editingUser.departmentId && editSelectedDeptId) ? editSelectedDeptId : undefined,
        role: editFormRole !== editingUser.role ? editFormRole : undefined,
        moduleAccessChanges: moduleAccessChanges.add.length || moduleAccessChanges.remove.length ? moduleAccessChanges : undefined,
        stageTemplateIds: (!stagesChanged || editFormRole === "CLIENT") ? undefined : validStageTemplateIds,
        subStageTemplateIds: (!stagesChanged || editFormRole === "CLIENT") ? undefined : validSubStageTemplateIds,
      }),
    });
    return {
      userId: editingUser.id,
      complete: async () => {
        setEditingUser(null);
        setError("");
        setSuccessNotice("Employee updated successfully.");
        await load();
        await loadDepartments();
      },
    };
  };

  const toggleUserStatus = async (item: any) => {
    setError("");
    setSuccessNotice("");
    const disabled = Boolean(item.isActive);
    try {
      await api(`/admin/users/${item.id}/disable`, {
        method: "POST",
        body: JSON.stringify({ disabled }),
      });
      setError("");
      await load();
    } catch (reason) {
      setSuccessNotice("");
      setError(reason instanceof Error ? reason.message : "Unable to update user status");
    }
  };

  const resetPassword = async (item: any) => {
    const targetId = item.userId || item.id;
    if (!targetId) return;
    const userEmail = item.email;
    setResettingId(targetId);
    setError("");
    setSuccessNotice("");

    try {
      await api(`/admin/users/${targetId}/reset-password`, {
        method: "POST",
        body: JSON.stringify({ password: userEmail, isPermanent: true }),
      });
      setSuccessNotice(`Password reset successfully for ${userEmail}.`);
      window.scrollTo({ top: 0, behavior: "smooth" });
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Password reset failed");
    } finally {
      setResettingId(null);
    }
  };

  const uploadDocumentsForUser = async (userId: string, files: File[]) => {
    if (files.length === 0) return;
    const formData = new FormData();
    files.forEach((file) => formData.append("file", file));
    await api(`/admin/users/${userId}/documents`, { method: "POST", body: formData });
  };

  const removeProfileDocument = async (documentId: string) => {
    if (!editingUser || !window.confirm("Remove this document?")) return;
    setDocumentsBusy(true);
    try {
      await api(`/admin/users/${editingUser.id}/documents/${documentId}`, { method: "DELETE" });
      setProfileDocuments((documents) => documents.filter((document) => document.id !== documentId));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to remove document");
    } finally {
      setDocumentsBusy(false);
    }
  };

  const isSuperAdmin = currentUser?.role === "SUPER_ADMIN";
  const canManageEmployeeAdmins = isSuperAdmin || currentUser?.role === "OWNER";

  const renderProfilePhoto = () => (
    <div className="sm:col-span-2 border-b border-stone-100 pb-3">
      <span className="label">Profile Photo</span>
      <ProfilePhotoUpload
        currentAvatarUrl={editingUser.avatarUrl}
        displayName={editingUser.displayName || editingUser.fullName || "User"}
        targetUserId={editingUser.userId || editingUser.id}
        onPhotoUpdated={(newUrl) => {
          setEditingUser((prev: any) => prev ? { ...prev, avatarUrl: newUrl } : null);
          void load();
        }}
      />
    </div>
  );

  const renderAccountActions = (confirmDiscard = () => true) => (
    <div className="sm:col-span-2 space-y-2 border-t border-stone-100 pt-3">
      <span className="text-xs font-semibold uppercase tracking-wider text-stone-500 block">
        Account Actions
      </span>
      <div className="flex flex-wrap items-center gap-2">
        {Boolean(editingUser.employeeId) && canViewTracking && (
          <Button
            type="button"
            variant="secondary"
            onClick={() => { if (confirmDiscard()) navigate(`/live-location?tab=timeline&employeeId=${encodeURIComponent(editingUser.employeeId!)}`); }}
            className="h-8 px-3 text-xs gap-1.5"
            title="Track Employee"
          >
            <MapPin size={13} /> Track Employee
          </Button>
        )}
        {currentUser?.id !== editingUser.id && (
          <Button
            type="button"
            variant="secondary"
            onClick={async () => {
              await toggleUserStatus(editingUser);
              setEditingUser((prev: any) => prev ? { ...prev, isActive: !prev.isActive } : null);
            }}
            className="h-8 px-3 text-xs"
          >
            {editingUser.isActive ? "Deactivate User" : "Activate User"}
          </Button>
        )}
        {currentUser?.id !== editingUser.id && (
          <Button
            type="button"
            variant="secondary"
            onClick={() => void resetPassword(editingUser)}
            disabled={resettingId === (editingUser.userId || editingUser.id)}
            className="h-8 px-3 text-xs gap-1.5"
          >
            <KeyRound size={13} />
            {resettingId === (editingUser.userId || editingUser.id) ? "Resetting..." : "Reset Password"}
          </Button>
        )}
      </div>
    </div>
  );

  const renderEmployeeForm = (editing: boolean) => {
    const employee = editing ? editingUser : null;
    const draft = editing ? null : employeeDraft;
    const draftForm = draft?.form;
    const role = editing ? editFormRole : addFormRole;
    const roleChanged = editing ? setEditFormRole : setAddFormRole;
    const modules = editing ? editFormModules : addFormModules;
    const modulesChanged = editing ? setEditFormModules : setAddFormModules;
    const departmentId = editing ? editSelectedDeptId : selectedDeptId;
    const requiresDepartmentSelection = Boolean(employee?.requiresDepartmentSelection);
    const departmentOptions = departments.filter((d) => Boolean(d.isActive) &&
      !d.name.includes("[Archived") && !d.name.includes("[Deleted"))
      .map((d) => ({ value: d.id, label: d.name }));
    const selectedDepartment = departmentOptions.find((option) => option.value === departmentId);
    if (departmentId && !selectedDepartment && employee?.departmentNames) {
      departmentOptions.unshift({ value: departmentId, label: employee.departmentNames });
    }
    const attendanceAvailable = canManageAttendance && (!editing || Boolean(employee.employeeId));
    const showAttendance = attendanceAvailable && !["SUPER_ADMIN", "CLIENT"].includes(role);
    const administrator = role === "SUPER_ADMIN" || role === "OWNER";
    const attendanceValidation = editing ? editAttendanceValidation : addAttendanceValidation;
    const documents = (markDirty: () => void) => (
      <div className="space-y-2 border-t border-stone-100 pt-3 sm:col-span-2">
        <div className="flex items-center gap-1">
          <label htmlFor="employee-documents" className="label mb-0">Documents</label>
          <PolicyInfo label="Document upload help" text="PDF, JPG, JPEG and PNG files. Authorized user-management staff can access uploaded files." />
        </div>
        <input id="employee-documents" type="file" multiple accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            setSelectedDocumentFiles((existing) => {
              const combined = [...existing, ...files];
              return combined.filter((file, index) => combined.findIndex((candidate) =>
                candidate.name === file.name && candidate.size === file.size && candidate.lastModified === file.lastModified) === index);
            });
            event.currentTarget.value = "";
          }}
          className="block w-full text-sm text-stone-600 file:mr-3 file:rounded-lg file:border-0 file:bg-stone-100 file:px-3 file:py-2 file:text-sm file:font-medium file:text-stone-700 hover:file:bg-stone-200" />
        {selectedDocumentFiles.map((file, index) => (
          <div key={`${file.name}-${file.size}-${file.lastModified}`} className="flex items-center justify-between gap-2 rounded-lg bg-blue-50/60 px-3 py-2 text-xs text-stone-700">
            <span className="truncate">{file.name}</span>
            <button type="button" className="shrink-0 text-stone-500 hover:text-red-600"
              aria-label={`Remove ${file.name}`}
              onClick={() => setSelectedDocumentFiles((files) => files.filter((_, fileIndex) => fileIndex !== index))}>Remove</button>
          </div>
        ))}
        {draft?.documents.map((document) => (
          <div key={document.id} className="flex items-center justify-between gap-2 rounded-lg border border-stone-200 px-3 py-2 text-xs">
            <span className="truncate text-stone-700">{document.fileName}</span>
            <span className="flex shrink-0 items-center gap-2">
              <a className="text-[#345CF4] hover:underline" target="_blank" rel="noreferrer"
                href={`/api/admin/employee-drafts/${draft.id}/documents/${document.id}/download`}>Download</a>
              <button type="button" className="text-red-600 hover:underline" aria-label={`Remove ${document.fileName}`}
                onClick={() => {
                  markDirty();
                  setEmployeeDraft({ ...draft, documents: draft.documents.filter(({ id }) => id !== document.id) });
                }}>Remove</button>
            </span>
          </div>
        ))}
        {editing && profileDocuments.map((document) => (
          <div key={document.id} className="flex items-center justify-between gap-2 rounded-lg border border-stone-200 px-3 py-2 text-xs">
            <span className="truncate text-stone-700">{document.fileName}</span>
            <span className="flex shrink-0 items-center gap-2">
              <a className="text-[#345CF4] hover:underline" href={`/api/admin/users/${employee.id}/documents/${document.id}/download`}
                target="_blank" rel="noreferrer">Download</a>
              <button type="button" className="text-red-600 hover:underline" aria-label={`Remove ${document.fileName}`}
                onClick={() => void removeProfileDocument(document.id)} disabled={documentsBusy}>Remove</button>
            </span>
          </div>
        ))}
      </div>
    );

    function renderPanel(panel: EmployeeFormTab, markDirty: () => void, confirmDiscard: () => boolean, errors: EmployeeFieldErrors) {
      switch (panel) {
        case "basic":
          return <>
            {editing && renderProfilePhoto()}
            <Field label="Full Name" name={editing ? "displayName" : "fullName"} showRequiredMarker
              validationError={errors[editing ? "displayName" : "fullName"]?.message} defaultValue={employee?.displayName || employee?.fullName || draftForm?.fullName} />
            {editing
              ? <label><span className="label">Email</span><Input type="email" value={employee.email || ""} disabled /></label>
              : <Field label="Email" name="email" type="email" showRequiredMarker validationError={errors.email?.message} defaultValue={draftForm?.email} />}
            <Field label="Contact Number" name="contactNumber" optional={editing || administrator} showRequiredMarker
              validationError={errors.contactNumber?.message} defaultValue={employee?.contactNumber ?? draftForm?.contactNumber} />
            <Field label="Emergency Contact Number" name="emergencyContactNumber" optional defaultValue={employee?.emergencyContactNumber ?? draftForm?.emergencyContactNumber} />
            <Field label="Address" name="address" optional multiline autoComplete="street-address" defaultValue={employee?.address ?? draftForm?.address} />
            <div>
              <span className="label" id="employee-joining-date-label">Joining Date</span>
              <JoiningDatePicker labelId="employee-joining-date-label" value={editing ? editJoiningDate : addJoiningDate} onChange={(date) => {
                markDirty();
                (editing ? setEditJoiningDate : setAddJoiningDate)(date);
              }} />
            </div>
            <div className="min-w-0">
              <div className="flex items-start justify-between gap-2">
                <label className="label" htmlFor="employee-department">
                  Department{requiresDepartmentSelection && <span aria-hidden="true" className="ml-1 text-red-600">*</span>}
                </label>
                {departmentId && !requiresDepartmentSelection && (
                  <button type="button" aria-label="Clear department" className="text-xs font-medium text-slate-600 hover:text-blue-700"
                    onClick={() => { markDirty(); changeDepartment(null, editing); }}>Clear</button>
                )}
              </div>
              <ModernSelect id="employee-department" value={departmentId ?? ""}
                options={departmentOptions} placeholder="Select a department"
                invalid={Boolean(errors.departmentId)}
                onChange={(id) => {
                  markDirty();
                  changeDepartment(id || null, editing);
                }} />
              {errors.departmentId && (
                <p className="mt-1 text-xs text-red-700">
                  {employee.departmentNames && `Saved department: ${employee.departmentNames}. `}
                  {errors.departmentId.message}
                </p>
              )}
            </div>
            <Field label="Designation" name="designation" optional={editing || administrator} showRequiredMarker
              validationError={errors.designation?.message} defaultValue={employee?.designation ?? draftForm?.designation} />
            {selectedDepartment && ((editing && role !== "CLIENT") || (!editing && role !== "ADMIN")) && (
              <AssignStagesSection stages={getEmployeeDepartmentStages(allStages, departmentId)}
                selectedStageIds={editing ? editSelectedStageIds : selectedStageIds}
                selectedSubStageIds={editing ? editSelectedSubStageIds : selectedSubStageIds}
                onToggleMasterStage={(stage) => { markDirty(); (editing ? handleEditToggleMasterStage : handleToggleMasterStage)(stage); }}
                onToggleSubStage={(stage, sub) => { markDirty(); (editing ? handleEditToggleSubStage : handleToggleSubStage)(stage, sub); }} />
            )}
          </>;
        case "salary":
          return <>
            <Field label="Monthly Salary (INR)" name="salary" type="number" optional={!editing && administrator} showRequiredMarker
              validationError={errors.salary?.message}
              defaultValue={employee?.salaryPaise != null ? String(Number(employee.salaryPaise) / 100) : draftForm?.salary} />
            <Field label="Account Holder Name" name="bankAccountHolderName" optional defaultValue={employee?.bankAccountHolderName ?? draftForm?.bankAccountHolderName} />
            <Field label="Bank Name" name="bankName" optional defaultValue={employee?.bankName ?? draftForm?.bankName} />
            <Field label="Account Number" name="bankAccountNumber" optional defaultValue={employee?.bankAccountNumber ?? draftForm?.bankAccountNumber} />
            <Field label="IFSC Code" name="bankIfscCode" optional defaultValue={employee?.bankIfscCode ?? draftForm?.bankIfscCode} />
            <Field label="Branch Name" name="bankBranchName" optional defaultValue={employee?.bankBranchName ?? draftForm?.bankBranchName} />
          </>;
        case "attendance":
          return attendanceAvailable && (
            <div className="min-w-0 sm:col-span-2">
              <EmployeeAttendanceConfigurationSection employeeId={employee?.employeeId} enabled={showAttendance}
                onValidationChange={editing ? setEditAttendanceValidation : setAddAttendanceValidation}
                shiftError={errors.shiftId?.message} workplaceError={errors.workplaceIds?.message}
                initialChanges={draftForm?.attendanceConfiguration}
                verificationDefaultsOff={!editing && (!draftForm || draftForm.attendanceVerificationDefaultsOff)}
                onChange={(changes) => {
                  markDirty();
                  (editing ? setEditAttendance : setAddAttendance)(changes);
                }} />
            </div>
          );
        case "access":
          return <>
            <div>
              <span className="label" id="employee-role-label">Role</span>
              <RoleDropdown labelId="employee-role-label" value={role} options={[
                ...(employee?.role === "SUPER_ADMIN" ? [{ value: "SUPER_ADMIN", label: "Super Administrator (Protected)", disabled: true }] : []),
                { value: "EMPLOYEE", label: "Employee" },
                ...((canManageEmployeeAdmins || employee?.role === "ADMIN") ? [{ value: "ADMIN", label: "Admin" }] : []),
                ...(employee && !["SUPER_ADMIN", "EMPLOYEE", "ADMIN"].includes(employee.role)
                  ? [{ value: employee.role, label: formatRoleLabel(employee.role) }] : []),
              ]} onChange={(next) => {
                if (next === role) return;
                markDirty();
                roleChanged(next);
                const currentEditable = new Set<string>(getEditableEmployeeAccess(plan, role, modules).map(({ id }) => id));
                const nextEditable = new Set<string>(getEditableEmployeeAccess(plan, next, modules).map(({ id }) => id));
                const savedModules: string[] = employee?.moduleIds ?? draftForm?.moduleIds ?? [];
                const protectedModules = modules.filter((id) => !currentEditable.has(id) && !nextEditable.has(id));
                const hiddenSavedModules = savedModules.filter((id) => currentEditable.has(id) && !nextEditable.has(id));
                const defaults = getEmployeeAccessDefaults(plan, next, modules).map(({ id }) => id);
                modulesChanged([...new Set([...protectedModules, ...hiddenSavedModules, ...defaults])]);
              }} disabled={editing && (currentUser?.id === employee.id || employee.role === "SUPER_ADMIN" || (!canManageEmployeeAdmins && employee.role === "ADMIN"))} />
            </div>
            <div className="sm:col-span-2">
              <EmployeeModuleAccess plan={plan} role={role} selected={modules}
                disabled={editing && (employee.role === "SUPER_ADMIN" ||
                  (employee.role === "ADMIN" && (!canManageEmployeeAdmins || currentUser?.id === employee.id)))}
                existingFullPayroll={Boolean(employee?.moduleIds.includes("payroll_management"))}
                canRevokeFullPayroll={isSuperAdmin}
                onChange={(next) => { markDirty(); modulesChanged(next); }} />
            </div>
            {editing && renderAccountActions(confirmDiscard)}
          </>;
      }
    }

    return (
      <EmployeeFormDialog key={editing ? employee.id : draft?.id ?? "create-employee"}
        title={editing ? "Edit Employee" : draft ? "Edit Employee Draft" : administrator ? "Add Administrator" : "Add Employee"}
        submitLabel={editing ? "Save Changes" : administrator ? "Create Administrator" : "Add Employee"}
        showAttendance={showAttendance} administrator={administrator} departmentMissing={requiresDepartmentSelection && !departmentId}
        shiftMissing={attendanceValidation?.shiftMissing ?? false} workplaceMissing={attendanceValidation?.workplaceMissing ?? false}
        renderPanel={renderPanel} documents={documents}
        onSave={editing ? submitEdit : submitCreate}
        onSaveDraft={!editing && canManageDrafts ? saveEmployeeDraft : undefined} hasDocuments={selectedDocumentFiles.length > 0}
        uploadDocuments={(userId) => uploadDocumentsForUser(userId, selectedDocumentFiles)}
        onClose={(profileSaved) => {
          if (editing) setEditingUser(null);
          else {
            setOpenAdd(false);
            resetAddForm();
          }
          if (profileSaved) void load();
        }} />
    );
  };

  return (
    <ListShell
      headerClassName="max-sm:flex-row max-sm:items-start gap-3"
      title={
        <div>
          <span className="block">{scope === "employees" ? "Employees" : "Clients"}</span>
          <span className="mt-1 block text-xs font-medium tracking-normal text-[#69768B]">
            {scope === "employees" ? employees.length : clients.length} {scope === "employees" ? "employees" : "clients"}
          </span>
        </div>
      }
      action={
        scope === "clients" ? (
          <Button disabled={loadingEdit} aria-label="Add client" className="h-9 shrink-0 px-3 text-sm" onClick={() => {
            setError("");
            setSuccessNotice("");
            setAddFormRole("CLIENT");
            setAddFormModules(getDefaultModulesForPlanAndRole("CLIENT", plan?.name));
            resetAddForm();
            setAddFormVersion((version) => version + 1);
            setOpenAdd(!openAdd);
          }}>
            <Plus size={16} /> Add
          </Button>
        ) : (
          <Button disabled={loadingEdit} aria-label="Add employee" className="h-9 shrink-0 px-3 text-sm" onClick={() => {
            setError("");
            setSuccessNotice("");
            setAddFormRole("EMPLOYEE");
            setAddFormModules(getEmployeeAccessDefaults(plan, "EMPLOYEE").map(({ id }) => id));
            resetAddForm();
            setOpenAdd(!openAdd);
          }}>
            <Plus size={16} /> Add
          </Button>
        )
      }
    >
      {error && <ErrorNotice message={error} />}
      {!error && successNotice && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {successNotice}
        </div>
      )}

      <div className="relative w-full max-w-xl">
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#8490A3]" aria-hidden="true" />
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={`Search ${scope === "employees" ? "employees" : "clients"}`}
          aria-label={`Search ${scope === "employees" ? "employees" : "clients"}`}
          className="h-10 pl-9"
        />
      </div>

      {scope === "clients" && (
        <Dialog open={openAdd} onClose={() => { setOpenAdd(false); resetAddForm(); }} title="Add New Client"
          className="w-[min(750px,calc(100%-2rem))]">
            <form key={addFormVersion} autoComplete="off" className="grid gap-4 sm:grid-cols-2" onSubmit={submitCreateClient}>
              <Field label="Client full name" name="fullName" autoComplete="off" />
              <Field label="Email address" name="email" type="email" autoComplete="new-password" />
              <Field label="Phone number" name="contactNumber" autoComplete="off" />
              <Field label="Address (optional)" name="address" optional autoComplete="off" />
              <div className="sm:col-span-2">
                <ClientPortalPermissionsEditor values={addClientPermissions} onChange={setAddClientPermissions} />
              </div>
              <div className="sticky bottom-0 z-10 -mx-1 flex flex-col-reverse items-stretch gap-3 border-t border-slate-200 bg-white px-1 py-3 sm:col-span-2 sm:flex-row sm:items-center">
                <Button type="submit" className="w-full sm:w-auto">Add client</Button>
                <Button type="button" variant="secondary" onClick={() => setOpenAdd(false)} className="w-full sm:w-auto">
                  Cancel
                </Button>
              </div>
            </form>
        </Dialog>
      )}
      {openAdd && scope === "employees" && renderEmployeeForm(false)}
      {editingUser && editingUser.role !== "CLIENT" && renderEmployeeForm(true)}
      {editingUser?.role === "CLIENT" && (
        <Dialog open title="Edit Client" onClose={() => setEditingUser(null)} className="w-[min(750px,calc(100%-2rem))]">
          {renderProfilePhoto()}
          <form className="mt-4 grid items-start gap-4 sm:grid-cols-2" onSubmit={submitEditClient}>
            <Field label="Full name" name="displayName" defaultValue={editingUser.displayName || editingUser.fullName} />
            <label>
              <span className="label">Email ID</span>
              <Input
                value={editingUser.email || ""}
                readOnly
                aria-readonly="true"
                tabIndex={-1}
                className="cursor-not-allowed bg-slate-50 text-stone-500"
              />
            </label>
            <Field label="Phone number" name="contactNumber" defaultValue={editingUser.clientContactNumber || ""} />
            <div className="sm:col-span-2"><ClientPortalPermissionsEditor values={editClientPermissions} onChange={setEditClientPermissions} /></div>
            {renderAccountActions()}
            <div className="sm:col-span-2 sticky bottom-0 z-10 flex items-center justify-end gap-3 border-t border-stone-100 bg-white py-3">
              <Button type="button" variant="secondary" onClick={() => setEditingUser(null)}>Cancel</Button>
              <Button type="submit">Save changes</Button>
            </div>
          </form>
        </Dialog>
      )}

      {scope === "employees" && canManageDrafts && employeeDrafts.length > 0 && (
        <Card className="overflow-hidden border-[#E5EAF2] p-0">
          <h2 className="border-b border-slate-100 px-4 py-3 text-sm font-semibold text-slate-900 sm:px-6">Employee Drafts</h2>
          <ul className="divide-y divide-slate-100">
            {employeeDrafts.map((draft) => (
              <li key={draft.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-6">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-medium text-slate-900">{draft.name?.trim() || "Untitled employee"}</span>
                  <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">Draft</span>
                </div>
                <div className="flex items-center gap-2">
                  <Button type="button" variant="secondary" className="h-8" disabled={loadingEdit}
                    onClick={() => void openEmployeeDraft(draft.id)}>Continue</Button>
                  <Button type="button" variant="ghost" className="h-8 px-2 text-red-600"
                    aria-label={`Delete draft ${draft.name?.trim() || "Untitled employee"}`}
                    onClick={() => { setDeleteDraftError(""); setDraftToDelete(draft); }}><Trash2 size={15} /></Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {draftToDelete && (
        <ConfirmDeleteDialog open recordType="employee draft" recordName={draftToDelete.name?.trim() || "Untitled employee"}
          loading={deletingDraft} error={deleteDraftError} onClose={() => { if (!deletingDraft) setDraftToDelete(null); }}
          onConfirm={() => void deleteEmployeeDraft()} />
      )}

      {/* User Listing */}
      <Card className="overflow-hidden border-0 bg-transparent p-0 shadow-none lg:rounded-[20px] lg:border lg:border-[#E5EAF2] lg:bg-card lg:shadow-xs">
        {filteredDisplayedItems.length ? (
          <>
            {/* Desktop & Tablet Table */}
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#E5EAF2] bg-[#F8FAFC] text-[11px] font-semibold text-[#69768B] uppercase tracking-wider">
                    <th scope="col" className={cn("py-3 px-5 sm:px-6", scope === "clients" && "w-[28%]")}>
                      {scope === "employees" ? "Employee" : "Client"}
                    </th>
                    <th scope="col" className={cn("py-3 px-5 sm:px-6 min-w-36", scope === "clients" && "w-[20%]")}>
                      Phone Number
                    </th>
                    <th scope="col" className="py-3 px-5 sm:px-6 min-w-52">
                      Email
                    </th>
                    {scope === "employees" && (
                      <th scope="col" className="py-3 px-5 sm:px-6 min-w-40">
                        Designation
                      </th>
                    )}
                    <th scope="col" className={cn("py-3 px-5 sm:px-6", scope === "employees" ? "w-44" : "w-28")}>
                      Role
                    </th>
                    <th scope="col" className="py-3 px-5 sm:px-6 text-right w-28">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {filteredDisplayedItems.map((item) => (
                    <tr
                      key={item.id}
                      data-testid="user-row"
                      className="hover:bg-stone-50/70 transition-colors group"
                    >
                      <td className="py-3.5 px-5 sm:px-6">
                        <div className="flex items-center gap-3.5 min-w-0">
                          <div className="h-9 w-9 shrink-0 rounded-full border border-stone-200/80 bg-stone-100 flex items-center justify-center font-bold text-xs text-stone-700 overflow-hidden select-none shadow-xs">
                            {item.avatarUrl ? (
                              <img
                                src={item.avatarUrl}
                                alt={item.displayName || item.fullName}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              ((item.displayName || item.fullName || "U").slice(0, 2)).toUpperCase()
                            )}
                          </div>
                          <div className="min-w-0">
                            <p className="font-semibold text-stone-900 text-sm truncate leading-snug">
                              {item.displayName || item.fullName || "Unnamed"}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="py-3.5 px-5 sm:px-6 align-middle text-sm text-stone-700">
                        <span className="block truncate max-w-40">{item.contactNumber || item.clientContactNumber || "-"}</span>
                      </td>
                      <td className="py-3.5 px-5 sm:px-6 align-middle text-sm text-stone-700">
                        <span className="block truncate max-w-56" title={item.email || undefined}>{item.email || "-"}</span>
                      </td>
                      {scope === "employees" && (
                        <td className="py-3.5 px-5 sm:px-6 align-middle text-sm text-stone-700">
                          <span className="block truncate max-w-40">{item.designation || "-"}</span>
                        </td>
                      )}
                      <td className="py-3.5 px-5 sm:px-6 align-middle">
                        <UserRoleBadge role={item.role} />
                      </td>
                      <td className="py-3.5 px-5 sm:px-6 text-right align-middle">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={loadingEdit || (item.role === "ADMIN" && !canManageEmployeeAdmins)}
                            onClick={() => void openEditModal(item)}
                            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-600 hover:text-[#345CF4] hover:bg-blue-50/80 hover:border-blue-200 transition-colors shadow-xs"
                            title="Edit user"
                            aria-label={`Edit ${item.displayName || item.fullName || "user"}`}
                          >
                            <Pencil size={14} />
                          </button>

                          {(currentUser?.role === "SUPER_ADMIN" || currentUser?.role === "ADMIN" || currentUser?.role === "OWNER") &&
                            currentUser?.id !== item.id &&
                            item.role !== "SUPER_ADMIN" && (item.role !== "ADMIN" || canManageEmployeeAdmins) && (
                              <button
                                type="button"
                                onClick={() => {
                                  setError("");
                                  setSuccessNotice("");
                                  setDeleteUserError(null);
                                  setUserToDelete(item);
                                }}
                                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-400 hover:text-[#DC2626] hover:bg-red-50/80 hover:border-red-200 transition-colors shadow-xs"
                                title="Delete user"
                                aria-label={`Delete ${item.displayName || item.fullName || "user"}`}
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile View: Compact Cards */}
            <div className="grid gap-3 lg:hidden">
              {filteredDisplayedItems.map((item) => (
                <div
                  key={item.id}
                  data-testid="user-row"
                  className="rounded-xl border border-[#E5EAF2] bg-white p-3 transition-colors hover:border-blue-200"
                >
                  <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3">
                    <div className="h-10 w-10 shrink-0 rounded-xl bg-blue-100 text-[#2347B8] flex items-center justify-center font-semibold text-xs overflow-hidden select-none">
                      {item.avatarUrl ? (
                        <img
                          src={item.avatarUrl}
                          alt={item.displayName || item.fullName}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        ((item.displayName || item.fullName || "U").slice(0, 2)).toUpperCase()
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="break-words font-semibold text-stone-900 text-sm leading-snug">
                        {item.displayName || item.fullName || "Unnamed"}
                      </p>
                      <p className="mt-0.5 break-words text-xs text-stone-500">
                        {item.designation || (scope === "employees" ? "Employee" : "Client portal")}
                      </p>
                      <div className="mt-2 space-y-1.5 text-xs text-stone-600">
                        <div className="flex min-w-0 items-start gap-2">
                          <Phone size={14} className="mt-0.5 shrink-0 text-[#8490A3]" aria-hidden="true" />
                          <span className="min-w-0 break-words">{item.contactNumber || item.clientContactNumber || "-"}</span>
                        </div>
                        <div className="flex min-w-0 items-start gap-2">
                          <Mail size={14} className="mt-0.5 shrink-0 text-[#8490A3]" aria-hidden="true" />
                          <span className="min-w-0 break-all" title={item.email || undefined}>{item.email || "-"}</span>
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-start gap-2">
                      <button
                        type="button"
                        disabled={loadingEdit || (item.role === "ADMIN" && !canManageEmployeeAdmins)}
                        onClick={() => void openEditModal(item)}
                        className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-stone-200 bg-white text-stone-600 transition-colors hover:border-blue-200 hover:bg-blue-50/80 hover:text-[#345CF4]"
                        title="Edit user"
                        aria-label={`Edit ${item.displayName || item.fullName || "user"}`}
                      >
                        <Pencil size={16} />
                      </button>

                      {(currentUser?.role === "SUPER_ADMIN" || currentUser?.role === "ADMIN" || currentUser?.role === "OWNER") &&
                        currentUser?.id !== item.id &&
                        item.role !== "SUPER_ADMIN" && (item.role !== "ADMIN" || canManageEmployeeAdmins) && (
                          <button
                            type="button"
                            onClick={() => {
                              setError("");
                              setSuccessNotice("");
                              setDeleteUserError(null);
                              setUserToDelete(item);
                            }}
                            className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-stone-200 bg-white text-[#DC2626] transition-colors hover:border-red-200 hover:bg-red-50/80"
                            title="Delete user"
                            aria-label={`Delete ${item.displayName || item.fullName || "user"}`}
                          >
                            <Trash2 size={16} />
                          </button>
                        )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <EmptyState title={scope === "employees" ? "No employees found" : "No clients found"} />
        )}
      </Card>

      {/* Generated Credentials Display Dialog */}
      {generatedCredentials && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 animate-in fade-in">
          <Card className="erp-modal-surface w-full max-w-md p-6 bg-white shadow-xl animate-in fade-in zoom-in-95">
            <div className="flex items-start justify-between border-b border-stone-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-full bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                  <KeyRound size={16} />
                </div>
                <div>
                  <h3 className="font-bold text-stone-900 text-sm">
                    {generatedCredentials.title}
                  </h3>
                  <p className="text-[11px] text-stone-500">
                    {generatedCredentials.mustChangePassword ? "Temporary Login Credentials" : "Login Credentials"}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGeneratedCredentials(null)}
                className="text-stone-400 hover:text-stone-600 p-1"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>

            <div className="mt-4 space-y-3.5">
              <p className="text-xs text-stone-600 leading-relaxed">
                {generatedCredentials.subtitle}
              </p>

              {/* Target User */}
              <div className="rounded-lg bg-stone-50 border border-stone-200/80 p-3 text-xs">
                <span className="text-[10px] font-bold uppercase tracking-wider text-stone-400 block mb-0.5">
                  Account Name
                </span>
                <span className="font-semibold text-stone-900 text-sm">
                  {generatedCredentials.userName}
                </span>
              </div>

              {/* Credentials Box */}
              <div className="rounded-lg bg-amber-50/70 border border-amber-200 p-3.5 space-y-2.5">
                <div className="text-[11px] font-bold uppercase tracking-wider text-amber-900 flex items-center justify-between">
                  <span>Login Credentials</span>
                  {generatedCredentials.mustChangePassword && (
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800">
                      Change Required on First Login
                    </span>
                  )}
                </div>

                <div className="space-y-2 text-xs">
                  {/* Email */}
                  <div className="bg-white/90 p-2.5 rounded border border-amber-200/70 flex items-center justify-between gap-2">
                    <span className="text-stone-500 font-medium">Username:</span>
                    <span className="font-mono font-semibold text-stone-900 select-all">
                      {generatedCredentials.email}
                    </span>
                  </div>

                  {/* Password */}
                  <div className="bg-white/90 p-2.5 rounded border border-amber-200/70 flex items-center justify-between gap-2">
                    <span className="text-stone-500 font-medium">
                      {generatedCredentials.mustChangePassword ? "Temporary Password:" : "Password:"}
                    </span>
                    <div className="flex items-center gap-1.5 font-mono font-bold text-stone-900 select-all">
                      <span>
                        {showCredPassword ? generatedCredentials.password : "••••••••••••••••"}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowCredPassword(!showCredPassword)}
                        className="text-stone-400 hover:text-stone-600 ml-1 p-0.5"
                        title={showCredPassword ? "Hide password" : "Show password"}
                      >
                        {showCredPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                      </button>
                    </div>
                  </div>
                </div>

                {generatedCredentials.mustChangePassword ? (
                  <p className="text-[11px] text-amber-800 leading-normal">
                    The employee's registered email address is set as their initial temporary password. The employee will be required to update their password upon first login.
                  </p>
                ) : (
                  <p className="text-[11px] text-amber-800 leading-normal">
                    The employee's registered email address is set as their permanent password. They can optionally change it at any time from their profile settings.
                  </p>
                )}
              </div>

              {/* Action buttons */}
              <div className="flex items-center justify-between pt-2 border-t border-stone-100">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={async () => {
                    const pwdLabel = generatedCredentials.mustChangePassword ? "Temporary Password" : "Password";
                    const text = `Username: ${generatedCredentials.email}\n${pwdLabel}: ${generatedCredentials.password}`;
                    await navigator.clipboard.writeText(text);
                    setCopiedCredentials(true);
                    setTimeout(() => setCopiedCredentials(false), 2000);
                  }}
                  className="h-9 gap-1.5 text-xs border-amber-300 bg-amber-50/50 hover:bg-amber-100/70 text-amber-950 font-semibold"
                >
                  {copiedCredentials ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                  {copiedCredentials ? "Copied to Clipboard" : "Copy Credentials"}
                </Button>

                <Button
                  type="button"
                  onClick={() => setGeneratedCredentials(null)}
                  className="h-9 px-4 text-xs"
                >
                  Done
                </Button>
              </div>
            </div>
          </Card>
        </div>
      )}

      <ConfirmDeleteDialog
        open={Boolean(userToDelete)}
        recordName={userToDelete?.displayName || userToDelete?.fullName || userToDelete?.email}
        recordType={scope === "employees" ? "employee" : scope === "clients" ? "client" : "user"}
        confirmMessage={
          scope === "employees" || userToDelete?.employeeId
            ? "Are you sure you want to delete this employee? They will no longer have access to the ERP or appear in active employee lists. All previous reports, attendance and payment records will be preserved."
            : undefined
        }
        error={deleteUserError}
        loading={isDeletingUser}
        onConfirm={async () => {
          if (!userToDelete) return;
          setIsDeletingUser(true);
          setDeleteUserError(null);
          try {
            let endpoint = `/admin/users/${userToDelete.userId || userToDelete.id}`;
            if (scope === "employees" || userToDelete.employeeId) {
              endpoint = `/admin/employees/${userToDelete.employeeId || userToDelete.id}`;
            } else if (scope === "clients" || userToDelete.clientId) {
              endpoint = `/admin/clients/${userToDelete.clientId || userToDelete.id}`;
            }
            await api(endpoint, { method: "DELETE" });
            setUserToDelete(null);
            setError("");
            setSuccessNotice(
              scope === "employees" || userToDelete.employeeId
                ? "Employee deleted successfully."
                : scope === "clients" || userToDelete.clientId
                  ? "Client deleted successfully."
                  : "User deleted successfully."
            );
            await load();
          } catch (err: any) {
            setDeleteUserError(err.message || "Failed to delete user");
          } finally {
            setIsDeletingUser(false);
          }
        }}
        onClose={() => {
          setUserToDelete(null);
          setDeleteUserError(null);
        }}
      />
    </ListShell>
  );
}

export function DepartmentsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { user: authUser } = useAuth();
  const [items, setItems] = useState<any[]>([]);
  const [successNotice, setSuccessNotice] = useState("");
  const [departmentToDelete, setDepartmentToDelete] = useState<any | null>(null);
  const [isDeletingDept, setIsDeletingDept] = useState(false);
  const [deleteDeptError, setDeleteDeptError] = useState<string | null>(null);
  const [stages, setStages] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [openAdd, setOpenAdd] = useState(false);
  const [editingDepartment, setEditingDepartment] = useState<any | null>(null);
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);

  // New department form state for live generation
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");

  const existingCodes = useMemo(
    () => items.filter((i) => i.isActive !== false && i.isActive !== 0).map((i) => i.code).filter(Boolean),
    [items]
  );
  const previewCode = useMemo(() => generateDepartmentCode(newName, existingCodes), [newName, existingCodes]);

  const load = () =>
    Promise.all([
      api<{ items: any[] }>("/admin/departments"),
      api<{ items: any[] }>("/admin/stage-templates"),
    ])
      .then(([deptRes, stageRes]) => {
        setItems(deptRes.items);
        setStages(stageRes.items);
      })
      .catch((reason) => setError(reason.message));

  useEffect(() => {
    void load();
  }, []);

  const submitCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    const trimmedName = newName.trim();
    if (!trimmedName) return;
    const finalCode = (previewCode || generateDepartmentCode(trimmedName, existingCodes)).trim().toUpperCase();
    if (!finalCode) {
      setError("Unable to generate a valid department code. Please enter a valid department name.");
      return;
    }
    try {
      await api("/admin/departments", {
        method: "POST",
        body: JSON.stringify({
          name: trimmedName,
          code: finalCode,
          description: newDescription.trim(),
        }),
      });
      setNewName("");
      setNewDescription("");
      setOpenAdd(false);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to create department");
    }
  };

  const submitEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingDepartment) return;
    setError("");
    const data = new FormData(event.currentTarget);
    try {
      await api(`/admin/departments/${editingDepartment.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: String(data.get("name") || "").trim(),
          description: String(data.get("description") || "").trim(),
        }),
      });
      setEditingDepartment(null);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update department");
    }
  };

  const toggleDepartmentStatus = async (department: { id: string; isActive: boolean }) => {
    setError("");
    setIsUpdatingStatus(true);
    try {
      const nextStatus = !department.isActive;
      await api(`/admin/departments/${department.id}`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: nextStatus }),
      });
      setEditingDepartment((prev: any) => prev?.id === department.id ? { ...prev, isActive: nextStatus } : prev);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update department status");
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const displayedDepartments = items.filter((d) => d.isActive !== false && d.isActive !== 0);

  const renderActions = (item: { id: string; name: string; isActive: boolean }) => <MasterActions name={item.name} active={Boolean(item.isActive)}
    onEdit={() => setEditingDepartment(item)} onToggle={() => void toggleDepartmentStatus(item)} toggleDisabled={isUpdatingStatus}
    onDelete={(authUser?.role === "SUPER_ADMIN" || authUser?.role === "ADMIN" || authUser?.role === "OWNER") && authUser.permissions.includes("settings.manage") ? () => { setDeleteDeptError(null); setDepartmentToDelete(item); } : undefined} />;

  return (
    <ListShell
      eyebrow="Organization"
      title="Department Management"
      embedded={embedded}
      action={
        <Button type="button" className={masterAddClass} onClick={() => setOpenAdd((prev) => !prev)}>
          <Plus size={16} /> Add Department
        </Button>
      }
    >
      {error && <ErrorNotice message={error} />}
      {!error && successNotice && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {successNotice}
        </div>
      )}

      <Dialog
        open={openAdd}
        onClose={() => {
          setOpenAdd(false);
          setNewName("");
          setNewDescription("");
        }}
        title="Add New Department"
        className="w-[min(42rem,calc(100%-2rem))]"
      >
        <form className="space-y-4" onSubmit={submitCreate}>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block">
              <span className="label">Department Name</span>
              <Input
                name="name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                required
                minLength={2}
                placeholder="e.g. Civil"
              />
            </label>
            <label className="block">
              <span className="label">Description (Optional)</span>
              <Input
                name="description"
                value={newDescription}
                onChange={(e) => setNewDescription(e.target.value)}
                placeholder="Brief description (optional)"
              />
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setOpenAdd(false);
                setNewName("");
                setNewDescription("");
              }}
            >
              Cancel
            </Button>
            <Button type="submit">Create Department</Button>
          </div>
        </form>
      </Dialog>

      {editingDepartment && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="erp-modal-surface w-full max-w-lg p-6 bg-white shadow-xl animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-4 border-b border-stone-200">
              <h2 className="text-lg font-semibold text-stone-900">Edit Department</h2>
              <Button variant="ghost" className="h-8 px-2" onClick={() => setEditingDepartment(null)}>
                <X size={17} />
              </Button>
            </div>
            <form className="mt-4 space-y-4" onSubmit={submitEdit}>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <span className="label">Department Name</span>
                  <Input name="name" defaultValue={editingDepartment.name} required minLength={2} />
                </label>
                <label className="block">
                  <span className="label">Description (Optional)</span>
                  <Input name="description" defaultValue={editingDepartment.description || ""} placeholder="Brief description (optional)" />
                </label>
              </div>

              {/* Status Management inside Edit Department */}
              <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-4 flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-stone-900">Department Status</p>
                  <p className="text-xs text-stone-500">
                    Currently{" "}
                    <span
                      className={`inline-block px-1.5 py-0.5 text-[11px] font-semibold rounded ${editingDepartment.isActive
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-stone-200 text-stone-600"
                        }`}
                    >
                      {editingDepartment.isActive ? "Active" : "Inactive"}
                    </span>
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={isUpdatingStatus}
                  className={`h-8 px-3 text-xs font-semibold ${editingDepartment.isActive
                    ? "text-amber-700 hover:bg-amber-50 border-amber-200"
                    : "text-emerald-700 hover:bg-emerald-50 border-emerald-200"
                    }`}
                  onClick={() => void toggleDepartmentStatus(editingDepartment)}
                >
                  {editingDepartment.isActive ? "Deactivate" : "Activate"}
                </Button>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3 border-t border-stone-100">
                <Button type="button" variant="secondary" onClick={() => setEditingDepartment(null)}>
                  Cancel
                </Button>
                <Button type="submit">Save changes</Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      <div>
        {displayedDepartments.length ? (
          <>
            <MasterTable className="hidden lg:block">
              <thead>
                <tr>
                  <th>Department</th>
                  <th>Description</th>
                  <th className="text-center">Stages</th>
                  <th className="text-center">Employees</th>
                  <th className="text-center">Status</th>
                  <th className="text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {displayedDepartments.map((item) => (
                  <tr key={item.id} className={masterRowClass}>
                    <td>
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-stone-900">{item.name}</span>
                        <span className="rounded bg-stone-100 px-2 py-0.5 text-[11px] font-mono font-semibold text-stone-600">
                          {item.code}
                        </span>
                      </div>
                    </td>
                    <td className="text-stone-600 max-w-xs truncate">
                      {item.description || "—"}
                    </td>
                    <td className="text-center">
                      <span className="inline-flex items-center justify-center rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-800">
                        {item.stageTemplateIds?.length || 0} stages
                      </span>
                    </td>
                    <td className="text-center">
                      <span className="inline-flex items-center justify-center rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-800">
                        {item.employeeCount}
                      </span>
                    </td>
                    <td className="text-center"><MasterStatus active={Boolean(item.isActive)} /></td>
                    <td className="text-right">{renderActions(item)}</td>
                  </tr>
                ))}
              </tbody>
            </MasterTable>
            <div className="space-y-2 lg:hidden">
              {displayedDepartments.map((item) => (
                <Card key={item.id} className="border-stone-200 p-3 shadow-xs">
                  <div className="flex items-start gap-3">
                    <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#E0EFFF] text-[#345CF4]"><Building2 size={18} /></span>
                    <div className="min-w-0 flex-1"><p className="truncate text-sm font-semibold text-stone-900">{item.name}</p><p className="mt-1 text-[11px] text-stone-500">Code: <span className="font-mono font-semibold text-stone-700">{item.code || "—"}</span></p></div>
                    <span className={cn("shrink-0 rounded-full border px-2 py-1 text-[10px] font-semibold", item.isActive ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-stone-200 bg-stone-100 text-stone-600")}>{item.isActive ? "Active" : "Inactive"}</span>
                    {renderActions(item)}
                  </div>
                  <div className="mt-3 grid grid-cols-3 gap-2 border-t border-stone-100 pt-2.5 text-[11px] text-stone-600"><div><span className="block text-[10px] uppercase tracking-wide text-stone-400">Stages</span><strong className="text-stone-900">{item.stageTemplateIds?.length || 0}</strong></div><div><span className="block text-[10px] uppercase tracking-wide text-stone-400">Employees</span><strong className="text-stone-900">{item.employeeCount ?? 0}</strong></div><div className="col-span-3"><span className="block text-[10px] uppercase tracking-wide text-stone-400">Description</span><span className="block break-words text-stone-900">{item.description || "—"}</span></div></div>
                </Card>
              ))}
            </div>
          </>
        ) : (
          <EmptyState title="No departments found" />
        )}
      </div>
      <ConfirmDeleteDialog
        open={Boolean(departmentToDelete)}
        recordName={departmentToDelete?.name}
        recordType="department"
        confirmMessage="Are you sure you want to permanently delete this department? Unused departments will be completely removed. Departments with assigned employees, stages or projects cannot be deleted."
        error={deleteDeptError}
        loading={isDeletingDept}
        onConfirm={async () => {
          if (!departmentToDelete) return;
          setIsDeletingDept(true);
          setDeleteDeptError(null);
          try {
            await api(`/admin/departments/${departmentToDelete.id}`, { method: "DELETE" });
            setDepartmentToDelete(null);
            setError("");
            setSuccessNotice(`Department "${departmentToDelete.name}" deleted successfully.`);
            await load();
          } catch (err: any) {
            setDeleteDeptError(err.message || "Failed to delete department");
          } finally {
            setIsDeletingDept(false);
          }
        }}
        onClose={() => {
          setDepartmentToDelete(null);
          setDeleteDeptError(null);
        }}
      />
    </ListShell>
  );
}

interface DepartmentHierarchyState {
  nestedUnder: Record<string, string>; // stageId -> parentMasterStageId
  promotedSubStages: string[]; // subStageIds promoted to top level
  order?: string[]; // explicit ordering of top-level stage IDs in this department
}

const getHierarchyStorageKey = (deptId: string) => `tavattam_stages_hierarchy_${deptId}`;

const loadDepartmentHierarchy = (deptId: string): DepartmentHierarchyState => {
  try {
    const raw = localStorage.getItem(getHierarchyStorageKey(deptId));
    if (!raw) return { nestedUnder: {}, promotedSubStages: [], order: [] };
    const parsed = JSON.parse(raw);
    return {
      nestedUnder: parsed.nestedUnder || {},
      promotedSubStages: Array.isArray(parsed.promotedSubStages) ? parsed.promotedSubStages : [],
      order: Array.isArray(parsed.order) ? parsed.order : [],
    };
  } catch {
    return { nestedUnder: {}, promotedSubStages: [], order: [] };
  }
};

const saveDepartmentHierarchy = (deptId: string, state: DepartmentHierarchyState) => {
  try {
    localStorage.setItem(getHierarchyStorageKey(deptId), JSON.stringify(state));
  } catch {
    // Ignore localStorage write error
  }
};

const HORIZONTAL_NEST_THRESHOLD = 30;

export function StagesPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { user: authUser } = useAuth();
  const canManage = Boolean(
    authUser?.role === "SUPER_ADMIN" ||
    authUser?.role === "ADMIN" ||
    authUser?.permissions?.includes("settings.manage")
  );

  const [stageToDelete, setStageToDelete] = useState<{ type: "master" | "sub"; id: string; name: string } | null>(null);
  const [isDeletingStage, setIsDeletingStage] = useState(false);
  const [deleteStageError, setDeleteStageError] = useState<string | null>(null);
  const [items, setItems] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [successNotice, setSuccessNotice] = useState("");

  // Add Stage Modal state
  const [openAddModal, setOpenAddModal] = useState(false);
  const [modalStageName, setModalStageName] = useState("");
  const [modalDeptId, setModalDeptId] = useState("");
  const [modalDescription, setModalDescription] = useState("");
  const [modalError, setModalError] = useState("");
  const [isSavingModalStage, setIsSavingModalStage] = useState(false);

  // Inline stage-name editing
  const [editingInline, setEditingInline] = useState<{
    id: string;
    type: "master" | "sub";
    name: string;
    originalName: string;
    isSaving?: boolean;
    error?: string;
  } | null>(null);
  const inlineEditInputRef = useRef<HTMLInputElement>(null);

  // Drag and drop ordering & horizontal nesting
  const [draggedItem, setDraggedItem] = useState<{
    deptId: string;
    id: string;
    type: "master" | "sub";
    name?: string;
    parentId?: string;
    originType?: "master" | "sub";
  } | null>(null);
  const [dragStartX, setDragStartX] = useState<number>(0);
  const [dragDeltaX, setDragDeltaX] = useState<number>(0);
  const [dragOverTarget, setDragOverTarget] = useState<{
    id: string;
    placement: "before" | "after" | "nest" | "outdent";
    parentId?: string;
  } | null>(null);
  const [hierarchyVersion, setHierarchyVersion] = useState(0);

  // Synchronous refs for instantaneous drag tracking and reliable drop/dragend handling
  const draggedItemRef = useRef<{
    deptId: string;
    id: string;
    type: "master" | "sub";
    name?: string;
    parentId?: string;
    originType?: "master" | "sub";
  } | null>(null);
  const dragStartXRef = useRef<number>(0);
  const dragDeltaXRef = useRef<number>(0);
  const dragOverTargetRef = useRef<{
    id: string;
    placement: "before" | "after" | "nest" | "outdent";
    parentId?: string;
  } | null>(null);
  const dragHandledRef = useRef<boolean>(false);

  const cleanupDrag = () => {
    dragHandledRef.current = false;
    draggedItemRef.current = null;
    dragStartXRef.current = 0;
    dragDeltaXRef.current = 0;
    dragOverTargetRef.current = null;
    setDraggedItem(null);
    setDragStartX(0);
    setDragDeltaX(0);
    setDragOverTarget(null);
  };

  const updateDragDeltaX = (clientX: number) => {
    if (clientX > 0 && dragStartXRef.current > 0) {
      const delta = clientX - dragStartXRef.current;
      dragDeltaXRef.current = delta;
      setDragDeltaX(delta);
      if (draggedItemRef.current?.type === "sub" && delta < -HORIZONTAL_NEST_THRESHOLD) {
        const outdentTarget = {
          id: draggedItemRef.current.id,
          placement: "outdent" as const,
          parentId: draggedItemRef.current.parentId,
        };
        dragOverTargetRef.current = outdentTarget;
        setDragOverTarget(outdentTarget);
      }
    }
  };

  // Inline stage creation per department
  const [addingStageDeptId, setAddingStageDeptId] = useState<string | null>(null);
  const [newStageName, setNewStageName] = useState("");
  const [createStageError, setCreateStageError] = useState<{ deptId: string; message: string } | null>(null);
  const [isSavingStage, setIsSavingStage] = useState(false);
  const inlineInputRef = useRef<HTMLInputElement>(null);

  const loadStages = () =>
    api<{ items: any[] }>("/admin/stage-templates")
      .then((result) => setItems(result.items))
      .catch((reason) => setError(reason.message));

  const loadDepartments = () =>
    api<{ items: any[] }>("/admin/departments?activeOnly=true")
      .then((result) => setDepartments((result.items || []).filter((d: any) => d.isActive !== false)))
      .catch(() => { });

  useEffect(() => {
    void loadStages();
    void loadDepartments();
  }, []);

  const handleOpenAddModal = (defaultDeptId?: string) => {
    setModalStageName("");
    setModalDescription("");
    setModalError("");
    const activeDept = defaultDeptId
      ? departments.find((d: any) => d.id === defaultDeptId && d.isActive !== false)?.id
      : departments.find((d: any) => d.isActive !== false)?.id;
    setModalDeptId(activeDept || "");
    setOpenAddModal(true);
  };

  const handleSaveModalStage = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = modalStageName.trim();
    if (!trimmed) {
      setModalError("Stage name cannot be empty.");
      return;
    }
    if (!modalDeptId || !departments.some((d: any) => d.id === modalDeptId && d.isActive !== false)) {
      setModalError("Please select an active department.");
      return;
    }

    const deptStages = items.filter(
      (s) => s.departmentIds?.includes(modalDeptId) || s.departments?.some((d: any) => d.id === modalDeptId)
    );
    if (deptStages.some((s) => s.name.trim().toLowerCase() === trimmed.toLowerCase())) {
      setModalError(`A stage named "${trimmed}" already exists in this department.`);
      return;
    }

    const nextOrder = items.length > 0 ? Math.max(...items.map((i) => Number(i.defaultOrder) || 0)) + 1 : 1;
    setIsSavingModalStage(true);
    setModalError("");
    try {
      await api("/admin/stage-templates", {
        method: "POST",
        body: JSON.stringify({
          name: trimmed,
          description: modalDescription.trim() || undefined,
          defaultOrder: nextOrder,
          departmentIds: [modalDeptId],
        }),
      });
      setOpenAddModal(false);
      setModalStageName("");
      setModalDescription("");
      setSuccessNotice(`Stage "${trimmed}" created successfully.`);
      await loadStages();
    } catch (reason: any) {
      setModalError(reason instanceof Error ? reason.message : "Unable to create stage.");
    } finally {
      setIsSavingModalStage(false);
    }
  };

  const handleStartAddStage = (deptId: string) => {
    setAddingStageDeptId(deptId);
    setNewStageName("");
    setCreateStageError(null);
    setTimeout(() => {
      inlineInputRef.current?.focus();
    }, 50);
  };

  const handleSaveInlineStage = async (deptId: string) => {
    const trimmed = newStageName.trim();
    if (!trimmed) {
      setCreateStageError({ deptId, message: "Stage name cannot be empty" });
      return;
    }

    if (!departments.some((d: any) => d.id === deptId && d.isActive !== false)) {
      setCreateStageError({
        deptId,
        message: "Stages can only be added to an active department",
      });
      return;
    }

    const deptStages = items.filter((s) => s.isActive !== false).filter(
      (s) => s.departmentIds?.includes(deptId) || s.departments?.some((d: any) => d.id === deptId)
    );
    if (deptStages.some((s) => s.name.trim().toLowerCase() === trimmed.toLowerCase())) {
      setCreateStageError({
        deptId,
        message: `A stage named "${trimmed}" already exists in this department`,
      });
      return;
    }

    const nextOrder = items.length > 0 ? Math.max(...items.map((i) => Number(i.defaultOrder) || 0)) + 1 : 1;
    setIsSavingStage(true);
    setCreateStageError(null);
    try {
      await api("/admin/stage-templates", {
        method: "POST",
        body: JSON.stringify({
          name: trimmed,
          defaultOrder: nextOrder,
          departmentIds: [deptId],
        }),
      });
      setNewStageName("");
      setCreateStageError(null);
      await loadStages();
      setTimeout(() => {
        inlineInputRef.current?.focus();
      }, 50);
    } catch (reason: any) {
      setCreateStageError({
        deptId,
        message: reason instanceof Error ? reason.message : "Unable to create stage",
      });
    } finally {
      setIsSavingStage(false);
    }
  };

  const startInlineEdit = (id: string, type: "master" | "sub", currentName: string) => {
    if (!canManage) return;
    setEditingInline({
      id,
      type,
      name: currentName,
      originalName: currentName,
      isSaving: false,
    });
    setTimeout(() => {
      inlineEditInputRef.current?.focus();
      inlineEditInputRef.current?.select();
    }, 20);
  };

  const saveInlineEdit = async () => {
    if (!editingInline || editingInline.isSaving) return;
    const trimmed = editingInline.name.trim();
    if (!trimmed) {
      setEditingInline((prev) => (prev ? { ...prev, error: "Stage name cannot be empty" } : null));
      return;
    }
    if (trimmed === editingInline.originalName) {
      setEditingInline(null);
      return;
    }

    setEditingInline((prev) => (prev ? { ...prev, isSaving: true, error: undefined } : null));
    try {
      if (editingInline.type === "master") {
        await api(`/admin/stage-templates/${editingInline.id}`, {
          method: "PATCH",
          body: JSON.stringify({ name: trimmed }),
        });
      } else {
        await api(`/admin/sub-stage-templates/${editingInline.id}`, {
          method: "PATCH",
          body: JSON.stringify({ name: trimmed }),
        });
      }

      setItems((prev) =>
        prev.map((st) => {
          if (editingInline.type === "master" && st.id === editingInline.id) {
            return { ...st, name: trimmed };
          }
          if (st.subStages) {
            return {
              ...st,
              subStages: st.subStages.map((sub: any) =>
                sub.id === editingInline.id ? { ...sub, name: trimmed } : sub
              ),
            };
          }
          return st;
        })
      );
      setEditingInline(null);
    } catch (reason: any) {
      setEditingInline((prev) =>
        prev
          ? {
            ...prev,
            isSaving: false,
            error: reason instanceof Error ? reason.message : "Failed to save stage name",
          }
          : null
      );
    }
  };

  const handleInlineEditBlur = async () => {
    if (!editingInline || editingInline.isSaving) return;
    const trimmed = editingInline.name.trim();
    if (!trimmed || trimmed === editingInline.originalName) {
      setEditingInline(null);
      return;
    }
    await saveInlineEdit();
  };

  const getDepartmentStages = (deptId: string) => {
    const rawDeptStages = items
      .filter((s) => s.isActive !== false)
      .filter((s) => s.departmentIds?.includes(deptId) || s.departments?.some((d: any) => d.id === deptId))
      .sort((a, b) => (Number(a.defaultOrder) || 0) - (Number(b.defaultOrder) || 0));

    const hierarchy = loadDepartmentHierarchy(deptId);

    const nestedChildrenByParent = new Map<string, any[]>();
    const topLevelStages: any[] = [];

    for (const st of rawDeptStages) {
      const parentId = hierarchy.nestedUnder[st.id];
      if (parentId && parentId !== st.id && rawDeptStages.some((p) => p.id === parentId)) {
        if (!nestedChildrenByParent.has(parentId)) {
          nestedChildrenByParent.set(parentId, []);
        }
        nestedChildrenByParent.get(parentId)!.push(st);
      } else {
        topLevelStages.push(st);
      }
    }

    const promotedSubStages: any[] = [];
    const baseResult: any[] = [];

    for (const st of topLevelStages) {
      const baseSubStages = (st.subStages || [])
        .filter((sub: any) => {
          if (hierarchy.promotedSubStages.includes(sub.id)) {
            promotedSubStages.push({
              ...sub,
              originType: "sub",
              isPromotedOverride: true,
              originalParentId: st.id,
              subStages: sub.subStages || [],
            });
            return false;
          }
          return true;
        })
        .map((sub: any) => ({
          ...sub,
          originType: "sub",
        }));

      const nestedMasterStages = (nestedChildrenByParent.get(st.id) || []).map((nestedSt: any) => ({
        ...nestedSt,
        originType: "master",
        isNestedOverride: true,
        originalParentId: st.id,
      }));

      baseResult.push({
        ...st,
        originType: "master",
        subStages: [...baseSubStages, ...nestedMasterStages],
      });
    }

    // Attach any nested children to promoted stages so their entire subtree is preserved
    const allPromoted = promotedSubStages.map((promoted) => {
      const nestedUnderThis = (nestedChildrenByParent.get(promoted.id) || []).map((nestedSt: any) => ({
        ...nestedSt,
        originType: "master",
        isNestedOverride: true,
        originalParentId: promoted.id,
      }));
      return {
        ...promoted,
        subStages: [...(promoted.subStages || []), ...nestedUnderThis],
      };
    });

    // Assemble top-level list respecting hierarchy.order or positioning immediately after parent
    const combinedCandidates = [...baseResult, ...allPromoted];
    if (hierarchy.order && hierarchy.order.length > 0) {
      const byId = new Map(combinedCandidates.map((c) => [c.id, c]));
      const ordered: any[] = [];
      for (const id of hierarchy.order) {
        if (byId.has(id)) {
          ordered.push(byId.get(id));
          byId.delete(id);
        }
      }
      for (const remaining of byId.values()) {
        ordered.push(remaining);
      }
      return ordered;
    } else {
      const combined = [...baseResult];
      for (const promoted of allPromoted) {
        const parentIdx = combined.findIndex((s) => s.id === promoted.originalParentId);
        if (parentIdx !== -1) {
          combined.splice(parentIdx + 1, 0, promoted);
        } else {
          combined.push(promoted);
        }
      }
      return combined;
    }
  };

  const handleReorderWithinDepartment = async (
    deptId: string,
    sourceStageId: string,
    targetStageId: string,
    placement: "before" | "after" = "before"
  ) => {
    const deptStages = getDepartmentStages(deptId);
    const sourceIndex = deptStages.findIndex((s) => s.id === sourceStageId);
    const targetIndex = deptStages.findIndex((s) => s.id === targetStageId);
    if (sourceIndex === -1 || targetIndex === -1 || sourceIndex === targetIndex) return;

    const reordered = [...deptStages];
    const [moved] = reordered.splice(sourceIndex, 1);
    const insertIndex = placement === "after"
      ? (targetIndex > sourceIndex ? targetIndex : targetIndex + 1)
      : (targetIndex > sourceIndex ? targetIndex - 1 : targetIndex);
    reordered.splice(Math.max(0, Math.min(insertIndex, reordered.length)), 0, moved);

    const h = loadDepartmentHierarchy(deptId);
    h.order = reordered.map((s) => s.id);
    saveDepartmentHierarchy(deptId, h);

    const originalOrders = deptStages
      .map((s) => Number(s.defaultOrder) || 0)
      .sort((a, b) => a - b);

    const actualMasterItems = reordered.filter((st) => items.some((item) => item.id === st.id));
    const updatedStageOrders: { id: string; defaultOrder: number }[] = actualMasterItems.map((st, idx) => ({
      id: st.id,
      defaultOrder: originalOrders[idx] !== undefined && originalOrders[idx] !== originalOrders[idx - 1]
        ? originalOrders[idx]
        : idx + 1,
    }));

    setItems((prev) => {
      const orderMap = new Map(updatedStageOrders.map((u) => [u.id, u.defaultOrder]));
      return prev
        .map((st) => (orderMap.has(st.id) ? { ...st, defaultOrder: orderMap.get(st.id) } : st))
        .sort((a, b) => (Number(a.defaultOrder) || 0) - (Number(b.defaultOrder) || 0));
    });

    try {
      await api("/admin/stage-templates/reorder", {
        method: "PUT",
        body: JSON.stringify({ items: updatedStageOrders }),
      });
    } catch (reason: any) {
      setError(reason instanceof Error ? reason.message : "Failed to save stage order");
      await loadStages();
    }
  };

  const handleReorderSubStages = async (
    masterStageId: string,
    sourceSubId: string,
    targetSubId: string,
    placement: "before" | "after" = "before"
  ) => {
    const masterStage = items.find((s) => s.id === masterStageId);
    if (!masterStage || !masterStage.subStages) return;

    const subStages = [...masterStage.subStages];
    const sourceIndex = subStages.findIndex((s: any) => s.id === sourceSubId);
    const targetIndex = subStages.findIndex((s: any) => s.id === targetSubId);
    if (sourceIndex === -1 || targetIndex === -1 || sourceIndex === targetIndex) return;

    const [moved] = subStages.splice(sourceIndex, 1);
    const insertIndex = placement === "after"
      ? (targetIndex > sourceIndex ? targetIndex : targetIndex + 1)
      : (targetIndex > sourceIndex ? targetIndex - 1 : targetIndex);
    subStages.splice(Math.max(0, Math.min(insertIndex, subStages.length)), 0, moved);

    const updatedSubOrders = subStages.map((sub: any, idx: number) => ({
      id: sub.id,
      defaultOrder: idx + 1,
    }));

    setItems((prev) =>
      prev.map((st) => {
        if (st.id !== masterStageId) return st;
        const orderMap = new Map(updatedSubOrders.map((u) => [u.id, u.defaultOrder]));
        return {
          ...st,
          subStages: st.subStages
            .map((sub: any) => (orderMap.has(sub.id) ? { ...sub, defaultOrder: orderMap.get(sub.id) } : sub))
            .sort((a: any, b: any) => (Number(a.defaultOrder) || 0) - (Number(b.defaultOrder) || 0)),
        };
      })
    );

    try {
      await api(`/admin/stage-templates/${masterStageId}/sub-stages/reorder`, {
        method: "PUT",
        body: JSON.stringify({ items: updatedSubOrders }),
      });
    } catch (reason: any) {
      setError(reason instanceof Error ? reason.message : "Failed to save sub-stage order");
      await loadStages();
    }
  };

  const handleMoveStage = async (deptId: string, stageId: string, direction: -1 | 1) => {
    const deptStages = getDepartmentStages(deptId);
    const currIndex = deptStages.findIndex((s) => s.id === stageId);
    if (currIndex === -1) return;
    const targetIndex = currIndex + direction;
    if (targetIndex < 0 || targetIndex >= deptStages.length) return;
    const targetStage = deptStages[targetIndex];
    await handleReorderWithinDepartment(deptId, stageId, targetStage.id, direction === -1 ? "before" : "after");
  };

  const handleMoveSubStage = async (masterStageId: string, subStageId: string, direction: -1 | 1) => {
    const masterStage = items.find((s) => s.id === masterStageId);
    if (!masterStage || !masterStage.subStages) return;
    const currIndex = masterStage.subStages.findIndex((s: any) => s.id === subStageId);
    if (currIndex === -1) return;
    const targetIndex = currIndex + direction;
    if (targetIndex < 0 || targetIndex >= masterStage.subStages.length) return;
    const targetSub = masterStage.subStages[targetIndex];
    await handleReorderSubStages(masterStageId, subStageId, targetSub.id, direction === -1 ? "before" : "after");
  };

  const handleNestUnderPreceding = (
    deptId: string,
    stageId: string,
    stageName: string,
    currentIndex: number,
    stagesList: any[]
  ) => {
    if (currentIndex <= 0) {
      setError("A stage with no valid preceding parent cannot be nested.");
      return;
    }
    const stageObj = stagesList[currentIndex];
    if (stageObj?.subStages && stageObj.subStages.length > 0) {
      setError("Cannot nest a stage that already has sub-stages.");
      return;
    }
    const parentStage = stagesList[currentIndex - 1];
    if (!parentStage || parentStage.id === stageId) {
      setError("Cannot nest a stage under itself.");
      return;
    }

    const h = loadDepartmentHierarchy(deptId);
    h.promotedSubStages = h.promotedSubStages.filter((id) => id !== stageId);
    h.nestedUnder[stageId] = parentStage.id;
    if (h.order) {
      h.order = h.order.filter((id) => id !== stageId);
    }
    saveDepartmentHierarchy(deptId, h);
    setHierarchyVersion((v) => v + 1);
    setError("");
    setSuccessNotice(`Nested "${stageName}" under "${parentStage.name}".`);
  };

  const handlePromoteToMaster = async (
    deptId: string,
    subId: string,
    subName: string,
    formerParentId?: string
  ) => {
    const h = loadDepartmentHierarchy(deptId);
    if (!h.order) h.order = [];

    const currentStages = getDepartmentStages(deptId);

    // Determine former parent to position the promoted stage immediately after it
    const effectiveParentId =
      formerParentId ||
      h.nestedUnder[subId] ||
      currentStages.find((st) => st.subStages?.some((sub: any) => sub.id === subId))?.id;

    // If it was nested under a parent via nestedUnder, remove that parent relationship
    if (h.nestedUnder[subId]) {
      delete h.nestedUnder[subId];
    } else if (!h.promotedSubStages.includes(subId)) {
      h.promotedSubStages.push(subId);
    }

    const stageIds = currentStages.map((s) => s.id).filter((id) => id !== subId);
    let targetIndex = stageIds.length;
    if (effectiveParentId) {
      const pIdx = stageIds.indexOf(effectiveParentId);
      if (pIdx !== -1) {
        targetIndex = pIdx + 1;
      }
    }
    stageIds.splice(targetIndex, 0, subId);
    h.order = stageIds;

    saveDepartmentHierarchy(deptId, h);
    setHierarchyVersion((v) => v + 1);
    setError("");
    setSuccessNotice(`Promoted "${subName}" to main level.`);

    // Persist master stage orders to API
    const masterItems = items.filter((item) => stageIds.includes(item.id));
    if (masterItems.length > 0) {
      const orderPayload = masterItems.map((st) => ({
        id: st.id,
        defaultOrder: stageIds.indexOf(st.id) + 1,
      }));
      void api("/admin/stage-templates/reorder", {
        method: "PUT",
        body: JSON.stringify({ items: orderPayload }),
      }).catch(() => { });
    }
  };

  const handleDragStart = (
    e: React.DragEvent,
    deptId: string,
    id: string,
    type: "master" | "sub",
    name: string,
    parentId?: string,
    originType?: "master" | "sub"
  ) => {
    e.stopPropagation();
    if (!canManage) return;
    const itemData = { deptId, id, type, name, parentId, originType: originType || type };
    dragHandledRef.current = false;
    draggedItemRef.current = itemData;
    dragStartXRef.current = e.clientX;
    dragDeltaXRef.current = 0;
    dragOverTargetRef.current = null;

    setDraggedItem(itemData);
    setDragStartX(e.clientX);
    setDragDeltaX(0);
    setDragOverTarget(null);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", id);
  };

  const handleDragOverMaster = (e: React.DragEvent, deptId: string, stage: any) => {
    if (!canManage || !draggedItemRef.current) return;
    if (draggedItemRef.current.deptId !== deptId) {
      e.dataTransfer.dropEffect = "none";
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";

    updateDragDeltaX(e.clientX);
    const currentDeltaX = dragDeltaXRef.current;

    if (draggedItemRef.current.type === "sub" && currentDeltaX < -HORIZONTAL_NEST_THRESHOLD) {
      const target = { id: draggedItemRef.current.id, placement: "outdent" as const, parentId: draggedItemRef.current.parentId };
      dragOverTargetRef.current = target;
      setDragOverTarget(target);
      return;
    }

    if (draggedItemRef.current.id === stage.id) {
      if (draggedItemRef.current.type === "master" && currentDeltaX > HORIZONTAL_NEST_THRESHOLD) {
        const target = { id: stage.id, placement: "nest" as const };
        dragOverTargetRef.current = target;
        setDragOverTarget(target);
      } else {
        dragOverTargetRef.current = null;
        setDragOverTarget(null);
      }
      return;
    }

    if (draggedItemRef.current.type === "master" && currentDeltaX > HORIZONTAL_NEST_THRESHOLD) {
      const target = { id: stage.id, placement: "nest" as const };
      dragOverTargetRef.current = target;
      setDragOverTarget(target);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const relY = e.clientY - rect.top;
    const placement: "before" | "after" = relY < rect.height / 2 ? "before" : "after";
    const target = { id: stage.id, placement };
    dragOverTargetRef.current = target;
    setDragOverTarget(target);
  };

  const handleDragOverSub = (e: React.DragEvent, deptId: string, sub: any, parentId: string) => {
    e.stopPropagation();
    if (!canManage || !draggedItemRef.current) return;
    if (draggedItemRef.current.deptId !== deptId) {
      e.dataTransfer.dropEffect = "none";
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";

    updateDragDeltaX(e.clientX);
    const currentDeltaX = dragDeltaXRef.current;

    if (draggedItemRef.current.type === "sub" && currentDeltaX < -HORIZONTAL_NEST_THRESHOLD) {
      const target = { id: draggedItemRef.current.id, placement: "outdent" as const, parentId: draggedItemRef.current.parentId || parentId };
      dragOverTargetRef.current = target;
      setDragOverTarget(target);
      return;
    }

    if (draggedItemRef.current.id === sub.id) {
      dragOverTargetRef.current = null;
      setDragOverTarget(null);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const relY = e.clientY - rect.top;
    const placement: "before" | "after" = relY < rect.height / 2 ? "before" : "after";
    const target = { id: sub.id, placement, parentId };
    dragOverTargetRef.current = target;
    setDragOverTarget(target);
  };

  const handleDragEnd = (deptId: string) => {
    if (!dragHandledRef.current && draggedItemRef.current) {
      const dragged = draggedItemRef.current;
      const currentDeltaX = dragDeltaXRef.current;
      const targetPlacement = dragOverTargetRef.current?.placement;

      if (dragged.type === "sub" && (currentDeltaX < -HORIZONTAL_NEST_THRESHOLD || targetPlacement === "outdent")) {
        void handleFinishDrag(deptId);
        return;
      }
      if (dragged.type === "master" && (currentDeltaX > HORIZONTAL_NEST_THRESHOLD || targetPlacement === "nest")) {
        void handleFinishDrag(deptId);
        return;
      }
    }
    cleanupDrag();
  };

  const handleFinishDrag = async (deptId: string, targetId?: string) => {
    if (dragHandledRef.current) return;
    const dragged = draggedItemRef.current;
    if (!dragged || dragged.deptId !== deptId) {
      cleanupDrag();
      return;
    }

    const currentDeltaX = dragDeltaXRef.current;
    const targetPlacement = dragOverTargetRef.current?.placement;
    const targetParentId = dragOverTargetRef.current?.parentId;

    // 1. Horizontal Drag Left -> Promote sub-stage to top level
    if (dragged.type === "sub" && (currentDeltaX < -HORIZONTAL_NEST_THRESHOLD || targetPlacement === "outdent")) {
      dragHandledRef.current = true;
      const { id: sourceId, name: sourceName, parentId: sourceParentId } = dragged;
      cleanupDrag();
      await handlePromoteToMaster(deptId, sourceId, sourceName || "stage", sourceParentId || targetParentId);
      return;
    }

    // 2. Horizontal Drag Right -> Nest master stage under preceding eligible stage
    if (dragged.type === "master" && (currentDeltaX > HORIZONTAL_NEST_THRESHOLD || targetPlacement === "nest")) {
      dragHandledRef.current = true;
      const deptStages = getDepartmentStages(deptId);
      const currIndex = deptStages.findIndex((s) => s.id === dragged.id);
      const stageName = dragged.name || deptStages[currIndex]?.name || "stage";
      cleanupDrag();

      if (currIndex <= 0) {
        setError("A stage with no valid preceding parent cannot be nested.");
        return;
      }
      const stageObj = deptStages[currIndex];
      if (stageObj?.subStages && stageObj.subStages.length > 0) {
        setError("Cannot nest a stage that already has sub-stages.");
        return;
      }
      const parentStage = deptStages[currIndex - 1];
      if (!parentStage || parentStage.id === dragged.id) {
        setError("Cannot nest a stage under itself.");
        return;
      }

      handleNestUnderPreceding(deptId, dragged.id, stageName, currIndex, deptStages);
      return;
    }

    // 3. Vertical reordering within level
    if (targetId && targetId !== dragged.id && targetPlacement && targetPlacement !== "nest" && targetPlacement !== "outdent") {
      dragHandledRef.current = true;
      const { id: sourceId, type: sourceType, parentId: sourceParentId } = dragged;
      cleanupDrag();
      if (sourceType === "master") {
        await handleReorderWithinDepartment(deptId, sourceId, targetId, targetPlacement);
      } else if (sourceType === "sub" && sourceParentId && sourceParentId === targetParentId) {
        await handleReorderSubStages(sourceParentId, sourceId, targetId, targetPlacement);
      }
      return;
    }

    cleanupDrag();
  };

  return (
    <ListShell
      title="Add Stages to Departments"
      embedded={embedded}
      action={
        canManage ? (
          <Button type="button" className={masterAddClass} onClick={() => handleOpenAddModal()}>
            <Plus size={16} /> Add Stage
          </Button>
        ) : undefined
      }
    >
      {error && <ErrorNotice message={error} />}
      {!error && successNotice && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {successNotice}
        </div>
      )}

      {/* Departments Section */}
      {departments.length === 0 ? (
        <Card className="p-8 text-center bg-white border border-[#E5EAF2] rounded-2xl shadow-xs">
          <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-full bg-amber-50 text-amber-600">
            <AlertCircle size={24} />
          </div>
          <h3 className="text-base font-bold text-[#17243B]">No Departments Found</h3>
          <p className="mt-1.5 text-xs text-[#69768B] max-w-sm mx-auto">
            Please create a department first before adding stages.
          </p>
          <div className="mt-4">
            <Link
              to="/configuration/departments"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#345CF4] px-4 py-2 text-xs font-semibold text-white hover:bg-[#2347D6] transition-colors"
            >
              <Plus size={15} /> Create Department
            </Link>
          </div>
        </Card>
      ) : (
        <div className="space-y-6">
          {departments.map((dept) => {
            const deptStages = getDepartmentStages(dept.id);

            return (
              <Card
                key={dept.id}
                className={cn(masterSurfaceClass, "space-y-2 overflow-visible p-3 sm:p-4")}
                onDragOver={(e) => {
                  if (draggedItemRef.current && draggedItemRef.current.deptId === dept.id) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    updateDragDeltaX(e.clientX);
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  void handleFinishDrag(dept.id);
                }}
              >
                {/* Department Card Header */}
                <div className="flex items-center justify-between gap-3 rounded-lg border-b border-[#E5EAF2] bg-[#F5F7FB] px-3 py-2">
                  <h3 className="text-base font-bold text-[#17243B]">{dept.name}</h3>

                  <MasterIconButton label="Add Stage" onClick={() => handleOpenAddModal(dept.id)}>
                    <Plus size={16} />
                  </MasterIconButton>
                </div>

                {/* Department Stages List */}
                {deptStages.length > 0 && (
                  <div
                    className="space-y-2"
                    onDragOver={(e) => {
                      if (draggedItemRef.current && draggedItemRef.current.deptId === dept.id) {
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        updateDragDeltaX(e.clientX);
                      }
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      void handleFinishDrag(dept.id);
                    }}
                  >
                    {deptStages.map((item, idx) => (
                      <div
                        key={`${dept.id}-${item.id}`}
                        draggable={canManage && editingInline?.id !== item.id}
                        tabIndex={canManage ? 0 : undefined}
                        onDragStart={(e) => handleDragStart(e, dept.id, item.id, "master", item.name, undefined, item.originType)}
                        onDrag={(e) => updateDragDeltaX(e.clientX)}
                        onDragOver={(e) => handleDragOverMaster(e, dept.id, item)}
                        onDrop={(e) => {
                          e.preventDefault();
                          void handleFinishDrag(dept.id, item.id);
                        }}
                        onDragEnd={() => handleDragEnd(dept.id)}
                        onKeyDown={(e) => {
                          if (!canManage || editingInline?.id === item.id) return;
                          if (e.altKey && e.key === "ArrowUp") {
                            e.preventDefault();
                            void handleMoveStage(dept.id, item.id, -1);
                          } else if (e.altKey && e.key === "ArrowDown") {
                            e.preventDefault();
                            void handleMoveStage(dept.id, item.id, 1);
                          } else if (e.altKey && e.key === "ArrowRight") {
                            e.preventDefault();
                            handleNestUnderPreceding(dept.id, item.id, item.name, idx, deptStages);
                          }
                        }}
                        style={
                          draggedItem?.id === item.id && dragDeltaX > 0
                            ? { transform: `translateX(${Math.min(dragDeltaX, 40)}px)` }
                            : undefined
                        }
                        className={cn(
                          "rounded-lg border border-[#E5EAF2] bg-white px-3 py-2 transition-all space-y-2",
                          canManage && editingInline?.id !== item.id && "cursor-grab active:cursor-grabbing",
                          draggedItem?.id === item.id ? "opacity-35 bg-stone-100" : "hover:border-stone-300 shadow-xs",
                          dragOverTarget?.id === item.id && dragOverTarget?.placement === "before" && "border-t-2 border-[#345CF4]",
                          dragOverTarget?.id === item.id && dragOverTarget?.placement === "after" && "border-b-2 border-[#345CF4]"
                        )}
                        title={canManage ? "Drag to reorder, or drag right to nest. Alt+Up/Down to reorder, Alt+Right to nest." : undefined}
                        aria-label={`${item.name}. Stage ${idx + 1}.`}
                      >
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex items-center gap-2.5 min-w-0 flex-1">
                            <span className="grid h-6 w-6 shrink-0 place-items-center rounded bg-stone-100 text-xs font-bold text-stone-700 font-mono select-none">
                              {idx + 1}
                            </span>

                            {/* Stage Name / Inline Editing */}
                            <div
                              className="min-w-0 flex-1"
                              onMouseDown={(e) => e.stopPropagation()}
                            >
                              {editingInline?.id === item.id ? (
                                <div className="flex items-center gap-2">
                                  <input
                                    ref={inlineEditInputRef}
                                    value={editingInline?.name ?? ""}
                                    onChange={(e) =>
                                      setEditingInline((prev) => (prev ? { ...prev, name: e.target.value, error: undefined } : null))
                                    }
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        void saveInlineEdit();
                                      } else if (e.key === "Escape") {
                                        e.preventDefault();
                                        setEditingInline(null);
                                      }
                                    }}
                                    onBlur={() => {
                                      void handleInlineEditBlur();
                                    }}
                                    disabled={Boolean(editingInline?.isSaving)}
                                    placeholder="Stage name"
                                    className="h-8 px-2.5 py-1 text-sm font-semibold text-stone-900 bg-white border border-[#345CF4] rounded-md shadow-xs focus:outline-none focus:ring-2 focus:ring-[#345CF4]/20 flex-1 min-w-[140px]"
                                  />
                                  {editingInline?.isSaving && <Loader2 size={14} className="animate-spin text-[#345CF4] shrink-0" />}
                                  {editingInline?.error && (
                                    <span className="text-xs text-red-600 shrink-0">{editingInline.error}</span>
                                  )}
                                </div>
                              ) : (
                                <span
                                  role="button"
                                  tabIndex={canManage ? 0 : undefined}
                                  onClick={() => startInlineEdit(item.id, "master", item.name)}
                                  onKeyDown={(e) => {
                                    if ((e.key === "Enter" || e.key === " ") && canManage) {
                                      e.preventDefault();
                                      startInlineEdit(item.id, "master", item.name);
                                    }
                                  }}
                                  className={cn(
                                    "font-semibold text-stone-900 text-sm truncate block select-none",
                                    canManage && "cursor-pointer hover:text-[#345CF4] hover:underline"
                                  )}
                                  title={canManage ? "Click to rename stage" : undefined}
                                >
                                  {item.name}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="inline-flex shrink-0 items-center gap-1" onMouseDown={event => event.stopPropagation()}>
                            <MasterActions name={item.name}
                              onEdit={canManage && editingInline?.id !== item.id ? () => startInlineEdit(item.id, "master", item.name) : undefined}
                              onDelete={authUser?.role === "SUPER_ADMIN" || canManage ? () => {
                                setDeleteStageError(null);
                                setStageToDelete({ type: "master", id: item.id, name: item.name });
                              } : undefined} />
                          </div>
                        </div>

                        {/* Drop indicator when dragging right to nest under this stage */}
                        {dragOverTarget?.id === item.id && dragOverTarget?.placement === "nest" && (
                          <div className="ml-8 my-1 flex items-center gap-2 rounded-lg border-2 border-dashed border-[#345CF4] bg-blue-50/60 p-2 text-xs font-semibold text-[#345CF4] animate-pulse">
                            <CornerDownRight size={14} />
                            <span>Nest under {item.name}</span>
                          </div>
                        )}

                        {/* Visually indented sub-stages */}
                        {item.subStages && item.subStages.length > 0 && (
                          <div
                            className="ml-6 sm:ml-8 pl-3.5 border-l-2 border-stone-200 space-y-1.5 pt-1"
                            onDragOver={(e) => {
                              e.stopPropagation();
                              if (draggedItemRef.current && draggedItemRef.current.deptId === dept.id) {
                                e.preventDefault();
                                e.dataTransfer.dropEffect = "move";
                                updateDragDeltaX(e.clientX);
                              }
                            }}
                            onDrop={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              void handleFinishDrag(dept.id);
                            }}
                          >
                            {item.subStages.map((sub: any, subIdx: number) => (
                              <div
                                key={sub.id}
                                draggable={canManage && editingInline?.id !== sub.id}
                                tabIndex={canManage ? 0 : undefined}
                                onDragStart={(e) => {
                                  e.stopPropagation();
                                  handleDragStart(e, dept.id, sub.id, "sub", sub.name, item.id, sub.originType);
                                }}
                                onDrag={(e) => {
                                  e.stopPropagation();
                                  updateDragDeltaX(e.clientX);
                                }}
                                onDragOver={(e) => {
                                  e.stopPropagation();
                                  handleDragOverSub(e, dept.id, sub, item.id);
                                }}
                                onDrop={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  void handleFinishDrag(dept.id, sub.id);
                                }}
                                onDragEnd={(e) => {
                                  e.stopPropagation();
                                  handleDragEnd(dept.id);
                                }}
                                onKeyDown={(e) => {
                                  if (!canManage || editingInline?.id === sub.id) return;
                                  if (e.altKey && e.key === "ArrowUp") {
                                    e.preventDefault();
                                    void handleMoveSubStage(item.id, sub.id, -1);
                                  } else if (e.altKey && e.key === "ArrowDown") {
                                    e.preventDefault();
                                    void handleMoveSubStage(item.id, sub.id, 1);
                                  } else if (e.altKey && e.key === "ArrowLeft") {
                                    e.preventDefault();
                                    void handlePromoteToMaster(dept.id, sub.id, sub.name, item.id);
                                  }
                                }}
                                style={
                                  draggedItem?.id === sub.id && dragDeltaX < 0
                                    ? { transform: `translateX(${Math.max(dragDeltaX, -40)}px)` }
                                    : undefined
                                }
                                className={cn(
                                  "flex items-center justify-between gap-3 p-2 rounded-lg border border-stone-200/70 bg-stone-50/50 hover:bg-white transition-all",
                                  canManage && editingInline?.id !== sub.id && "cursor-grab active:cursor-grabbing",
                                  draggedItem?.id === sub.id ? "opacity-35 bg-stone-100" : "hover:border-stone-300 shadow-2xs",
                                  dragOverTarget?.id === sub.id && dragOverTarget?.placement === "before" && "border-t-2 border-[#345CF4]",
                                  dragOverTarget?.id === sub.id && dragOverTarget?.placement === "after" && "border-b-2 border-[#345CF4]"
                                )}
                                title={canManage ? "Drag to reorder, or drag left to promote. Alt+Up/Down to reorder, Alt+Left to promote." : undefined}
                                aria-label={`${sub.name}. Sub-stage ${idx + 1}.${subIdx + 1}.`}
                              >
                                <div className="flex items-center gap-2 min-w-0 flex-1">
                                  <span className="text-[11px] font-mono text-stone-500 font-bold shrink-0 select-none">
                                    {idx + 1}.{subIdx + 1}
                                  </span>

                                  {/* Sub-Stage Name / Inline Editing */}
                                  <div
                                    className="min-w-0 flex-1"
                                    onMouseDown={(e) => e.stopPropagation()}
                                  >
                                    {editingInline?.id === sub.id ? (
                                      <div className="flex items-center gap-2">
                                        <input
                                          ref={inlineEditInputRef}
                                          value={editingInline?.name ?? ""}
                                          onChange={(e) =>
                                            setEditingInline((prev) => (prev ? { ...prev, name: e.target.value, error: undefined } : null))
                                          }
                                          onKeyDown={(e) => {
                                            if (e.key === "Enter") {
                                              e.preventDefault();
                                              void saveInlineEdit();
                                            } else if (e.key === "Escape") {
                                              e.preventDefault();
                                              setEditingInline(null);
                                            }
                                          }}
                                          onBlur={() => {
                                            void handleInlineEditBlur();
                                          }}
                                          disabled={Boolean(editingInline?.isSaving)}
                                          placeholder="Sub-stage name"
                                          className="h-7 px-2 py-0.5 text-xs font-medium text-stone-900 bg-white border border-[#345CF4] rounded shadow-xs focus:outline-none focus:ring-1 focus:ring-[#345CF4] flex-1 min-w-[120px]"
                                        />
                                        {editingInline?.isSaving && <Loader2 size={12} className="animate-spin text-[#345CF4] shrink-0" />}
                                        {editingInline?.error && (
                                          <span className="text-[11px] text-red-600 shrink-0">{editingInline.error}</span>
                                        )}
                                      </div>
                                    ) : (
                                      <span
                                        role="button"
                                        tabIndex={canManage ? 0 : undefined}
                                        onClick={() => startInlineEdit(sub.id, "sub", sub.name)}
                                        onKeyDown={(e) => {
                                          if ((e.key === "Enter" || e.key === " ") && canManage) {
                                            e.preventDefault();
                                            startInlineEdit(sub.id, "sub", sub.name);
                                          }
                                        }}
                                        className={cn(
                                          "font-medium text-stone-800 text-xs sm:text-sm truncate block select-none",
                                          canManage && "cursor-pointer hover:text-[#345CF4] hover:underline"
                                        )}
                                        title={canManage ? "Click to rename sub-stage" : undefined}
                                      >
                                        {sub.name}
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div className="inline-flex shrink-0 items-center gap-1" onMouseDown={event => event.stopPropagation()}>
                                  <MasterActions name={sub.name}
                                    onEdit={canManage && editingInline?.id !== sub.id ? () => startInlineEdit(sub.id, "sub", sub.name) : undefined}
                                    onDelete={authUser?.role === "SUPER_ADMIN" || canManage ? () => {
                                      setDeleteStageError(null);
                                      setStageToDelete({ type: "sub", id: sub.id, name: `${item.name} / ${sub.name}` });
                                    } : undefined} />
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* Live preview when dragging sub-stage left to promote to main level */}
                        {draggedItem?.type === "sub" &&
                          draggedItem?.parentId === item.id &&
                          (dragDeltaX < -HORIZONTAL_NEST_THRESHOLD || dragOverTarget?.placement === "outdent") && (
                            <div className="mt-2.5 flex items-center justify-between gap-3 p-3 rounded-xl border-2 border-dashed border-emerald-500 bg-emerald-50/90 text-emerald-900 shadow-xs animate-pulse">
                              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                <span className="grid h-6 w-6 shrink-0 place-items-center rounded bg-emerald-200 text-xs font-bold text-emerald-800 font-mono select-none">
                                  {idx + 2}
                                </span>
                                <span className="font-semibold text-sm truncate">{draggedItem.name || "Sub-stage"}</span>
                              </div>
                              <span className="text-xs font-semibold text-emerald-700 shrink-0 flex items-center gap-1.5 bg-emerald-100/90 px-2.5 py-1 rounded-md">
                                <CornerUpLeft size={14} />
                                Promote to main stage (after {item.name})
                              </span>
                            </div>
                          )}
                      </div>
                    ))}
                  </div>
                )}



                {/* Inline Stage Creation Input */}
                {addingStageDeptId === dept.id && (
                  <div className="rounded-xl border border-[#345CF4]/30 bg-[#345CF4]/5 p-3.5 space-y-2">
                    <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                      <input
                        ref={inlineInputRef}
                        value={newStageName}
                        onChange={(e) => {
                          setNewStageName(e.target.value);
                          if (createStageError) setCreateStageError(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleSaveInlineStage(dept.id);
                          } else if (e.key === "Escape") {
                            e.preventDefault();
                            setAddingStageDeptId(null);
                            setNewStageName("");
                            setCreateStageError(null);
                          }
                        }}
                        placeholder="Enter stage name and press Enter (Esc to cancel)..."
                        disabled={isSavingStage}
                        autoFocus
                        className="input bg-white flex-1 h-9"
                      />
                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          type="button"
                          disabled={isSavingStage || !newStageName.trim()}
                          onClick={() => void handleSaveInlineStage(dept.id)}
                          className="h-9 px-3.5 text-xs font-semibold"
                        >
                          {isSavingStage ? "Saving..." : "Save"}
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={isSavingStage}
                          onClick={() => {
                            setAddingStageDeptId(null);
                            setNewStageName("");
                            setCreateStageError(null);
                          }}
                          className="h-9 px-3 text-xs"
                          title="Cancel (Esc)"
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                    {createStageError && createStageError.deptId === dept.id && (
                      <p className="text-xs font-medium text-red-600">
                        {createStageError.message}
                      </p>
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {/* Delete Stage Dialog */}
      <ConfirmDeleteDialog
        open={Boolean(stageToDelete)}
        onClose={() => {
          setStageToDelete(null);
          setDeleteStageError(null);
        }}
        recordName={stageToDelete?.name}
        recordType={stageToDelete?.type === "master" ? "stage template" : "sub-stage template"}
        warningMessage="Stages currently assigned to active projects cannot be deleted and should be deactivated instead."
        loading={isDeletingStage}
        error={deleteStageError}
        onConfirm={async () => {
          if (!stageToDelete) return;
          setIsDeletingStage(true);
          setDeleteStageError(null);
          setError("");
          setSuccessNotice("");
          try {
            if (stageToDelete.type === "master") {
              await api(`/admin/stage-templates/${stageToDelete.id}`, { method: "DELETE" });
              departments.forEach((d) => {
                const h = loadDepartmentHierarchy(d.id);
                let changed = false;
                if (h.promotedSubStages.includes(stageToDelete.id)) {
                  h.promotedSubStages = h.promotedSubStages.filter((id) => id !== stageToDelete.id);
                  changed = true;
                }
                if (h.order?.includes(stageToDelete.id)) {
                  h.order = h.order.filter((id) => id !== stageToDelete.id);
                  changed = true;
                }
                for (const [subId, parentId] of Object.entries(h.nestedUnder)) {
                  if (subId === stageToDelete.id || parentId === stageToDelete.id) {
                    delete h.nestedUnder[subId];
                    changed = true;
                  }
                }
                if (changed) saveDepartmentHierarchy(d.id, h);
              });
              setSuccessNotice("Stage deleted successfully.");
            } else {
              await api(`/admin/sub-stage-templates/${stageToDelete.id}`, { method: "DELETE" });
              departments.forEach((d) => {
                const h = loadDepartmentHierarchy(d.id);
                let changed = false;
                if (h.promotedSubStages.includes(stageToDelete.id)) {
                  h.promotedSubStages = h.promotedSubStages.filter((id) => id !== stageToDelete.id);
                  changed = true;
                }
                if (h.order?.includes(stageToDelete.id)) {
                  h.order = h.order.filter((id) => id !== stageToDelete.id);
                  changed = true;
                }
                if (h.nestedUnder[stageToDelete.id]) {
                  delete h.nestedUnder[stageToDelete.id];
                  changed = true;
                }
                if (changed) saveDepartmentHierarchy(d.id, h);
              });
              setSuccessNotice("Sub-stage deleted successfully.");
            }
            setStageToDelete(null);
            setHierarchyVersion((v) => v + 1);
            await loadStages();
          } catch (err: any) {
            setDeleteStageError(err.message || "Failed to delete stage template");
          } finally {
            setIsDeletingStage(false);
          }
        }}
      />

      {/* Add Stage Dialog */}
      <Dialog
        open={openAddModal}
        onClose={() => {
          if (!isSavingModalStage) {
            setOpenAddModal(false);
            setModalError("");
          }
        }}
        title="Add New Stage"
        className="max-w-md"
      >
        <form onSubmit={handleSaveModalStage} className="space-y-4">
          {modalError && <ErrorNotice message={modalError} />}

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#17243B] mb-1.5">
              Department <span className="text-red-500">*</span>
            </label>
            <select
              value={modalDeptId}
              onChange={(e) => setModalDeptId(e.target.value)}
              required
              disabled={isSavingModalStage || departments.length === 0}
              className="w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm text-[#17243B] shadow-xs focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]"
            >
              {departments.length === 0 && <option value="">No departments available</option>}
              {departments.map((dept) => (
                <option key={dept.id} value={dept.id}>
                  {dept.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#17243B] mb-1.5">
              Stage Name <span className="text-red-500">*</span>
            </label>
            <Input
              value={modalStageName}
              onChange={(e) => {
                setModalStageName(e.target.value);
                if (modalError) setModalError("");
              }}
              required
              minLength={2}
              placeholder="e.g. Foundation & Excavation"
              disabled={isSavingModalStage}
              autoFocus
            />
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-[#17243B] mb-1.5">
              Description (Optional)
            </label>
            <textarea
              value={modalDescription}
              onChange={(e) => setModalDescription(e.target.value)}
              rows={2}
              placeholder="Brief description of this stage..."
              disabled={isSavingModalStage}
              className="w-full rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm text-[#17243B] shadow-xs focus:border-[#345CF4] focus:outline-none focus:ring-1 focus:ring-[#345CF4]"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-stone-100">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setOpenAddModal(false);
                setModalError("");
              }}
              disabled={isSavingModalStage}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSavingModalStage || !modalStageName.trim() || !modalDeptId}
            >
              {isSavingModalStage ? "Creating..." : "Create Stage"}
            </Button>
          </div>
        </form>
      </Dialog>
    </ListShell>
  );
}

export function CompanyExpensesPage() {
  const { user: authUser, hasPlanFeature } = useAuth();
  const canDisburse = Boolean(authUser && (authUser.role === "ADMIN" || authUser.role === "SUPER_ADMIN" || authUser.role === "OWNER") &&
    authUser.permissions.includes("payroll.payments.record") && authUser.permissions.includes("payroll.view") && hasPlanFeature("payroll_management"));
  const [items, setItems] = useState<any[]>([]);
  const [expenseToDelete, setExpenseToDelete] = useState<any | null>(null);
  const [isDeletingExpense, setIsDeletingExpense] = useState(false);
  const [deleteExpenseError, setDeleteExpenseError] = useState<string | null>(null);
  const [expenseTypes, setExpenseTypes] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);
  const expenseSubmission = useRef({ key: crypto.randomUUID(), pending: false });
  const load = () =>
    api<{ items: any[] }>("/admin/company-expenses")
      .then((result) => setItems(result.items))
      .catch((reason) => setError(reason.message));
  useEffect(() => {
    void load();
    api<{ items: any[] }>("/admin/expense-types")
      .then((res) => setExpenseTypes(res.items.filter((t) => t.isActive)))
      .catch(() => { });
  }, []);
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (expenseSubmission.current.pending) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const expenseTypeId = data.get("expenseTypeId") ? String(data.get("expenseTypeId")) : null;
    const matched = expenseTypes.find((t) => t.id === expenseTypeId);
    const category = matched ? (matched.code || matched.name) : String(data.get("category") || "OTHER");

    expenseSubmission.current.pending = true;
    try {
      await api("/admin/company-expenses", {
        method: "POST",
        body: JSON.stringify({
          category,
          expenseTypeId,
          description: data.get("description"),
          amountPaise: rupeesToPaise(String(data.get("amount"))),
          paymentStatus: data.get("paymentStatus"),
          expenseDate: data.get("date"),
          payeeName: data.get("payee") || null,
          reference: data.get("reference"),
          idempotencyKey: expenseSubmission.current.key,
        }),
      });
      expenseSubmission.current.key = crypto.randomUUID();
      window.dispatchEvent(new Event("tavattam:balance-updated"));
      form.reset();
      setOpen(false);
      await load();
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to record company expense",
      );
    } finally {
      expenseSubmission.current.pending = false;
    }
  };
  return (
    <ListShell
      eyebrow="Company finance"
      title="Company Expenses"
      action={
        <div className="flex flex-wrap gap-2">
          {canDisburse && <>
            <Link to="/payroll/records?disbursement=salary" className="rounded-md border px-3 py-2 text-sm font-medium">Record salary payment</Link>
            <Link to="/payroll/records?disbursement=advance" className="rounded-md border px-3 py-2 text-sm font-medium">Record salary advance</Link>
          </>}
          <Button onClick={() => setOpen(!open)}>
            <Plus size={17} /> Add expense
          </Button>
        </div>
      }
    >
      {error && <ErrorNotice message={error} />}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Record Company Expense"
        className="w-[min(44rem,calc(100%-2rem))]"
      >
        <form className="grid gap-4 sm:grid-cols-2" onSubmit={submit}>
          {expenseTypes.length > 0 ? (
            <label>
              <span className="label">Expense Type</span>
              <select className="field" name="expenseTypeId">
                <option value="">Select expense type</option>
                {expenseTypes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.code})
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label>
              <span className="label">Category</span>
              <select className="field" name="category">
                <option value="OFFICE_RENT">Office rent</option>
                <option value="UTILITIES">Utilities</option>
                <option value="ADMINISTRATION">Administration</option>
                <option value="OFFICE_MAINTENANCE">Office maintenance</option>
                <option value="OTHER">Other</option>
              </select>
            </label>
          )}
          <Field label="Description" name="description" />
          <Field label="Amount (INR)" name="amount" type="number" />
          <Field label="Expense date" name="date" type="date" />
          <Field label="Payee (optional)" name="payee" optional />
          <Field label="Reference (optional)" name="reference" optional />
          <label>
            <span className="label">Payment status</span>
            <select className="field" name="paymentStatus">
              <option value="PAID">Paid</option>
              <option value="UNPAID">Unpaid</option>
            </select>
          </label>
          <div className="sm:col-span-2 flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Record expense</Button>
          </div>
        </form>
      </Dialog>
      <Card>
        {items.length ? (
          <div className="divide-y divide-stone-100">
            {items.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-4 px-5 py-4"
              >
                <div>
                  <p className="font-medium">{item.description}</p>
                  <p className="text-xs text-stone-500">
                    {item.category.replaceAll("_", " ")} · {item.expenseDate}
                    {item.payeeName ? ` · ${item.payeeName}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <div className="text-right">
                    <p className="font-medium">{formatInr(item.amountPaise)}</p>
                    <p className="text-xs text-stone-500">{item.paymentStatus}</p>
                  </div>
                  {(authUser?.role === "SUPER_ADMIN" || authUser?.role === "ADMIN" || authUser?.role === "OWNER") && authUser.permissions.includes("expenses.approve") && !["PAID", "APPROVED"].includes(item.paymentStatus) && (
                    <DeleteButton
                      onClick={() => {
                        setDeleteExpenseError(null);
                        setExpenseToDelete(item);
                      }}
                    />
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState title="No company expenses found" />
        )}
      </Card>
      <ConfirmDeleteDialog
        open={Boolean(expenseToDelete)}
        recordName={expenseToDelete?.description || "expense"}
        recordType="company expense"
        error={deleteExpenseError}
        loading={isDeletingExpense}
        onConfirm={async () => {
          if (!expenseToDelete) return;
          setIsDeletingExpense(true);
          setDeleteExpenseError(null);
          try {
            await api(`/admin/company-expenses/${expenseToDelete.id}`, { method: "DELETE" });
            setExpenseToDelete(null);
            await load();
          } catch (err: any) {
            setDeleteExpenseError(err.message || "Failed to delete company expense");
          } finally {
            setIsDeletingExpense(false);
          }
        }}
        onClose={() => {
          setExpenseToDelete(null);
          setDeleteExpenseError(null);
        }}
      />
    </ListShell>
  );
}

type VendorTypeMasterItem = { id: string; name: string; isActive: boolean; vendorCount: number };

export function VendorTypesPage() {
  const { user } = useAuth();
  const [items, setItems] = useState<VendorTypeMasterItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [form, setForm] = useState<{ item?: VendorTypeMasterItem }>();
  const [toDelete, setToDelete] = useState<VendorTypeMasterItem>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [dialogError, setDialogError] = useState("");

  async function load() {
    try {
      const result = await api<{ items: VendorTypeMasterItem[] }>("/admin/vendor-types");
      setItems(result.items);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to load vendor types.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  function openForm(item?: VendorTypeMasterItem) {
    setDialogError("");
    setForm({ item });
  }

  async function mutate(path: string, method: string, payload?: object) {
    if (busy) return;
    const dialog = Boolean(form || toDelete);
    setBusy(true);
    setError("");
    setSuccess("");
    setDialogError("");
    try {
      await api(`/admin/vendor-types${path}`, { method, ...(payload && { body: JSON.stringify(payload) }) });
      setForm(undefined);
      setToDelete(undefined);
      if (method === "DELETE") setSuccess("Vendor type deleted successfully.");
      await load();
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Unable to save the vendor type.";
      (dialog ? setDialogError : setError)(message);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name") ?? "").trim();
    if (name.length < 2) {
      setDialogError("Enter a vendor type name with at least two characters.");
      return;
    }
    void mutate(form?.item ? `/${form.item.id}` : "", form?.item ? "PATCH" : "POST", { name });
  }

  const query = search.trim().toLowerCase();
  const visibleItems = items.filter(item => item.name.toLowerCase().includes(query));
  const canDelete = Boolean(user && ["SUPER_ADMIN", "ADMIN", "OWNER"].includes(user.role)
    && user.permissions.includes("settings.manage"));

  return (
    <ListShell title="Vendor Types" embedded action={<Button type="button" className={masterAddClass} onClick={() => openForm()} disabled={busy}>
      <Plus size={16} /> Add Vendor Type
    </Button>}>
      {error && <ErrorNotice message={error} />}
      {success && <p role="status" className="mb-3 text-sm text-emerald-700">{success}</p>}
      <MasterSearch placeholder="Search Vendor Types"
        value={search} onChange={event => setSearch(event.target.value)} />
      <MasterTable>
        <thead>
          <tr><th scope="col">Vendor Type</th><th scope="col" className="w-24 text-center">Status</th>
            <th scope="col" className="w-28 text-right">Actions</th></tr>
        </thead>
        <tbody>
          {visibleItems.map(item => (
            <tr key={item.id} className={masterRowClass}>
              <td className="min-w-24 break-words font-semibold">{item.name}</td>
              <td className="text-center"><MasterStatus active={item.isActive} /></td>
              <td className="text-right">
                <MasterActions name={item.name} active={item.isActive} disabled={busy} onEdit={() => openForm(item)}
                  onToggle={() => void mutate(`/${item.id}`, "PATCH", { isActive: !item.isActive })}
                  onDelete={canDelete && item.vendorCount === 0
                    ? () => { setDialogError(""); setToDelete(item); } : undefined}
                  deleteUnavailableReason={canDelete && item.vendorCount > 0
                    ? "This vendor type is currently in use. Please deactivate it instead."
                    : undefined} />
              </td>
            </tr>
          ))}
          {visibleItems.length === 0 && <tr><td colSpan={3} className="text-center text-[#69768B]">
            {loading ? "Loading vendor types…" : "No vendor types found."}
          </td></tr>}
        </tbody>
      </MasterTable>
      {form && <Dialog open title={form.item ? "Edit Vendor Type" : "Add Vendor Type"}
        className="max-w-md" onClose={() => { if (!busy) setForm(undefined); }}>
        <form className="space-y-4" onSubmit={submit}>
          {dialogError && <ErrorNotice message={dialogError} />}
          <label className="block">
            <span className="label">Vendor Type Name</span>
            <Input autoFocus name="name" required minLength={2} maxLength={80} defaultValue={form.item?.name} disabled={busy} />
          </label>
          <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => setForm(undefined)}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save"}</Button>
          </div>
        </form>
      </Dialog>}
      {toDelete && <ConfirmDeleteDialog open recordType="vendor type" recordName={toDelete.name} loading={busy} error={dialogError}
        onClose={() => { if (!busy) setToDelete(undefined); }} onConfirm={() => void mutate(`/${toDelete.id}`, "DELETE")} />}
    </ListShell>
  );
}

export function ExpenseTypesPage({ embedded = false }: { embedded?: boolean } = {}) {
  const { user: authUser } = useAuth();
  const [items, setItems] = useState<any[]>([]);
  const [expenseTypeToDelete, setExpenseTypeToDelete] = useState<any | null>(null);
  const [isDeletingExpType, setIsDeletingExpType] = useState(false);
  const [deleteExpTypeError, setDeleteExpTypeError] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [openAdd, setOpenAdd] = useState(false);
  const [editingItem, setEditingItem] = useState<any | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "INACTIVE">("ALL");

  const load = () =>
    api<{ items: any[] }>("/admin/expense-types")
      .then((typesRes) => {
        setItems(typesRes.items);
      })
      .catch((reason) => setError(reason.message));

  useEffect(() => {
    void load();
  }, []);

  const submitCreate = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError("");
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get("name") || "").trim();
    if (!name) return;
    try {
      await api("/admin/expense-types", {
        method: "POST",
        body: JSON.stringify({
          name,
          description: String(data.get("description") || "").trim(),
        }),
      });
      form.reset();
      setOpenAdd(false);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to create expense type");
    }
  };

  const submitEdit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editingItem) return;
    setError("");
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") || "").trim();
    if (!name) return;
    try {
      await api(`/admin/expense-types/${editingItem.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name,
          description: String(data.get("description") || "").trim(),
        }),
      });
      setEditingItem(null);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update expense type");
    }
  };

  const toggleStatus = async (item: any) => {
    setError("");
    try {
      await api(`/admin/expense-types/${item.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: !item.isActive }),
      });
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update expense type status");
    }
  };

  const filteredItems = items.filter((item) => {
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchName = item.name.toLowerCase().includes(q);
      const matchDesc = item.description?.toLowerCase().includes(q);
      if (!matchName && !matchDesc) return false;
    }
    if (statusFilter === "ACTIVE" && !item.isActive) return false;
    if (statusFilter === "INACTIVE" && item.isActive) return false;
    return true;
  });

  return (
    <ListShell
      eyebrow="Finance & Accounting"
      title="Expense Types"
      embedded={embedded}
      action={
        <Button type="button" className={masterAddClass} onClick={() => setOpenAdd((prev) => !prev)}>
          <Plus size={16} /> Add Expense Type
        </Button>
      }
    >
      {error && <ErrorNotice message={error} />}

      {/* Filter / Search Bar */}
      <div className={masterFilterClass}>
          <MasterSearch
            placeholder="Search expense types..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        <div className="flex items-center gap-2">
          <Dropdown
            value={statusFilter}
            onChange={(value) => setStatusFilter(value as "ALL" | "ACTIVE" | "INACTIVE")}
            ariaLabel="Filter expense types by status"
            options={[
              { value: "ALL", label: "All Status" },
              { value: "ACTIVE", label: "Active Only" },
              { value: "INACTIVE", label: "Inactive Only" },
            ]}
            className="w-36 shrink-0"
          />
        </div>
      </div>

      <Dialog
        open={openAdd}
        onClose={() => setOpenAdd(false)}
        title="Add New Expense Type"
        className="w-[min(38rem,calc(100%-2rem))]"
      >
        <form className="space-y-4" onSubmit={submitCreate}>
          <label className="block">
            <span className="label">Expense Type Name</span>
            <Input
              name="name"
              required
              minLength={2}
              placeholder="e.g. Site Travel & Fuel"
            />
          </label>
          <label className="block">
            <span className="label">Description (Optional)</span>
            <Input
              name="description"
              placeholder="Brief description of this expense type (optional)"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <Button type="button" variant="secondary" onClick={() => setOpenAdd(false)}>
              Cancel
            </Button>
            <Button type="submit">Create Expense Type</Button>
          </div>
        </form>
      </Dialog>

      {editingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <Card className="erp-modal-surface w-full max-w-md p-6 bg-white shadow-xl animate-in fade-in zoom-in-95">
            <div className="flex items-center justify-between pb-4 border-b border-stone-200">
              <h2 className="text-lg font-semibold text-stone-900">Edit Expense Type</h2>
              <Button variant="ghost" className="h-8 px-2" onClick={() => setEditingItem(null)}>
                <X size={17} />
              </Button>
            </div>
            <form className="mt-4 space-y-4" onSubmit={submitEdit}>
              <label className="block">
                <span className="label">Expense Type Name</span>
                <Input name="name" defaultValue={editingItem.name} required minLength={2} />
              </label>
              <label className="block">
                <span className="label">Description (Optional)</span>
                <Input name="description" defaultValue={editingItem.description || ""} />
              </label>

              <div className="flex justify-end gap-2 pt-4 border-t border-stone-200">
                <Button type="button" variant="secondary" onClick={() => setEditingItem(null)}>
                  Cancel
                </Button>
                <Button type="submit">Save Changes</Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      <MasterTable>
        <thead><tr>
          <th scope="col">Expense Type</th>
          <th scope="col" className="text-center">Status</th>
          <th scope="col" className="text-right">Actions</th>
        </tr></thead>
        <tbody>
          {filteredItems.map(item => (
            <tr key={item.id} className={masterRowClass}>
              <td className="min-w-28 break-words">
                <p className="font-semibold">{item.name}</p>
                {item.description && <p className="mt-0.5 text-[#69768B]">{item.description}</p>}
              </td>
              <td className="text-center"><MasterStatus active={Boolean(item.isActive)} /></td>
              <td className="text-right">
                <MasterActions name={item.name} active={Boolean(item.isActive)} onEdit={() => setEditingItem(item)}
                  onToggle={() => void toggleStatus(item)}
                  onDelete={(authUser?.role === "SUPER_ADMIN" || authUser?.role === "ADMIN" || authUser?.role === "OWNER") && authUser.permissions.includes("settings.manage") ? () => {
                    setDeleteExpTypeError(null);
                    setExpenseTypeToDelete(item);
                  } : undefined} />
              </td>
            </tr>
          ))}
          {!filteredItems.length && <tr><td colSpan={3} className="text-center text-[#69768B]">No expense types found</td></tr>}
        </tbody>
      </MasterTable>
      <ConfirmDeleteDialog
        open={Boolean(expenseTypeToDelete)}
        recordName={expenseTypeToDelete?.name}
        recordType="expense type"
        error={deleteExpTypeError}
        loading={isDeletingExpType}
        onConfirm={async () => {
          if (!expenseTypeToDelete) return;
          setIsDeletingExpType(true);
          setDeleteExpTypeError(null);
          try {
            await api(`/admin/expense-types/${expenseTypeToDelete.id}`, { method: "DELETE" });
            setExpenseTypeToDelete(null);
            await load();
          } catch (err: any) {
            setDeleteExpTypeError(err.message || "Failed to delete expense type");
          } finally {
            setIsDeletingExpType(false);
          }
        }}
        onClose={() => {
          setExpenseTypeToDelete(null);
          setDeleteExpTypeError(null);
        }}
      />
    </ListShell>
  );
}

export function ProfilePage() {
  const { user, refresh, logout } = useAuth();
  const [error, setError] = useState("");
  const [infoNotice, setInfoNotice] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ currentPassword?: string; newPassword?: string }>({});
  const [saved, setSaved] = useState(false);

  // Edit profile state
  const [editingInfo, setEditingInfo] = useState(false);
  const [nameInput, setNameInput] = useState(user?.displayName ?? "");
  const [emailInput, setEmailInput] = useState(user?.email ?? "");
  const [contactInput, setContactInput] = useState(user?.contactNumber ?? "");
  const [currentPasswordInput, setCurrentPasswordInput] = useState("");
  const [savingInfo, setSavingInfo] = useState(false);
  const [profileData, setProfileData] = useState<any | null>(null);
  const [profileDocuments, setProfileDocuments] = useState<any[]>([]);

  useEffect(() => {
    if (user) {
      setNameInput(user.displayName);
      setEmailInput(user.email);
      setContactInput(user.contactNumber ?? "");
    }
  }, [user]);

  useEffect(() => {
    if (!user?.id) return;
    let active = true;
    void api<{ profile: any; documents: any[] }>("/auth/profile")
      .then((result) => {
        if (!active) return;
        setProfileData(result.profile);
        setProfileDocuments(result.documents || []);
      })
      .catch((reason) => {
        if (active) setError(reason instanceof Error ? reason.message : "Unable to load profile details");
      });
    return () => { active = false; };
  }, [user?.id, user?.displayName, user?.email, user?.contactNumber]);

  const emailChanged = user ? emailInput.trim().toLowerCase() !== user.email.toLowerCase() : false;

  const handleUpdateInfo = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    setInfoNotice("");
    setSavingInfo(true);

    try {
      if (!nameInput.trim() || nameInput.trim().length < 2) {
        throw new Error("Full name must contain at least 2 characters");
      }
      if (!emailInput.trim() || !emailInput.includes("@")) {
        throw new Error("Please enter a valid email address");
      }
      if (emailChanged && !currentPasswordInput) {
        throw new Error("Please enter your current password to confirm email change");
      }
      await api("/auth/profile", {
        method: "PATCH",
        body: JSON.stringify({
          displayName: nameInput.trim(),
          email: emailInput.trim().toLowerCase(),
          contactNumber: contactInput.trim() || null,
          currentPassword: emailChanged ? currentPasswordInput : undefined,
        }),
      });
      setInfoNotice("Personal details updated successfully.");
      setEditingInfo(false);
      setCurrentPasswordInput("");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update personal details");
    } finally {
      setSavingInfo(false);
    }
  };

  const submitPassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const currentPassword = String(data.get("currentPassword") ?? "");
    const newPassword = String(data.get("newPassword") ?? "");
    setError("");
    setFieldErrors({});
    setSaved(false);

    const validation = passwordChangeSchema.safeParse({ currentPassword, newPassword });
    if (!validation.success) {
      const errors: { currentPassword?: string; newPassword?: string } = {};
      for (const issue of validation.error.issues) {
        const field = issue.path[0] as "currentPassword" | "newPassword";
        if (field && !errors[field]) {
          errors[field] = issue.message;
        }
      }
      setFieldErrors(errors);
      setError(validation.error.issues[0]?.message ?? "Please fix the errors below");
      return;
    }

    if (user?.email && newPassword.toLowerCase() === user.email.toLowerCase()) {
      setFieldErrors({ newPassword: "New password cannot be identical to your registered email address" });
      setError("New password cannot be identical to your registered email address");
      return;
    }

    try {
      const res = await api<{ success?: boolean; csrfToken?: string }>("/auth/password", {
        method: "POST",
        body: JSON.stringify({
          currentPassword,
          newPassword,
        }),
      });
      if (res?.csrfToken) {
        setCsrfToken(res.csrfToken);
      }
      setSaved(true);
      await refresh();
    } catch (reason) {
      if (reason instanceof ApiClientError) {
        if (reason.code === "PASSWORD_INCORRECT") {
          setFieldErrors({ currentPassword: reason.message });
        } else if (reason.details && typeof reason.details === "object") {
          const details = reason.details as Record<string, string[]>;
          const errors: { currentPassword?: string; newPassword?: string } = {};
          if (details.currentPassword?.[0]) errors.currentPassword = details.currentPassword[0];
          if (details.newPassword?.[0]) errors.newPassword = details.newPassword[0];
          setFieldErrors(errors);
        }
      }
      setError(
        reason instanceof Error ? reason.message : "Unable to change password",
      );
    }
  };

  return (
    <ListShell
      eyebrow="Account"
      title="My Profile"
      action={
        <Button
          variant="secondary"
          onClick={() => void logout()}
          className="h-9 border-red-200 px-3 text-xs text-red-700 hover:bg-red-50 hover:text-red-800"
        >
          <LogOut size={16} /> Sign out
        </Button>
      }
    >
      {error && <ErrorNotice message={error} />}
      {infoNotice && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {infoNotice}
        </div>
      )}
      {saved && (
        <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          Password changed successfully. All other sessions have been signed out.
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Personal Details Card */}
        <Card className="border-[#345CF4]/20 p-4 shadow-sm sm:p-6 lg:col-span-2">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-[#345CF4]/15 bg-[#345CF4]/[0.06] p-3">
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-[#E0EFFF] text-[#345CF4]"><UserRound size={18} /></span>
              <h2 className="truncate text-sm font-semibold text-stone-900 sm:text-base">Personal Information</h2>
            </div>
            {!editingInfo && (
              <Button
                variant="secondary"
                className="h-8 shrink-0 gap-1.5 px-2.5 text-xs"
                onClick={() => setEditingInfo(true)}
              >
                <Pencil size={13} /> <span>Edit Details</span>
              </Button>
            )}
          </div>

          <div className="mt-5 grid min-w-0 gap-5 lg:grid-cols-[25%_minmax(0,1fr)] lg:gap-6">
            {/* Profile Photo Upload Section */}
            <div className="flex min-w-0 flex-col lg:justify-center lg:border-r lg:border-stone-100 lg:pr-6">
              <label className="mb-2.5 block text-xs font-semibold uppercase tracking-wider text-stone-700">
                Profile Photo
              </label>
              <ProfilePhotoUpload
                currentAvatarUrl={user?.avatarUrl}
                displayName={user?.displayName || "User"}
                size="lg"
                desktopVertical
                desktopSubtitle={(profileData?.role || user?.role || "").replaceAll("_", " ")}
                onPhotoUpdated={async () => {
                  await refresh();
                }}
              />
            </div>

            <div className="min-w-0">
            {editingInfo ? (
            <form onSubmit={handleUpdateInfo} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Full Name
                </label>
                <Input
                  required
                  value={nameInput}
                  onChange={(e) => setNameInput(e.target.value)}
                  className="mt-1"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Email Address
                </label>
                <Input
                  type="email"
                  required
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  className="mt-1"
                />
              </div>

              {emailChanged && (
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                    Current Password <span className="text-amber-600 font-normal normal-case">(Required to confirm email change)</span>
                  </label>
                  <Input
                    type="password"
                    required
                    placeholder="Enter your current password"
                    value={currentPasswordInput}
                    onChange={(e) => setCurrentPasswordInput(e.target.value)}
                    className="mt-1"
                  />
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Contact Number
                </label>
                <Input
                  type="tel"
                  placeholder="e.g. +91 98765 43210"
                  value={contactInput}
                  onChange={(e) => setContactInput(e.target.value)}
                  className="mt-1"
                />
              </div>

              <div className="flex items-center gap-3 pt-2">
                <Button type="submit" disabled={savingInfo}>
                  {savingInfo ? "Saving…" : "Save changes"}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setEditingInfo(false);
                    setNameInput(user?.displayName ?? "");
                    setEmailInput(user?.email ?? "");
                    setContactInput(user?.contactNumber ?? "");
                    setCurrentPasswordInput("");
                  }}
                >
                  Cancel
                </Button>
              </div>
            </form>
          ) : (
            <dl className="grid gap-3 sm:grid-cols-2 sm:gap-x-5">
              <Data icon={<UserRound size={15} />} label="Full Name" value={profileData?.displayName || user?.displayName || ""} />
              <Data icon={<Mail size={15} />} label="Email Address" value={profileData?.email || user?.email || ""} />
              <Data icon={<ShieldCheck size={15} />} label="Account Role" value={(profileData?.role || user?.role || "").replaceAll("_", " ")} />
              {user?.clientCode && <Data icon={<Tag size={15} />} label="Client Code" value={user.clientCode} />}
              <Data icon={<Phone size={15} />} label="Contact Number" value={profileData?.contactNumber || user?.contactNumber || "Not provided"} />
              <Data icon={<Phone size={15} />} label="Emergency Contact Number" value={profileData?.emergencyContactNumber || "Not provided"} />
              <div className="sm:col-span-2"><Data icon={<MapPin size={15} />} label="Address" value={profileData?.address || "Not provided"} /></div>
            </dl>
          )}
            </div>
          </div>
        </Card>

        <Card className="border-[#345CF4]/15 p-4 shadow-sm sm:p-6">
          <div className="flex items-center gap-2 rounded-xl bg-[#345CF4]/[0.06] p-3">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#E0EFFF] text-[#345CF4]"><FolderKanban size={16} /></span>
            <h2 className="font-semibold text-stone-900">Employment Details</h2>
          </div>
          <dl className="mt-4 grid gap-3 sm:grid-cols-2">
            <Data icon={<Users size={15} />} label="Department" value={profileData?.department || user?.department || "Not assigned"} />
            <Data icon={<FolderKanban size={15} />} label="Designation" value={profileData?.designation || "Not provided"} />
            <Data icon={<Calendar size={15} />} label="Joining Date" value={profileData?.joiningDate || "Not provided"} />
            <Data icon={<KeyRound size={15} />} label="Salary" value={profileData?.salaryPaise != null ? formatInr(profileData.salaryPaise) : "Not provided"} />
          </dl>
          <p className="mt-4 text-xs text-stone-500">Employment details and salary are read-only.</p>
        </Card>

        <Card className="border-[#345CF4]/15 p-4 shadow-sm sm:p-6">
          <div className="flex items-center gap-2 rounded-xl bg-[#345CF4]/[0.06] p-3">
            <span className="grid h-8 w-8 place-items-center rounded-lg bg-[#E0EFFF] text-[#345CF4]"><Building2 size={16} /></span>
            <h2 className="font-semibold text-stone-900">Bank Details</h2>
          </div>
          <dl className="mt-4 grid gap-3 sm:grid-cols-2">
            <Data icon={<KeyRound size={15} />} label="Account Number" value={profileData?.bankAccountNumberMasked || "Not provided"} />
            <Data icon={<Building2 size={15} />} label="Bank Name" value={profileData?.bankName || "Not provided"} />
            <Data icon={<ShieldCheck size={15} />} label="IFSC Code" value={profileData?.bankIfscCodeMasked || "Not provided"} />
            <Data icon={<MapPin size={15} />} label="Branch Name" value={profileData?.bankBranchName || "Not provided"} />
          </dl>
        </Card>

        <Card className="p-6">
          <h2 className="border-b border-stone-100 pb-3 font-semibold text-stone-900">Documents</h2>
          <div className="mt-5 space-y-2">
            {profileDocuments.length === 0 ? <p className="text-sm text-stone-500">No documents uploaded.</p> : profileDocuments.map((document) => (
              <div key={document.id} className="flex items-center justify-between gap-3 rounded-lg border border-stone-200 px-3 py-2 text-sm">
                <span className="min-w-0 truncate text-stone-700">{document.fileName}</span>
                <a className="shrink-0 font-medium text-[#345CF4] hover:underline" href={`/api/auth/profile/documents/${document.id}/download`} target="_blank" rel="noreferrer">View / Download</a>
              </div>
            ))}
          </div>
        </Card>

        {/* Change Password Card */}
        <Card className="p-6">
          <h2 className="border-b border-stone-100 pb-3 font-semibold text-stone-900">
            Change Password
          </h2>
          <form className="mt-5 space-y-4" onSubmit={submitPassword}>
            <Field
              label="Current password"
              name="currentPassword"
              type="password"
              error={fieldErrors.currentPassword}
            />
            <Field
              label="New password"
              name="newPassword"
              type="password"
              minLength={1}
              error={fieldErrors.newPassword}
            />
            <Button type="submit">Update password</Button>
          </form>
        </Card>
      </div>
    </ListShell>
  );
}

function ListShell({
  eyebrow: _eyebrow,
  title,
  action,
  children,
  embedded = false,
  headerClassName,
}: {
  eyebrow?: string;
  title: ReactNode;
  description?: string;
  action?: ReactNode;
  children: ReactNode;
  embedded?: boolean;
  headerClassName?: string;
}) {
  return (
    <div className={embedded ? masterListClass : "space-y-6"}>
      <div className={cn(embedded ? masterToolbarClass : "flex flex-col sm:flex-row sm:items-end justify-between gap-4", headerClassName)}>
        <div>
          <h2 className={cn("font-bold tracking-tight text-[#17243B]", embedded ? "text-xl sm:text-2xl" : "text-2xl sm:text-3xl")}>
            {title}
          </h2>
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}
function Field({
  label,
  name,
  type = "text",
  optional = false,
  error,
  minLength,
  placeholder,
  helperText,
  autoComplete,
  multiline = false,
  defaultValue,
  showRequiredMarker = false,
  validationError,
}: {
  label: string;
  name: string;
  type?: string;
  optional?: boolean;
  error?: string;
  minLength?: number;
  placeholder?: string;
  helperText?: ReactNode;
  autoComplete?: string;
  multiline?: boolean;
  defaultValue?: string;
  showRequiredMarker?: boolean;
  validationError?: string;
}) {
  const id = useId();
  return (
    <label>
      <span id={id} className="label">{label}{showRequiredMarker && !optional && <span className="ml-1 text-red-600" aria-hidden="true">*</span>}</span>
      {multiline ? (
        <textarea name={name} defaultValue={defaultValue} placeholder={placeholder} required={!optional} minLength={minLength} autoComplete={autoComplete} className="field min-h-20 resize-y" />
      ) : (
        <Input
          name={name}
          type={type}
          defaultValue={defaultValue}
          placeholder={placeholder}
          required={!optional}
          minLength={minLength}
          min={type === "number" ? "0.01" : undefined}
          step={type === "number" ? "0.01" : undefined}
          autoComplete={autoComplete}
          aria-labelledby={showRequiredMarker ? id : undefined}
          aria-invalid={validationError ? true : undefined}
          aria-describedby={validationError ? `${id}-error` : undefined}
          className={validationError ? "!border-red-500" : undefined}
        />
      )}
      {helperText && <span className="mt-1 block text-xs text-stone-500">{helperText}</span>}
      {error && <span className="mt-1 block text-xs text-red-600">{error}</span>}
      {validationError && <span id={`${id}-error`} className="mt-1 block text-xs text-red-600">{validationError}</span>}
    </label>
  );
}
function Data({ label, value, icon }: { label: string; value: string; icon?: ReactNode }) {
  return (
    <div className="min-w-0 border-b border-stone-100 pb-3 last:border-0">
      <div className="flex min-w-0 items-start gap-2">
        {icon && <span className="mt-0.5 shrink-0 text-[#345CF4]" aria-hidden="true">{icon}</span>}
        <div className="min-w-0">
          <dt className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">{label}</dt>
          <dd className="mt-1 break-words text-sm font-medium text-stone-800">{value}</dd>
        </div>
      </div>
    </div>
  );
}
