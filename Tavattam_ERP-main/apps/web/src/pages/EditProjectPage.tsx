import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate, useParams } from "react-router-dom";
import { clientPortalPermissionControls, clientPortalPermissionRegistry, clientPortalPermissionKeys, projectStatuses, rupeesToPaise, type ClientPortalPermissionKey } from "@tavattam/shared";
import { Button, Card, ErrorNotice } from "../components/ui";
import {
  EmployeeAssignmentPicker,
  ProjectStageAssignmentEditor,
  type AssignableEmployee,
  type EmployeeAssignment,
  type ProjectStageAssignment,
} from "../components/EmployeeAssignmentPicker";
import { DepartmentMultiSelect } from "../components/DepartmentMultiSelect";
import { DetectedLocationNotice, useCurrentLocationDetector } from "../components/CurrentLocationDetector";
import { MapLocationPicker } from "../components/MapLocationPicker";
import { Field, ModernSelect, stripIndianNumberSeparators, TextField } from "./NewProjectPage";
import { api } from "../lib/api";
import { useAuth } from "../auth";

export function EditProjectPage() {
  const { projectId: routeProjectId, id: routeId } = useParams();
  const projectId = routeId || routeProjectId || "";
  const navigate = useNavigate();
  const { user } = useAuth();

  const [loading, setLoading] = useState(true);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [employees, setEmployees] = useState<AssignableEmployee[]>([]);
  const [assignments, setAssignments] = useState<EmployeeAssignment[]>([]);
  const [projectTypes, setProjectTypes] = useState<Array<{ id: string; name: string }>>([]);
  const [vendors, setVendors] = useState<Array<{ id: string; name: string; isActive?: boolean }>>([]);
  const [departments, setDepartments] = useState<Array<{ id: string; name: string; code?: string }>>([]);
  const [projectStages, setProjectStages] = useState<any[]>([]);
  const [availableStages, setAvailableStages] = useState<any[]>([]);
  const [selectedStageTemplateIds, setSelectedStageTemplateIds] = useState<string[]>([]);
  const [stageAssignments, setStageAssignments] = useState<ProjectStageAssignment[]>([]);
  const [stageAssignmentMode, setStageAssignmentMode] = useState<"LEGACY" | "EXPLICIT">("LEGACY");
  const [stageAssignmentsDirty, setStageAssignmentsDirty] = useState(false);
  const [permissionClients, setPermissionClients] = useState<any[]>([]);
  const [selectedPermissionClientId, setSelectedPermissionClientId] = useState("");
  const [permissionModes, setPermissionModes] = useState<Record<ClientPortalPermissionKey, "inherit" | "enable" | "disable">>(() => Object.fromEntries(clientPortalPermissionKeys.map((key) => [key, "inherit"])) as Record<ClientPortalPermissionKey, "inherit" | "enable" | "disable">);
  const [permissionSaving, setPermissionSaving] = useState(false);
  const {
    locating,
    detected,
    clearDetected,
    resolvingAddress,
    addressNotice,
    pendingDetectedAddress,
    markAddressManuallyEdited,
    resolveAndApplyAddress,
    acceptPendingAddress,
    dismissPendingAddress,
  } = useCurrentLocationDetector();

  const [form, setForm] = useState({
    name: "",
    projectCode: "",
    projectType: "",
    projectTypeId: "",
    vendorId: "",
    address: "",
    siteLatitude: "",
    siteLongitude: "",
    description: "",
    siteInformation: "",
    clientRequirements: "",
    clientBudget: "",
    estimatedCost: "",
    agreedValue: "",
    status: "AWAITING_CLIENT_APPROVAL",
    expectedStartDate: "",
    expectedCompletionDate: "",
    clientName: "",
    clientEmail: "",
    clientContact: "",
    departmentIds: [] as string[],
  });

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [result, employeeResult, typesResult, deptsResult, vendorsResult, stagesResult] = await Promise.all([
          api<{
            project: Record<string, any>;
            assignments: Array<{ employeeId: string; role: EmployeeAssignment["role"] }>;
            stages?: any[];
            stageAssignments?: Array<{ stageTemplateId: string; subStageTemplateId?: string | null; employeeId: string; assignmentType: "PRIMARY" | "MEMBER" }>;
          }>(`/projects/${projectId}`),
          api<{ items: AssignableEmployee[] }>(
            `/projects/${projectId}/assignable-employees`,
          ),
          api<{ items: Array<{ id: string; name: string }> }>("/projects/types"),
          api<{ items: Array<{ id: string; name: string; code?: string; isActive?: boolean }> }>("/admin/departments"),
          api<{ items: Array<{ id: string; name: string; isActive?: boolean }> }>("/vendors"),
          api<{ items: any[] }>("/admin/stage-templates"),
        ]);
        if (!active) return;
        const p = result.project;
        setEmployees(employeeResult.items);
        setAssignments(
          result.assignments.map(({ employeeId, role }) => ({ employeeId, role })),
        );
        setProjectTypes(typesResult.items ?? []);
        setVendors(vendorsResult.items ?? []);
        setDepartments((deptsResult.items ?? []).filter((d) => d.isActive !== false));
        setProjectStages(result.stages ?? []);
        setStageAssignmentMode(p.stage_assignment_mode ?? p.stageAssignmentMode ?? "LEGACY");
        const grouped = new Map<string, ProjectStageAssignment>();
        for (const row of result.stageAssignments ?? []) {
          const key = `${row.stageTemplateId}:${row.subStageTemplateId ?? ""}`;
          const current = grouped.get(key) ?? { stageTemplateId: row.stageTemplateId, subStageTemplateId: row.subStageTemplateId ?? null, employeeIds: [] };
          if (!current.employeeIds.includes(row.employeeId)) current.employeeIds.push(row.employeeId);
          grouped.set(key, current);
        }
        setStageAssignments([...grouped.values()].filter((item) => !item.subStageTemplateId));
        setAvailableStages((stagesResult.items ?? []).filter((stage) => stage.isActive !== false));
        setSelectedStageTemplateIds((result.stages ?? []).map((stage) => stage.stageTemplateId).filter(Boolean));
        setForm({
          name: p.name ?? "",
          projectCode: p.project_code ?? "",
          projectType: p.project_type ?? "",
          projectTypeId: p.project_type_id ?? "",
          vendorId: p.vendor_id ?? "",
          address: p.address ?? "",
          siteLatitude: p.site_latitude !== null && p.site_latitude !== undefined ? String(p.site_latitude) : "",
          siteLongitude: p.site_longitude !== null && p.site_longitude !== undefined ? String(p.site_longitude) : "",
          description: p.description ?? "",
          siteInformation: p.site_information ?? "",
          clientRequirements: p.client_requirements ?? "",
          clientBudget: p.client_budget_paise
            ? String(p.client_budget_paise / 100)
            : "",
          estimatedCost: p.estimated_cost_paise
            ? String(p.estimated_cost_paise / 100)
            : "",
          agreedValue: p.agreed_value_paise
            ? String(p.agreed_value_paise / 100)
            : "",
          status: p.status ?? "AWAITING_CLIENT_APPROVAL",
          expectedStartDate: p.expected_start_date ?? "",
          expectedCompletionDate: p.expected_completion_date ?? "",
          clientName: p.client_name ?? "",
          clientEmail: p.client_email ?? "",
          clientContact: p.client_contact ?? "",
          departmentIds: (p.departmentIds ?? []) as string[],
        });
      } catch (reason) {
        if (!active) return;
        setError(
          reason instanceof Error
            ? reason.message
            : "Failed to load project details",
        );
      } finally {
        if (active) setLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [projectId]);

  useEffect(() => {
    if (!user?.permissions.includes("users.read")) return;
    void api<{ clients: any[] }>(`/admin/projects/${projectId}/client-permissions`).then((result) => {
      setPermissionClients(result.clients);
      const first = result.clients[0];
      if (first) selectPermissionClient(first);
    }).catch(() => undefined);
  }, [projectId, user?.permissions]);

  const selectPermissionClient = (client: any) => {
    setSelectedPermissionClientId(client.clientId);
    setPermissionModes(Object.fromEntries(clientPortalPermissionKeys.map((key) => [
      key,
      client.effective[key].source === "PROJECT_OVERRIDE" ? (client.effective[key].enabled ? "enable" : "disable") : "inherit",
    ])) as Record<ClientPortalPermissionKey, "inherit" | "enable" | "disable">);
  };

  const updatePermissionMode = (keys: readonly ClientPortalPermissionKey[], mode: "inherit" | "enable" | "disable") => {
    const client = permissionClients.find((item) => item.clientId === selectedPermissionClientId);
    setPermissionModes((current) => {
      const next = { ...current };
      for (const key of keys) next[key] = mode;
      const effective = (permissionKey: ClientPortalPermissionKey) => next[permissionKey] === "inherit" ? Boolean(client?.defaults?.[permissionKey]?.enabled) : next[permissionKey] === "enable";
      const enableDependencies = (key: ClientPortalPermissionKey) => {
        for (const required of clientPortalPermissionRegistry.find((item) => item.key === key)!.requires) {
          if (effective(required)) continue;
          const control = clientPortalPermissionControls.find(({ keys }) => keys.some((key) => key === required));
          for (const key of control?.keys ?? [required]) {
            next[key] = "enable";
            enableDependencies(key);
          }
        }
      };
      if (mode === "enable") keys.forEach(enableDependencies);
      let changed = true;
      while (changed) {
        changed = false;
        for (const definition of clientPortalPermissionRegistry) {
          if (effective(definition.key) && definition.requires.some((required) => !effective(required))) {
            next[definition.key] = "disable";
            changed = true;
          }
        }
      }
      return next;
    });
  };

  const savePermissionOverrides = async () => {
    const client = permissionClients.find((item) => item.clientId === selectedPermissionClientId);
    if (!client) return;
    const overrides = Object.fromEntries(clientPortalPermissionKeys.filter((key) => permissionModes[key] !== "inherit").map((key) => [key, permissionModes[key] === "enable"]));
    const inherit = clientPortalPermissionKeys.filter((key) => permissionModes[key] === "inherit");
    const proposed = Object.fromEntries(clientPortalPermissionKeys.map((key) => [key, permissionModes[key] === "inherit" ? client.defaults[key].enabled : permissionModes[key] === "enable"]));
    setPermissionSaving(true);
    setError("");
    try {
      const impact = await api<{ projectApprovals: number; stageApprovals: number; documentApprovals: number; restrictedAccess: string[] }>(`/admin/projects/${projectId}/clients/${client.clientId}/permissions/impact`, { method: "POST", body: JSON.stringify({ permissions: proposed }) });
      const effects = [impact.projectApprovals && "Pending project approvals will return to internal review", impact.stageApprovals && "Pending stage approvals will return to internal review", impact.documentApprovals && "Pending document approvals will be routed internally", impact.restrictedAccess.length && "Selected client access will be removed immediately"].filter(Boolean);
      if (effects.length && !window.confirm(`Confirm project permission overrides:\n\n${effects.join(".\n")}.`)) return;
      await api(`/admin/projects/${projectId}/clients/${client.clientId}/permissions`, { method: "PATCH", body: JSON.stringify({ overrides, inherit }) });
      const refreshed = await api<{ clients: any[] }>(`/admin/projects/${projectId}/client-permissions`);
      setPermissionClients(refreshed.clients);
      const updated = refreshed.clients.find((item) => item.clientId === client.clientId);
      if (updated) selectPermissionClient(updated);
      window.dispatchEvent(new Event("client-permissions-updated"));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to save client permission overrides");
    } finally {
      setPermissionSaving(false);
    }
  };

  const setField = (key: string, value: string) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");

    if (form.name.trim().length < 3) {
      setError("Project name must be at least 3 characters.");
      return;
    }
    if (form.projectType.trim().length < 2) {
      setError("Project type is required.");
      return;
    }
    if (form.address.trim().length < 5) {
      setError("Site address must be at least 5 characters.");
      return;
    }
    if (!form.agreedValue.trim()) {
      setError("Final agreed value is required.");
      return;
    }
    if (!assignments.length) {
      setError("Assign at least one employee to the project.");
      return;
    }
    if (stageAssignmentMode === "EXPLICIT" || stageAssignmentsDirty) {
      const covered = new Set(stageAssignments.filter((item) => !item.subStageTemplateId && item.employeeIds.length > 0).map((item) => item.stageTemplateId));
      if (selectedStageTemplateIds.some((id) => !covered.has(id))) {
        setError("Assign at least one eligible employee to every selected stage.");
        return;
      }
    }

    // Safety validation: check if removing any department conflicts with active/completed stages
    for (const stage of projectStages) {
      const subStages = stage.subStages ?? [];
      for (const sub of subStages) {
        if (
          sub.departmentId &&
          (sub.status === "ACTIVE" || sub.status === "COMPLETED") &&
          !form.departmentIds.includes(sub.departmentId)
        ) {
          const dept = departments.find((d) => d.id === sub.departmentId);
          const deptName = dept?.name || "assigned department";
          setError(
            `Cannot remove department "${deptName}" because it has active or completed stage work ("${sub.nameSnapshot || sub.name}").`,
          );
          return;
        }
      }
    }

    setBusy(true);
    try {
      const payload = {
        name: form.name.trim(),
        projectType: form.projectType.trim(),
        projectTypeId: form.projectTypeId || undefined,
        vendorId: form.vendorId || null,
        departmentIds: form.departmentIds,
        stageTemplateIds: selectedStageTemplateIds,
        address: form.address.trim(),
        siteLatitude: form.siteLatitude.trim() !== "" ? Number(form.siteLatitude) : null,
        siteLongitude: form.siteLongitude.trim() !== "" ? Number(form.siteLongitude) : null,
        description: form.description.trim(),
        siteInformation: form.siteInformation.trim(),
        clientRequirements: form.clientRequirements.trim(),
        clientBudgetPaise: form.clientBudget.trim()
          ? rupeesToPaise(form.clientBudget)
          : null,
        estimatedCostPaise: form.estimatedCost.trim()
          ? rupeesToPaise(form.estimatedCost)
          : null,
        agreedValuePaise: rupeesToPaise(stripIndianNumberSeparators(form.agreedValue)),
        status: form.status,
        expectedStartDate: form.expectedStartDate || null,
        expectedCompletionDate: form.expectedCompletionDate || null,
        client: {
          fullName: form.clientName.trim(),
          contactNumber: form.clientContact.trim(),
        },
        assignments,
        ...(stageAssignmentsDirty ? { stageAssignments } : {}),
      };

      await api(`/projects/${projectId}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });

      window.dispatchEvent(new CustomEvent("tavattam:project-status-changed", {
        detail: { projectId, status: form.status },
      }));

      navigate(`/projects/${projectId}`, {
        state: { notice: "Project details updated successfully." },
      });
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Unable to save project updates",
      );
    } finally {
      setBusy(false);
    }
  };

  const editSteps = [
    "Project details",
    "Departments & stages",
    "Assign team",
    "Client credentials",
    "Review",
  ];

  const handleNext = () => {
    setError("");
    if (step === 0) {
      if (form.name.trim().length < 3) return setError("Project name must be at least 3 characters.");
      if (form.projectType.trim().length < 2) return setError("Project type is required.");
      if (form.address.trim().length < 5) return setError("Site address must be at least 5 characters.");
      if (!form.agreedValue.trim()) return setError("Final agreed value is required.");
      if (form.expectedStartDate && form.expectedCompletionDate && form.expectedCompletionDate < form.expectedStartDate) {
        return setError("Expected completion date cannot be before expected start date.");
      }
    }
    if (step === 1) {
      if (!form.departmentIds.length) return setError("Select at least one project department.");
      if (!assignments.length) return setError("Assign at least one employee to the project.");
    }
    setStep((current) => Math.min(current + 1, editSteps.length - 1));
  };

  if (loading) {
    return (
      <div className="mx-auto max-w-4xl p-8 text-sm text-stone-500">
        Loading project details…
      </div>
    );
  }

  const editModal = (
    <div className="fixed inset-0 z-[3000] flex items-center justify-center overflow-hidden bg-slate-950/60 p-2 backdrop-blur-xs sm:p-5">
      <div className="erp-modal-surface relative flex max-h-[calc(100dvh-1rem)] w-full max-w-5xl flex-col overflow-hidden border border-slate-100 bg-white shadow-2xl sm:max-h-[calc(100dvh-2.5rem)]">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 bg-white px-4 py-3 sm:px-6 sm:py-4">
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => navigate(`/projects/${projectId}`)} className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-500 transition-colors hover:bg-slate-200 hover:text-slate-900" title="Back to project details">
              <ArrowLeft size={16} />
            </button>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[#345CF4]">{form.name || "Project Record"}</p>
              <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">Edit Project</h1>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {(user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER") &&
              user.permissions.includes("projects.update") &&
              (form.status === "ACTIVE" || form.status === "INACTIVE") && (
                <button
                  type="button"
                  role="switch"
                  aria-checked={form.status === "ACTIVE"}
                  onClick={() => setField("status", form.status === "ACTIVE" ? "INACTIVE" : "ACTIVE")}
                  className="inline-flex h-8 items-center gap-2 text-xs font-normal text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/30 focus-visible:ring-offset-2"
                >
                  <span className={`relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200 ${form.status === "ACTIVE" ? "bg-[#345CF4]" : "bg-slate-200"}`}>
                    <span className={`absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-200 ${form.status === "ACTIVE" ? "translate-x-4" : "translate-x-0"}`} />
                  </span>
                  <span>{form.status === "ACTIVE" ? "Active" : "Inactive"}</span>
                </button>
              )}
            <button type="button" onClick={() => navigate(`/projects/${projectId}`)} className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-400 transition hover:bg-slate-100 hover:text-slate-700" aria-label="Close modal">
              <X size={20} />
            </button>
          </div>
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          <div className="hidden">
            <ol className="grid grid-cols-5 gap-1.5 sm:gap-2">
              {editSteps.map((label, index) => (
                <li key={label} className="min-w-0">
                  <button
                    type="button"
                    disabled={index >= step}
                    onClick={() => { setError(""); setStep(index); }}
                    className={`h-2 w-full rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/40 focus-visible:ring-offset-2 ${index <= step ? "bg-[#345CF4]" : "bg-slate-200"} ${index < step ? "cursor-pointer hover:bg-[#2347D6]" : "cursor-default"}`}
                    aria-label={`Go to step ${index + 1}: ${label}`}
                  />
                  <div className="mt-2 hidden text-center sm:block">
                    <p className={`text-[10px] font-semibold leading-none ${index === step ? "text-[#345CF4]" : index < step ? "text-slate-600" : "text-slate-400"}`}>Step {index + 1}</p>
                    <p className={`mt-1 truncate text-[11px] font-medium ${index === step ? "text-[#345CF4]" : index < step ? "text-slate-600" : "text-slate-400"}`}>{label}</p>
                  </div>
                </li>
              ))}
            </ol>
            <div className="text-[11px] font-medium text-[#345CF4] sm:hidden">{editSteps[step]}</div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-6 sm:pb-5">
            {error && <ErrorNotice message={error} />}
            <form onSubmit={(event) => void handleSubmit(event)}>
              <Card className="bg-white p-6 sm:p-8">
                <h2 className="text-lg font-semibold">Review &amp; Edit</h2>
                <div className="mt-6 space-y-6">
                  {(
                    <div className="grid gap-5 sm:grid-cols-2">
                      <h3 className="text-base font-medium text-slate-900 sm:col-span-2">Project Details</h3>
                      <Field label="Project name *" value={form.name} set={(value) => setField("name", value)} />
                      <div>
                        <label className="label" htmlFor="edit-project-type">Project type *</label>
                        <ModernSelect
                          id="edit-project-type"
                          value={form.projectTypeId || (form.projectType ? "legacy" : "")}
                          placeholder="Select project type..."
                          options={[
                            ...projectTypes.map((type) => ({ value: type.id, label: type.name })),
                            ...(!projectTypes.some((type) => type.id === form.projectTypeId) && form.projectType ? [{ value: "legacy", label: form.projectType }] : []),
                          ]}
                          onChange={(value) => {
                            if (value === "legacy") return;
                            const type = projectTypes.find((item) => item.id === value);
                            setForm((current) => ({ ...current, projectTypeId: type?.id || "", projectType: type?.name || "" }));
                          }}
                        />
                      </div>
                      <div className="hidden">
                        <label className="label" htmlFor="edit-vendor">Vendor</label>
                        <ModernSelect id="edit-vendor" value={form.vendorId} placeholder="Select vendor..." options={vendors.filter((vendor) => vendor.isActive !== false || vendor.id === form.vendorId).map((vendor) => ({ value: vendor.id, label: vendor.name }))} onChange={(value) => setField("vendorId", value)} />
                      </div>
                      <div className="hidden">
                        <label className="label" htmlFor="edit-status">Status</label>
                        <ModernSelect id="edit-status" value={form.status} placeholder="Select status" options={projectStatuses.map((status) => ({ value: status, label: status.toLowerCase().replaceAll("_", " ") }))} onChange={(value) => setField("status", value)} />
                      </div>
                      <Field label="Site address *" value={form.address} wide set={(value) => { markAddressManuallyEdited(); setField("address", value); }} />
                      <div className="sm:col-span-2">
                        <MapLocationPicker
                          latitude={form.siteLatitude}
                          longitude={form.siteLongitude}
                          disabled={locating}
                          onConfirm={(latitude, longitude, address) => {
                            clearDetected();
                            setForm((current) => ({ ...current, siteLatitude: latitude, siteLongitude: longitude }));
                            if (address) setField("address", address);
                            else void resolveAndApplyAddress({ latitude, longitude, currentAddress: form.address, setAddress: (nextAddress) => setField("address", nextAddress) });
                          }}
                        />
                        <DetectedLocationNotice location={detected} resolvingAddress={resolvingAddress} addressNotice={addressNotice} pendingDetectedAddress={pendingDetectedAddress} onAcceptPendingAddress={() => acceptPendingAddress((nextAddress) => setField("address", nextAddress))} onDismissPendingAddress={dismissPendingAddress} />
                      </div>
                      <Field label="Agreed value (INR) *" type="text" inputMode="decimal" formatIndianNumber value={form.agreedValue} set={(value) => setField("agreedValue", value)} />
                      {false && <Field label="Client budget (INR)" type="number" value={form.clientBudget} set={(value) => setField("clientBudget", value)} />}
                      {false && <Field label="Estimated cost (INR)" type="number" value={form.estimatedCost} set={(value) => setField("estimatedCost", value)} />}
                      <Field label="Expected start date" type="date" value={form.expectedStartDate} set={(value) => setField("expectedStartDate", value)} />
                      <Field label="Expected completion date" type="date" value={form.expectedCompletionDate} set={(value) => setField("expectedCompletionDate", value)} />
                      {false && <TextField label="Description" value={form.description} set={(value) => setField("description", value)} />}
                      {false && <TextField label="Site information & access notes" value={form.siteInformation} set={(value) => setField("siteInformation", value)} />}
                      <TextField label="Client requirements" value={form.clientRequirements} set={(value) => setField("clientRequirements", value)} />
                    </div>
                  )}

                  {(
                    <section className="space-y-6">
                      <h3 className="text-base font-medium text-slate-900">Departments &amp; Team</h3>
                      <div className="space-y-3">
                        <label className="label font-semibold">Departments *</label>
                        <div className="flex flex-wrap gap-x-4 gap-y-3">
                          {departments.map((department) => {
                            const selected = form.departmentIds.includes(department.id);
                            return <button key={department.id} type="button" aria-pressed={selected} onClick={() => setForm((current) => ({ ...current, departmentIds: selected ? current.departmentIds.filter((id) => id !== department.id) : [...current.departmentIds, department.id] }))} className={`min-h-10 rounded-full px-4 py-2 font-sans text-sm font-normal transition-colors ${selected ? "bg-[#345CF4] text-white" : "bg-[#E8EDF5] text-slate-700 hover:bg-blue-100"}`}>{department.name}</button>;
                          })}
                        </div>
                      </div>
                      <div className="space-y-3">
                        <label className="label font-semibold">Team Members *</label>
                        <EmployeeAssignmentPicker employees={employees} assignments={assignments} onChange={setAssignments} />
                      </div>
                    </section>
                  )}

                  {(
                    <section className="space-y-6">
                      <h3 className="text-base font-medium text-slate-900">Construction Stages</h3>
                      {departments.filter((department) => form.departmentIds.includes(department.id)).map((department) => {
                        const stagesForDepartment = availableStages.filter((stage) => {
                          const departmentIds = stage.departmentIds?.length ? stage.departmentIds : stage.departmentId ? [stage.departmentId] : stage.departments?.map((item: any) => item.id) || [];
                          return departmentIds.includes(department.id);
                        });
                        if (!stagesForDepartment.length) return null;
                        return <section key={department.id} className="space-y-3"><h3 className="text-sm font-medium text-slate-900">{department.name}</h3><div className="flex flex-wrap gap-x-4 gap-y-3">{stagesForDepartment.map((stage) => { const selected = selectedStageTemplateIds.includes(stage.id); return <button key={stage.id} type="button" aria-pressed={selected} onClick={() => { setStageAssignmentsDirty(true); setSelectedStageTemplateIds((current) => selected ? current.filter((id) => id !== stage.id) : [...current, stage.id]); setStageAssignments((current) => selected ? current.filter((item) => item.stageTemplateId !== stage.id) : current); }} className={`min-h-10 rounded-full px-4 py-2 font-sans text-sm font-normal transition-colors ${selected ? "bg-[#345CF4] text-white" : "bg-[#E8EDF5] text-slate-700 hover:bg-blue-100"}`}>{stage.name}</button>; })}</div></section>;
                      })}
                      {!availableStages.length && <p className="text-sm text-slate-500">No construction stages are available for the selected departments.</p>}
                      {stageAssignmentMode === "LEGACY" && !stageAssignmentsDirty && <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">This project uses legacy stage access. Assign stage responsibilities below to move it to explicit project-specific access.</p>}
                      {!!selectedStageTemplateIds.length && <ProjectStageAssignmentEditor
                        stages={availableStages.filter((stage) => selectedStageTemplateIds.includes(stage.id))}
                        employees={employees}
                        assignments={stageAssignments}
                        onChange={(next) => {
                          setStageAssignments(next);
                          setStageAssignmentsDirty(true);
                          const ids = new Set(next.flatMap((item) => item.employeeIds));
                          setAssignments((current) => [...current, ...[...ids].filter((id) => !current.some((item) => item.employeeId === id)).map((employeeId) => ({ employeeId, role: "EMPLOYEE" as EmployeeAssignment["role"] }))]);
                        }}
                      />}
                    </section>
                  )}

                  {(
                    <section className="grid gap-5 sm:grid-cols-2">
                      <h3 className="text-base font-medium text-slate-900 sm:col-span-2">Client Details</h3>
                      <div className="sm:col-span-2">
                        <label className="label" htmlFor="edit-existing-client">Existing client</label>
                        <ModernSelect
                          id="edit-existing-client"
                          value={form.clientEmail}
                          placeholder="Existing client"
                          options={form.clientEmail ? [{ value: form.clientEmail, label: `${form.clientName} (${form.clientEmail})` }] : []}
                          onChange={() => undefined}
                        />
                      </div>
                      <Field label="Client full name" value={form.clientName} set={(value) => setField("clientName", value)} />
                      <Field label="Client email (Account login)" type="email" value={form.clientEmail} disabled />
                      <Field label="Contact phone number" value={form.clientContact} set={(value) => setField("clientContact", value)} />
                      <p className="text-xs font-normal text-[#345CF4] sm:col-span-2">Note: The existing client account and credentials will not be recreated.</p>
                    </section>
                  )}

                  {permissionClients.length > 0 && user?.permissions.includes("users.update") && (
                    <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 sm:p-5">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <h3 className="text-base font-medium text-slate-900">Client Permission Overrides</h3>
                          <p className="mt-1 text-xs text-slate-500">Choose whether this project inherits each client default or overrides it.</p>
                        </div>
                        {permissionClients.length > 1 && (
                          <select className="field min-w-56" value={selectedPermissionClientId} onChange={(event) => { const client = permissionClients.find((item) => item.clientId === event.target.value); if (client) selectPermissionClient(client); }}>
                            {permissionClients.map((client) => <option key={client.clientId} value={client.clientId}>{client.fullName}{client.isPrimary ? " (Primary)" : ""}</option>)}
                          </select>
                        )}
                      </div>
                      <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
                        {clientPortalPermissionControls.map((definition) => {
                          const client = permissionClients.find((item) => item.clientId === selectedPermissionClientId);
                          const defaultValues = definition.keys.map((key) => Boolean(client?.defaults?.[key]?.enabled));
                          const effectiveValues = definition.keys.map((key, index) => permissionModes[key] === "inherit" ? defaultValues[index] : permissionModes[key] === "enable");
                          const status = (values: (boolean | undefined)[]) => values.every(Boolean) ? "Enabled" : values.some(Boolean) ? "Partially enabled" : "Disabled";
                          const mode = definition.keys.every((key) => permissionModes[key] === permissionModes[definition.key])
                            ? permissionModes[definition.key] : "mixed";
                          return (
                            <label key={definition.key} className="rounded-lg border border-slate-200 bg-white p-3">
                              <span className="block text-sm font-medium text-slate-800">{definition.label}</span>
                              <span className="mt-0.5 block text-xs text-slate-500">Default: {status(defaultValues)} · Effective: {status(effectiveValues)}</span>
                              <select className="field mt-2 w-full" value={mode} onChange={(event) => updatePermissionMode(definition.keys, event.target.value as "inherit" | "enable" | "disable")}>
                                {mode === "mixed" && <option value="mixed" disabled>Mixed existing permissions</option>}
                                <option value="inherit">Inherit Client Default</option>
                                <option value="enable">Enable</option>
                                <option value="disable">Disable</option>
                              </select>
                            </label>
                          );
                        })}
                      </div>
                      <div className="mt-4 flex flex-wrap justify-end gap-3">
                        <Button type="button" variant="secondary" disabled={permissionSaving} onClick={() => setPermissionModes(Object.fromEntries(clientPortalPermissionKeys.map((key) => [key, "inherit"])) as Record<ClientPortalPermissionKey, "inherit" | "enable" | "disable">)}>Reset to Client Defaults</Button>
                        <Button type="button" disabled={permissionSaving} onClick={() => void savePermissionOverrides()}>{permissionSaving ? "Saving…" : "Save Permission Overrides"}</Button>
                      </div>
                    </section>
                  )}

                  {false && step === 4 && (
                    <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
                      {[
                        ["Project Name", form.name], ["Project Type", form.projectType], ["Site Address", form.address], ["Agreed Value", form.agreedValue ? `₹${Number(stripIndianNumberSeparators(form.agreedValue)).toLocaleString("en-IN")}` : "Not provided"], ["Expected Start", form.expectedStartDate || "Not provided"], ["Expected Completion", form.expectedCompletionDate || "Not provided"], ["Departments", form.departmentIds.map((id) => departments.find((department) => department.id === id)?.name).filter(Boolean).join(", ")], ["Team Members", assignments.map((assignment) => employees.find((employee) => employee.id === assignment.employeeId)?.fullName).filter(Boolean).join(", ")], ["Client", form.clientName], ["Client Email", form.clientEmail],
                      ].map(([label, value]) => <div key={label}><p className="text-xs font-normal text-slate-500">{label}</p><p className="mt-1 text-sm font-normal text-slate-900">{value || "Not provided"}</p></div>)}
                    </div>
                  )}

                  <div className="mt-8 flex items-center justify-end gap-3">
                    <Button type="button" variant="secondary" disabled={busy} onClick={() => navigate(`/projects/${projectId}`)}>Cancel</Button>
                    <Button type="submit" disabled={busy}>{busy ? "Saving changes..." : "Save Changes"}</Button>
                  </div>
                </div>
              </Card>
            </form>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(editModal, document.body);

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-950/60 backdrop-blur-xs p-3 sm:p-6 md:p-8 animate-in fade-in duration-200">
      <div className="relative w-full max-w-4xl rounded-[24px] bg-white shadow-2xl border border-slate-100 p-6 sm:p-8 my-auto space-y-6">
        <div className="flex items-center justify-between pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <Link
              to={`/projects/${projectId}`}
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-slate-900 transition-colors"
              title="Back to project details"
            >
              <ArrowLeft size={16} />
            </Link>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[#0052FF]">
                {form.name || "Project Record"}
              </p>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">
                Edit Project
              </h1>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate(`/projects/${projectId}`)}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
            aria-label="Close modal"
          >
            <X size={20} />
          </button>
        </div>

      {error && <ErrorNotice message={error} />}

      <form onSubmit={(e) => void handleSubmit(e)}>
        <Card className="p-6 sm:p-8 space-y-8">
          {/* Section 1: General Project Information */}
          <div>
            <h2 className="text-base font-semibold text-stone-900 border-b border-stone-100 pb-3">
              General Information
            </h2>
            <div className="mt-5 grid gap-5 sm:grid-cols-2">
              <Field
                label="Project name"
                value={form.name}
                set={(v: string) => setField("name", v)}
              />
              <label>
                <span className="label">Project type</span>
                <select
                  className="field"
                  value={form.projectTypeId || (form.projectType ? "legacy" : "")}
                  onChange={(e) => {
                    const selectedVal = e.target.value;
                    if (selectedVal === "legacy") return;
                    const pt = projectTypes.find((p) => p.id === selectedVal);
                    if (pt) {
                      setForm((prev) => ({
                        ...prev,
                        projectTypeId: pt.id,
                        projectType: pt.name,
                      }));
                    } else {
                      setForm((prev) => ({
                        ...prev,
                        projectTypeId: "",
                        projectType: "",
                      }));
                    }
                  }}
                >
                  <option value="">Select project type</option>
                  {projectTypes.map((pt) => (
                    <option key={pt.id} value={pt.id}>
                      {pt.name}
                    </option>
                  ))}
                  {form.projectType &&
                    !projectTypes.some(
                      (pt) =>
                        pt.id === form.projectTypeId ||
                        pt.name.toLowerCase() === form.projectType.toLowerCase(),
                    ) && (
                      <option value="legacy">
                        {form.projectType} (Current / Legacy)
                      </option>
                    )}
                </select>
              </label>
              <label>
                <span className="label">Vendor</span>
                <select
                  className="field bg-white"
                  value={form.vendorId || ""}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, vendorId: e.target.value }))
                  }
                >
                  <option value="">Select vendor...</option>
                  {vendors
                    .filter((v) => v.isActive !== false || v.id === form.vendorId)
                    .map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                </select>
                <span className="mt-1 text-xs text-stone-500 block">
                  Optional: Primary vendor assigned to this project
                </span>
              </label>
              <Field
                label="Site address"
                value={form.address}
                set={(v: string) => {
                  markAddressManuallyEdited();
                  setField("address", v);
                }}
                wide
              />
              <div className="sm:col-span-2 rounded-lg border border-stone-200 bg-stone-50/70 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-bold uppercase tracking-wider text-stone-700">
                      Project Site GPS Location (For Employee Self-Attendance)
                    </p>
                    {/* <p className="text-xs text-stone-500">
                      Assigned employees must be within 500 meters of these site coordinates to mark GPS attendance.
                    </p> */}
                  </div>
                </div>
                <MapLocationPicker
                  latitude={form.siteLatitude}
                  longitude={form.siteLongitude}
                  disabled={locating}
                  onConfirm={(lat, lng, address) => {
                    clearDetected();
                    setForm((prev) => ({ ...prev, siteLatitude: lat, siteLongitude: lng }));
                    if (address) {
                      setField("address", address);
                    } else {
                      void resolveAndApplyAddress({
                        latitude: lat,
                        longitude: lng,
                        currentAddress: form.address,
                        setAddress: (nextAddr) => setField("address", nextAddr),
                      });
                    }
                  }}
                />
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field
                    label="Site Latitude"
                    type="number"
                    value={form.siteLatitude}
                    set={(v: string) => {
                      clearDetected();
                      setField("siteLatitude", v);
                    }}
                  />
                  <Field
                    label="Site Longitude"
                    type="number"
                    value={form.siteLongitude}
                    set={(v: string) => {
                      clearDetected();
                      setField("siteLongitude", v);
                    }}
                  />
                </div>
                <DetectedLocationNotice
                  location={detected}
                  resolvingAddress={resolvingAddress}
                  addressNotice={addressNotice}
                  pendingDetectedAddress={pendingDetectedAddress}
                  onAcceptPendingAddress={() =>
                    acceptPendingAddress((nextAddr) => setField("address", nextAddr))
                  }
                  onDismissPendingAddress={dismissPendingAddress}
                />
              </div>
              <label>
                <span className="label">Status</span>
                <select
                  className="field"
                  value={form.status}
                  onChange={(e) => setField("status", e.target.value)}
                >
                  {projectStatuses.map((st) => (
                    <option key={st} value={st}>
                      {st.toLowerCase().replaceAll("_", " ")}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>

          {/* Section 2: Assigned Departments */}
          <div>
            <h2 className="text-base font-semibold text-stone-900 border-b border-stone-100 pb-3">
              Assigned Departments
            </h2>
            <div className="mt-4 max-w-xl">
              <DepartmentMultiSelect
                departments={departments}
                selectedIds={form.departmentIds}
                onChange={(nextDeptIds) => {
                  setForm((prev) => ({ ...prev, departmentIds: nextDeptIds }));
                }}
                placeholder="Select project departments"
              />
            </div>
          </div>

          {/* Section 3: Assigned Employees */}
          <div>
            <h2 className="text-base font-semibold text-stone-900 border-b border-stone-100 pb-3">
              Assigned Employees
            </h2>
            <div className="mt-5">
              <EmployeeAssignmentPicker
                employees={employees}
                assignments={assignments}
                onChange={setAssignments}
              />
            </div>
          </div>

          {/* Section 3: Financial Details */}
          <div>
            <h2 className="text-base font-semibold text-stone-900 border-b border-stone-100 pb-3">
              Financial Information
            </h2>
            <div className="mt-5 grid gap-5 sm:grid-cols-3">
              <Field
                label="Agreed value (INR)"
                type="text"
                inputMode="decimal"
                formatIndianNumber
                value={form.agreedValue}
                set={(v: string) => setField("agreedValue", v)}
              />
              <Field
                label="Client budget (INR)"
                type="number"
                value={form.clientBudget}
                set={(v: string) => setField("clientBudget", v)}
              />
              <Field
                label="Estimated cost (INR)"
                type="number"
                value={form.estimatedCost}
                set={(v: string) => setField("estimatedCost", v)}
              />
            </div>
          </div>

          {/* Section 4: Timeline */}
          <div>
            <h2 className="text-base font-semibold text-stone-900 border-b border-stone-100 pb-3">
              Project Timeline
            </h2>
            <div className="mt-5 grid gap-5 sm:grid-cols-2">
              <Field
                label="Expected start date"
                type="date"
                value={form.expectedStartDate}
                set={(v: string) => setField("expectedStartDate", v)}
              />
              <Field
                label="Expected completion date"
                type="date"
                value={form.expectedCompletionDate}
                set={(v: string) => setField("expectedCompletionDate", v)}
              />
            </div>
          </div>

          {/* Section 5: Client Contact */}
          <div>
            <h2 className="text-base font-semibold text-stone-900 border-b border-stone-100 pb-3">
              Client Contact Information
            </h2>
            <div className="mt-5 grid gap-5 sm:grid-cols-3">
              <Field
                label="Client full name"
                value={form.clientName}
                set={(v: string) => setField("clientName", v)}
              />
              <Field
                label="Client email (Account login)"
                type="email"
                value={form.clientEmail}
                disabled
              />
              <Field
                label="Contact phone number"
                value={form.clientContact}
                set={(v: string) => setField("clientContact", v)}
              />
            </div>
          </div>

          {/* Section 6: Description & Notes */}
          <div>
            <h2 className="text-base font-semibold text-stone-900 border-b border-stone-100 pb-3">
              Scope & Site Details
            </h2>
            <div className="mt-5 grid gap-5 sm:grid-cols-2">
              <TextField
                label="Description"
                value={form.description}
                set={(v: string) => setField("description", v)}
              />
              <TextField
                label="Site information & access notes"
                value={form.siteInformation}
                set={(v: string) => setField("siteInformation", v)}
              />
              <TextField
                label="Client requirements"
                value={form.clientRequirements}
                set={(v: string) => setField("clientRequirements", v)}
              />
            </div>
          </div>



          {/* Form Actions */}
          <div className="flex items-center justify-end gap-3 border-t border-stone-100 pt-5">
            <Link to={`/projects/${projectId}`}>
              <Button variant="secondary" type="button" disabled={busy}>
                Cancel
              </Button>
            </Link>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving changes…" : "Save changes"}
            </Button>
          </div>
        </Card>
      </form>
      </div>
    </div>
  );
}
