import {
  mapEmployeeRoleToAssignmentRole,
  type ProjectAssignmentRole,
} from "@tavattam/shared";
import { useEffect, useRef, useState } from "react";
import { EmployeeSelectionLinks } from "./EmployeeSelectionLinks";
import type { ProjectStageAssignment } from "../lib/projectStageAssignments";

export type AssignableEmployee = {
  id: string;
  fullName: string;
  designation?: string | null;
  employmentStatus?: string;
  role?: string | null;
  department?: string | null;
  departmentId?: string | null;
  isCrossDepartment?: boolean;
  stageTemplateIds?: string[];
  subStageTemplateIds?: string[];
};

export type EmployeeAssignment = {
  employeeId: string;
  role: ProjectAssignmentRole;
};

export type { ProjectStageAssignment } from "../lib/projectStageAssignments";

export function ProjectStageAssignmentEditor({
  stages,
  employees,
  assignments,
  onChange,
}: {
  stages: any[];
  employees: AssignableEmployee[];
  assignments: ProjectStageAssignment[];
  onChange: (assignments: ProjectStageAssignment[]) => void;
}) {
  const [openStageId, setOpenStageId] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const dropdownRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!openStageId) return;
    const closeOnOutsideClick = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) setOpenStageId(null);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenStageId(null);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [openStageId]);

  const eligible = (stage: any) => employees.filter((employee) => {
    if (employee.employmentStatus === "INACTIVE") return false;
    return employee.stageTemplateIds?.includes(stage.id) ||
      Boolean(stage.subStageTemplateId && employee.subStageTemplateIds?.includes(stage.subStageTemplateId));
  });

  const update = (stageTemplateId: string, employeeIds: string[]) => {
    const current = assignments.find((item) => item.stageTemplateId === stageTemplateId && !item.subStageTemplateId);
    const next = current
      ? assignments.map((item) => item === current ? { ...item, employeeIds: [...new Set(employeeIds)] } : item)
      : [...assignments, { stageTemplateId, employeeIds: [...new Set(employeeIds)] }];
    onChange(next);
  };

  if (!stages.length) return null;
  return (
    <div className="space-y-2">
      {stages.map((stage) => {
        const options = eligible(stage);
        const assignment = assignments.find((item) => item.stageTemplateId === stage.id && !item.subStageTemplateId);
        const selectedIds = [...new Set(assignment?.employeeIds ?? [])];
        const selectedEmployees = selectedIds
          .map((id) => options.find((employee) => employee.id === id))
          .filter(Boolean) as AssignableEmployee[];
        const query = searchTerm.trim().toLowerCase();
        const visibleOptions = options.filter((employee) =>
          !query || `${employee.fullName} ${employee.designation ?? ""}`.toLowerCase().includes(query),
        );

        const toggleEmployee = (employeeId: string) => {
          update(stage.id, selectedIds.includes(employeeId)
            ? selectedIds.filter((id) => id !== employeeId)
            : [...selectedIds, employeeId]);
        };

        return (
          <div key={stage.id} className="py-2">
            <div className="mb-2 flex items-center justify-between gap-3">
              <p className="text-sm font-semibold text-slate-900">{stage.name}</p>
              {!options.length && <span className="text-xs font-medium text-amber-700">No eligible employees</span>}
            </div>
            {options.length > 0 && (
              <div ref={openStageId === stage.id ? dropdownRef : undefined} className="relative">
                <div
                  className="field flex min-h-11 cursor-pointer flex-wrap items-center gap-1.5 pr-10"
                  role="combobox"
                  aria-expanded={openStageId === stage.id}
                  aria-controls={`stage-employees-${stage.id}`}
                  tabIndex={0}
                  onClick={() => {
                    setOpenStageId(openStageId === stage.id ? null : stage.id);
                    setSearchTerm("");
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      setOpenStageId(openStageId === stage.id ? null : stage.id);
                      setSearchTerm("");
                    }
                  }}
                >
                  {selectedEmployees.length ? selectedEmployees.map((employee, index) => (
                    <span key={employee.id} className="inline-flex max-w-full items-center gap-1">
                      {index > 0 && <span aria-hidden="true" className="text-slate-400">,</span>}
                      <span className="inline-flex max-w-full items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700" title="Assigned employee">
                        <span className="truncate">{employee.fullName}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${employee.fullName}`}
                          className="ml-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/30"
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleEmployee(employee.id);
                          }}
                        >
                          ×
                        </button>
                      </span>
                    </span>
                  )) : (
                    <span className="text-sm text-slate-500">Select employees</span>
                  )}
                  <span aria-hidden="true" className="pointer-events-none absolute right-3 text-slate-400">⌄</span>
                </div>
                {openStageId === stage.id && (
                  <div
                    id={`stage-employees-${stage.id}`}
                    role="listbox"
                    aria-label={`Eligible employees for ${stage.name}`}
                    className="absolute z-20 mt-2 max-h-60 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 shadow-lg"
                  >
                    <div className="p-2">
                      <input
                        autoFocus
                        className="field h-9 w-full text-sm"
                        placeholder="Search employees"
                        value={openStageId === stage.id ? searchTerm : ""}
                        onChange={(event) => setSearchTerm(event.target.value)}
                        onClick={(event) => event.stopPropagation()}
                        aria-label={`Search eligible employees for ${stage.name}`}
                      />
                    </div>
                    {visibleOptions.map((employee) => {
                      const selected = selectedIds.includes(employee.id);
                      return (
                        <button
                          key={employee.id}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onClick={() => toggleEmployee(employee.id)}
                          className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/30"
                        >
                          <span aria-hidden="true" className={`grid h-4 w-4 shrink-0 place-items-center rounded border text-xs ${selected ? "border-[#345CF4] bg-[#345CF4] text-white" : "border-slate-300 text-transparent"}`}>✓</span>
                          <span className="truncate">{employee.fullName}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function EmployeeAssignmentPicker({
  employees,
  assignments,
  onChange,
  bulkEmployees,
}: {
  employees: AssignableEmployee[];
  assignments: EmployeeAssignment[];
  onChange: (assignments: EmployeeAssignment[]) => void;
  bulkEmployees?: AssignableEmployee[];
}) {
  if (!employees.length) {
    return <p className="text-sm text-stone-500">No employees are available for project assignment.</p>;
  }

  return (
    <>
      {bulkEmployees && (
        <div className="mb-2">
          <EmployeeSelectionLinks disabled={!bulkEmployees.length} onChange={(selected) => {
            const assignedIds = new Set(assignments.map(({ employeeId }) => employeeId));
            const bulkIds = new Set(bulkEmployees.map(({ id }) => id));
            onChange(selected
              ? [...assignments, ...bulkEmployees.filter(({ id }) => !assignedIds.has(id))
                .map(({ id, role }) => ({ employeeId: id, role: mapEmployeeRoleToAssignmentRole(role) }))]
              : assignments.filter(({ employeeId }) => !bulkIds.has(employeeId)));
          }} />
        </div>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-3">
        {employees.map((employee) => {
          const existingAssignment = assignments.find(
            (assignment) => assignment.employeeId === employee.id,
          );
          const selected = Boolean(existingAssignment);
          const role = existingAssignment?.role ?? mapEmployeeRoleToAssignmentRole(employee.role);

          return (
            <button
              key={employee.id}
              type="button"
              aria-pressed={selected}
              onClick={() =>
                onChange(
                  selected
                    ? assignments.filter((assignment) => assignment.employeeId !== employee.id)
                    : [...assignments, { employeeId: employee.id, role }],
                )
              }
              className={`min-h-10 rounded-full px-4 py-2 font-sans text-sm font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/30 ${selected
                ? "bg-[#345CF4] text-white"
                : "bg-[#E8EDF5] text-slate-700 hover:bg-blue-100"
              }`}
            >
              {employee.fullName}
            </button>
          );
        })}
      </div>
    </>
  );
}
