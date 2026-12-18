import { ArrowLeft, ArrowRight, Check, ChevronDown, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Button, Card, ErrorNotice, Input } from "../components/ui";
import { ProjectStageAssignmentEditor, type ProjectStageAssignment } from "../components/EmployeeAssignmentPicker";
import { useCurrentLocationDetector } from "../components/CurrentLocationDetector";
import { MapLocationPicker } from "../components/MapLocationPicker";
import { ClientPortalPermissionsEditor } from "../components/ClientPortalPermissionsEditor";
import { api } from "../lib/api";
import { normalizeProjectStageAssignments } from "../lib/projectStageAssignments";
import { clientPortalNewClientDefaults, formatInr, rupeesToPaise, type ClientPortalPermissionValues } from "@tavattam/shared";

const steps = [
  "Project details",
  "Departments & stages",
  "Assign team",
  "Client credentials",
  "Review",
];

type FormattedNumber = { value: string; caret: number };

function formatIndianNumberInput(value: string, caretPosition = value.length): FormattedNumber {
  const beforeCaret = value.slice(0, caretPosition);
  const sanitized = value.replace(/[^\d.]/g, "");
  const firstDecimal = sanitized.indexOf(".");
  const normalized = firstDecimal < 0
    ? sanitized
    : `${sanitized.slice(0, firstDecimal)}.${sanitized.slice(firstDecimal + 1).replace(/\./g, "")}`;
  if (!normalized) return { value: "", caret: 0 };
  const [integerPart, fractionPart] = normalized.split(".");
  const integer = integerPart || "0";
  const groupedInteger = integer.length > 3
    ? `${integer.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${integer.slice(-3)}`
    : integer;
  const formatted = `${groupedInteger}${fractionPart === undefined ? "" : `.${fractionPart}`}`;
  const significantBeforeCaret = beforeCaret.replace(/[^\d.]/g, "").length;
  let caret = 0;
  let significantCount = 0;
  while (caret < formatted.length && significantCount < significantBeforeCaret) {
    if (formatted[caret] !== ",") significantCount += 1;
    caret += 1;
  }
  return { value: formatted, caret };
}

export function stripIndianNumberSeparators(value: string): string {
  return value.replace(/,/g, "");
}


export function NewProjectPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const draftIdParam = searchParams.get("draftId");
  const [draftId, setDraftId] = useState<string | null>(draftIdParam);
  const [savingDraft, setSavingDraft] = useState(false);
  const [draftStatus, setDraftStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [draftError, setDraftError] = useState("");
  const [draftLoaded, setDraftLoaded] = useState(!draftIdParam);

  const [step, setStep] = useState(0);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [departments, setDepartments] = useState<any[]>([]);
  const [employees, setEmployees] = useState<any[]>([]);
  const [stages, setStages] = useState<any[]>([]);
  const [projectTypes, setProjectTypes] = useState<any[]>([]);
  const [existingClients, setExistingClients] = useState<any[]>([]);
  const [stageDepartmentFilter, setStageDepartmentFilter] = useState<string>("ALL");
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
  const [form, setForm] = useState<any>({
    name: "",
    description: "",
    projectType: "",
    projectTypeId: "",
    address: "",
    siteLatitude: "",
    siteLongitude: "",
    siteInformation: "",
    clientRequirements: "",
    agreedValue: "",
    expectedStartDate: "",
    expectedCompletionDate: "",
    departmentIds: [],
    stageTemplateIds: [],
    stageAssignments: [] as ProjectStageAssignment[],
    assignments: [],
    existingClientId: "",
    clientName: "",
    clientEmail: "",
    clientContact: "",
    clientPortalPermissions: { ...clientPortalNewClientDefaults } as ClientPortalPermissionValues,
  });
  const formRef = useRef(form);
  const stepRef = useRef(step);
  const draftIdRef = useRef<string | null>(draftIdParam);
  const saveInFlightRef = useRef<Promise<boolean> | null>(null);
  const busyRef = useRef(false);

  formRef.current = form;
  stepRef.current = step;
  draftIdRef.current = draftId;
  busyRef.current = busy;

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  // Load existing draft if draftId is present
  useEffect(() => {
    if (!draftIdParam) {
      setDraftLoaded(true);
      return;
    }
    setDraftLoaded(false);
    api<{ draft: { id: string; step: number; formData: any } }>(`/projects/drafts/${draftIdParam}`)
      .then((res) => {
        if (res.draft?.formData) {
          setForm((prev: any) => ({
            ...prev,
            ...res.draft.formData,
            stageAssignments: normalizeProjectStageAssignments(res.draft.formData.stageAssignments),
          }));
          if (typeof res.draft.step === "number") {
            setStep(Math.min(res.draft.step, steps.length - 1));
          }
        }
      })
      .catch((err) => {
        console.warn("Failed to load project draft:", err);
        setDraftError("Unable to load the saved project setup.");
        setDraftStatus("error");
      })
      .finally(() => setDraftLoaded(true));
  }, [draftIdParam]);

  const hasDraftContent = useCallback((value: any): boolean => {
    return Object.values(value).some((entry) => {
      if (Array.isArray(entry)) return entry.length > 0;
      if (typeof entry === "string") return entry.trim().length > 0;
      return entry !== null && entry !== undefined && entry !== false;
    });
  }, []);

  const persistDraft = useCallback(async (keepalive = false): Promise<boolean> => {
    if (!draftLoaded || busyRef.current || !hasDraftContent(formRef.current)) return true;
    if (saveInFlightRef.current) await saveInFlightRef.current;

    const snapshot = {
      ...formRef.current,
      stageAssignments: normalizeProjectStageAssignments(formRef.current.stageAssignments),
    };
    const currentDraftId = draftIdRef.current;
    setSavingDraft(true);
    setDraftStatus("saving");
    setDraftError("");

    const request = (async () => {
      try {
        const payload = {
          step: stepRef.current,
          formData: snapshot,
          name: snapshot.name?.trim() || "Untitled Draft",
        };
        const result = await api<{ id: string; message: string }>(
          currentDraftId ? `/projects/drafts/${currentDraftId}` : "/projects/drafts",
          {
            method: currentDraftId ? "PUT" : "POST",
            body: JSON.stringify(payload),
            keepalive,
          },
        );
        if (!currentDraftId) {
          draftIdRef.current = result.id;
          setDraftId(result.id);
          setSearchParams({ draftId: result.id }, { replace: true });
        }
        setDraftStatus("saved");
        return true;
      } catch (reason) {
        setDraftError(reason instanceof Error ? reason.message : "Autosave failed. Please try again.");
        setDraftStatus("error");
        return false;
      } finally {
        setSavingDraft(false);
        saveInFlightRef.current = null;
      }
    })();
    saveInFlightRef.current = request;
    return request;
  }, [draftLoaded, hasDraftContent, setSearchParams]);
  const persistDraftLatestRef = useRef(persistDraft);
  persistDraftLatestRef.current = persistDraft;

  useEffect(() => () => {
    void persistDraftLatestRef.current(true);
  }, []);

  useEffect(() => {
    if (!draftLoaded || busy || !hasDraftContent(form)) return;
    setDraftStatus("idle");
    const timeoutId = window.setTimeout(() => void persistDraft(), 900);
    return () => window.clearTimeout(timeoutId);
  }, [busy, draftLoaded, form, hasDraftContent, persistDraft, step]);

  useEffect(() => {
    const saveBeforePageExit = () => void persistDraft(true);
    const saveWhenHidden = () => {
      if (document.visibilityState === "hidden") saveBeforePageExit();
    };
    window.addEventListener("pagehide", saveBeforePageExit);
    document.addEventListener("visibilitychange", saveWhenHidden);
    return () => {
      window.removeEventListener("pagehide", saveBeforePageExit);
      document.removeEventListener("visibilitychange", saveWhenHidden);
    };
  }, [persistDraft]);

  const closeProjectSetup = useCallback(async () => {
    const saved = await persistDraft();
    if (saved) navigate("/projects");
  }, [navigate, persistDraft]);

  useEffect(() => {
    void Promise.all([
      api<{ items: any[] }>("/admin/departments"),
      api<{ items: any[] }>("/admin/employees"),
      api<{ items: any[] }>("/admin/stage-templates"),
      api<{ items: any[] }>("/projects/types"),
      api<{ items: any[] }>("/projects/clients").catch(() =>
        api<{ items: any[] }>("/admin/users?scope=clients").catch(() => ({ items: [] }))
      ),
    ]).then(([d, e, s, t, u]) => {
      setDepartments(d.items.filter((x) => x.isActive));
      setEmployees(e.items.filter((x) => x.employmentStatus === "ACTIVE"));
      setStages(s.items.filter((x) => x.isActive));
      setProjectTypes(t.items);
      const rawClients = u.items ?? [];
      setExistingClients(rawClients.filter((x: any) => !x.role || x.role === "CLIENT"));
    });
  }, []);

  const onSelectExistingClient = (clientId: string) => {
    if (!clientId) {
      setForm((cur: any) => ({
        ...cur,
        existingClientId: "",
        clientName: "",
        clientEmail: "",
        clientContact: "",
        clientPortalPermissions: { ...clientPortalNewClientDefaults },
      }));
      return;
    }
    const c = existingClients.find((x) => x.id === clientId || x.userId === clientId || x.clientId === clientId);
    if (c) {
      setForm((cur: any) => ({
        ...cur,
        existingClientId: c.clientId || c.id || c.userId,
        clientName: c.fullName || c.name || c.displayName || "",
        clientEmail: c.email || "",
        clientContact: c.contactNumber || c.clientContactNumber || "",
      }));
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next.clientName;
        delete next.clientEmail;
        delete next.clientContact;
        return next;
      });
    }
  };

  const onSelectProjectType = (typeId: string) => {
    if (!typeId) {
      setForm((cur: any) => ({ ...cur, projectTypeId: "", projectType: "" }));
      return;
    }
    const pt = projectTypes.find((x) => x.id === typeId);
    if (pt) {
      setForm((cur: any) => ({
        ...cur,
        projectTypeId: pt.id,
        projectType: pt.name,
      }));
    }
  };

  const set = (key: string, value: unknown) => {
    setForm((current: any) => ({ ...current, [key]: value }));
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    if (error) setError("");
  };

  const toggleDepartment = (deptId: string) => {
    setForm((cur: any) => {
      if (!cur.departmentIds.includes(deptId)) {
        return { ...cur, departmentIds: [...cur.departmentIds, deptId] };
      }

      const nextDeptIds = cur.departmentIds.filter((id: string) => id !== deptId);
      const activeSelectedDeptIds = new Set(
        departments.filter((d) => d.isActive !== false && nextDeptIds.includes(d.id)).map((d) => d.id)
      );

      const nextStageIds = cur.stageTemplateIds.filter((id: string) => {
        const stage = stages.find((item) => item.id === id);
        if (!stage || stage.isActive === false) return false;
        const departmentIds = stage.departmentIds?.length
          ? stage.departmentIds
          : stage.departmentId ? [stage.departmentId] : (stage.departments?.map((d: any) => d.id) || []);
        return departmentIds.some((departmentId: string) => activeSelectedDeptIds.has(departmentId));
      });

      // Keep existing assignments for employees that exist in the system
      const nextAssignments = cur.assignments.filter((a: any) => {
        return employees.some((e) => e.id === a.employeeId);
      });
      const nextStageAssignments = cur.stageAssignments.filter((assignment: ProjectStageAssignment) => nextStageIds.includes(assignment.stageTemplateId));

      return {
        ...cur,
        departmentIds: nextDeptIds,
        stageTemplateIds: nextStageIds,
        assignments: nextAssignments,
        stageAssignments: nextStageAssignments,
      };
    });

    if (fieldErrors.departmentIds) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next.departmentIds;
        return next;
      });
    }
  };

  const toggleStage = (id: string) => {
    const removing = form.stageTemplateIds.includes(id);
    setForm((cur: any) => ({
      ...cur,
      stageTemplateIds: removing ? cur.stageTemplateIds.filter((x: string) => x !== id) : [...cur.stageTemplateIds, id],
      stageAssignments: removing ? cur.stageAssignments.filter((item: ProjectStageAssignment) => item.stageTemplateId !== id) : cur.stageAssignments,
    }));
    if (fieldErrors.stageTemplateIds) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next.stageTemplateIds;
        return next;
      });
    }
  };

  const selectedStages = useMemo(
    () =>
      form.stageTemplateIds
        .map((id: string) => stages.find((s) => s.id === id))
        .filter(Boolean),
    [form.stageTemplateIds, stages],
  );

  const selectedActiveDepartments = useMemo(() => {
    return departments.filter((d) => d.isActive !== false && form.departmentIds.includes(d.id));
  }, [departments, form.departmentIds]);

  const stageAssignmentGroups = useMemo(() => {
    const assignedStageIds = new Set<string>();
    return selectedActiveDepartments.map((department) => {
      const groupStages = selectedStages.filter((stage: any) => {
        const departmentIds = stage.departmentIds?.length
          ? stage.departmentIds
          : stage.departmentId
            ? [stage.departmentId]
            : stage.departments?.map((item: any) => item.id) || [];
        if (!departmentIds.includes(department.id) || assignedStageIds.has(stage.id)) return false;
        assignedStageIds.add(stage.id);
        return true;
      });
      return { department, stages: groupStages };
    }).filter((group) => group.stages.length > 0);
  }, [selectedActiveDepartments, selectedStages]);

  useEffect(() => {
    if (stageDepartmentFilter !== "ALL") {
      const isFilterValid = selectedActiveDepartments.some((d) => d.id === stageDepartmentFilter);
      if (!isFilterValid) {
        setStageDepartmentFilter("ALL");
      }
    }
  }, [selectedActiveDepartments, stageDepartmentFilter]);

  const departmentStages = useMemo(() => {
    const selectedDeptIdSet = new Set(selectedActiveDepartments.map((d) => d.id));
    return stages.filter((st) => {
      if (st.isActive === false) return false;
      const deptIds = (st.departmentIds && st.departmentIds.length > 0)
        ? st.departmentIds
        : (st.departmentId ? [st.departmentId] : (st.departments?.map((d: any) => d.id) || []));
      return deptIds.some((dId: string) => selectedDeptIdSet.has(dId));
    });
  }, [stages, selectedActiveDepartments]);

  const filteredStages = useMemo(() => {
    if (stageDepartmentFilter !== "ALL") {
      return departmentStages.filter((st) => {
        const deptIds = (st.departmentIds && st.departmentIds.length > 0)
          ? st.departmentIds
          : (st.departmentId ? [st.departmentId] : (st.departments?.map((d: any) => d.id) || []));
        return deptIds.includes(stageDepartmentFilter);
      });
    }
    return departmentStages;
  }, [departmentStages, stageDepartmentFilter]);

  const focusField = (fieldKey: string) => {
    setTimeout(() => {
      const el = document.getElementById(`field-${fieldKey}`) as HTMLElement | null;
      if (el) {
        el.focus();
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }, 50);
  };

  const validateStep = (stepIndex: number): Record<string, string> => {
    const errs: Record<string, string> = {};

    if (stepIndex === 0) {
      const name = (form.name || "").trim();
      if (!name) {
        errs.name = "Project name is required.";
      } else if (name.length < 3) {
        errs.name = "Project name must contain at least 3 characters.";
      } else if (name.length > 160) {
        errs.name = "Project name cannot exceed 160 characters.";
      }

      if (!form.projectTypeId || !form.projectType) {
        errs.projectTypeId = "Project type is required.";
      }

      const latitude = Number(form.siteLatitude);
      const longitude = Number(form.siteLongitude);
      if (
        String(form.siteLatitude ?? "").trim() === "" ||
        String(form.siteLongitude ?? "").trim() === "" ||
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 || latitude > 90 ||
        longitude < -180 || longitude > 180
      ) {
        errs.siteLatitude = "Select a valid project location on the map.";
      }

      const address = (form.address || "").trim();
      if (!address) {
        errs.address = "Site address is required.";
      } else if (address.length < 5) {
        errs.address = "Site address must contain at least 5 characters.";
      } else if (address.length > 500) {
        errs.address = "Site address cannot exceed 500 characters.";
      }

      const agreedValue = stripIndianNumberSeparators(String(form.agreedValue ?? ""));
      if (!agreedValue || Number.isNaN(Number(agreedValue)) || Number(agreedValue) <= 0) {
        errs.agreedValue = "Budget is required and must be greater than zero.";
      }

      if (!form.expectedStartDate) {
        errs.expectedStartDate = "Expected start date is required.";
      }
      if (!form.expectedCompletionDate) {
        errs.expectedCompletionDate = "Expected completion date is required.";
      } else if (form.expectedStartDate && form.expectedCompletionDate < form.expectedStartDate) {
        errs.expectedCompletionDate = "Expected completion date cannot be before expected start date.";
      }

      if (form.description && form.description.length > 2000) {
        errs.description = "Description cannot exceed 2,000 characters.";
      }

      if (form.clientRequirements && form.clientRequirements.length > 4000) {
        errs.clientRequirements = "Client requirements cannot exceed 4,000 characters.";
      }
    } else if (stepIndex === 1) {
      if (!form.departmentIds || form.departmentIds.length === 0) {
        errs.departmentIds = "Please select at least one participating department.";
      }
      if (!form.stageTemplateIds || form.stageTemplateIds.length === 0) {
        errs.stageTemplateIds = "Please select at least one construction stage.";
      } else {
        const allowedStageIdSet = new Set(departmentStages.map((s) => s.id));
        if (form.stageTemplateIds.some((id: string) => !allowedStageIdSet.has(id))) {
          errs.stageTemplateIds = "Selected stages must belong to the chosen departments.";
        }
      }
    } else if (stepIndex === 2) {
      const assignedStages = new Set(form.stageAssignments.filter((item: ProjectStageAssignment) => !item.subStageTemplateId && item.employeeIds.length > 0).map((item: ProjectStageAssignment) => item.stageTemplateId));
      if (form.stageTemplateIds.some((id: string) => !assignedStages.has(id))) {
        errs.stageAssignments = "Assign at least one eligible employee to every selected stage.";
      }
    } else if (stepIndex === 3) {
      const clientName = (form.clientName || "").trim();
      if (!clientName) {
        errs.clientName = "Client full name is required.";
      } else if (clientName.length < 2) {
        errs.clientName = "Client full name must contain at least 2 characters.";
      } else if (clientName.length > 120) {
        errs.clientName = "Client full name cannot exceed 120 characters.";
      }

      const clientEmail = (form.clientEmail || "").trim();
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!clientEmail) {
        errs.clientEmail = "Client email is required.";
      } else if (!emailRegex.test(clientEmail) || clientEmail.length > 254) {
        errs.clientEmail = "Enter a valid email address.";
      }

      const clientContact = (form.clientContact || "").trim();
      if (!clientContact) {
        errs.clientContact = "Client contact number is required.";
      } else if (clientContact.length < 7) {
        errs.clientContact = "Contact number must contain at least 7 characters.";
      } else if (clientContact.length > 24) {
        errs.clientContact = "Contact number cannot exceed 24 characters.";
      }
    }

    return errs;
  };

  const validateAllSteps = (): { isValid: boolean; errors: Record<string, string>; firstFailedStep: number | null } => {
    for (let s = 0; s <= 3; s++) {
      const stepErrors = validateStep(s);
      if (Object.keys(stepErrors).length > 0) {
        return { isValid: false, errors: stepErrors, firstFailedStep: s };
      }
    }
    return { isValid: true, errors: {}, firstFailedStep: null };
  };

  const handleNext = () => {
    const stepErrors = validateStep(step);
    if (Object.keys(stepErrors).length > 0) {
      setFieldErrors(stepErrors);
      const firstKey = Object.keys(stepErrors)[0];
      if (firstKey) focusField(firstKey);
      return;
    }
    setFieldErrors({});
    setError("");
    setStep((s) => s + 1);
  };

  const handlePrevious = () => {
    setFieldErrors({});
    setError("");
    setStep((s) => s - 1);
  };

  const mapBackendErrorToField = (err: any): { fieldErrors: Record<string, string>; targetStep: number | null; generalMessage: string } => {
    const errMap: Record<string, string> = {};
    let targetStep: number | null = null;
    let generalMessage = "";

    const fieldToStep: Record<string, number> = {
      name: 0,
      address: 0,
      vendorId: 0,
      projectType: 0,
      projectTypeId: 0,
      agreedValue: 0,
      agreedValuePaise: 0,
      clientBudget: 0,
      clientBudgetPaise: 0,
      estimatedCost: 0,
      estimatedCostPaise: 0,
      expectedStartDate: 0,
      expectedCompletionDate: 0,
      description: 0,
      clientRequirements: 0,
      departmentIds: 1,
      assignments: 2,
      stageTemplateIds: 1,
      stageAssignments: 2,
      clientName: 3,
      "client.fullName": 3,
      clientEmail: 3,
      "client.email": 3,
      clientContact: 3,
      "client.contactNumber": 3,
      temporaryPassword: 3,
      "client.temporaryPassword": 3,
    };

    const rawFieldErrors = err?.details?.fieldErrors as Record<string, string[]> | undefined;
    if (rawFieldErrors && typeof rawFieldErrors === "object") {
      for (const [rawKey, msgs] of Object.entries(rawFieldErrors)) {
        if (!Array.isArray(msgs) || msgs.length === 0) continue;
        const msg = msgs[0];
        if (!msg) continue;

        if (rawKey === "client") {
          for (const cMsg of msgs) {
            if (cMsg.includes(">=2")) {
              errMap.clientName = "Client full name must contain at least 2 characters.";
              if (targetStep === null) targetStep = 3;
            } else if (cMsg.toLowerCase().includes("email")) {
              errMap.clientEmail = "Enter a valid email address.";
              if (targetStep === null) targetStep = 3;
            } else if (cMsg.includes(">=7")) {
              errMap.clientContact = "Contact number must contain at least 7 characters.";
              if (targetStep === null) targetStep = 3;
            } else if (cMsg.includes(">=8") || cMsg.includes(">=10")) {
              errMap.temporaryPassword = "Password must contain at least 8 characters.";
              if (targetStep === null) targetStep = 3;
            } else {
              errMap.clientEmail = cMsg;
              if (targetStep === null) targetStep = 3;
            }
          }
          continue;
        }

        let fieldKey = rawKey;
        if (rawKey === "client.fullName") fieldKey = "clientName";
        else if (rawKey === "client.email") fieldKey = "clientEmail";
        else if (rawKey === "client.contactNumber") fieldKey = "clientContact";
        else if (rawKey === "client.temporaryPassword") fieldKey = "temporaryPassword";
        else if (rawKey === "agreedValuePaise") fieldKey = "agreedValue";

        let friendlyMsg = msg;
        if (msg.includes(">=5") && fieldKey === "address") {
          friendlyMsg = "Site address must contain at least 5 characters.";
        } else if (msg.includes(">=3") && fieldKey === "name") {
          friendlyMsg = "Project name must contain at least 3 characters.";
        } else if ((msg.includes(">=8") || msg.includes(">=10")) && fieldKey === "temporaryPassword") {
          friendlyMsg = "Password must contain at least 8 characters.";
        } else if (msg.toLowerCase().includes("email")) {
          friendlyMsg = "Enter a valid email address.";
        } else if (fieldKey === "assignments") {
          friendlyMsg = "Please assign at least one project team member.";
        } else if (fieldKey === "stageTemplateIds") {
          friendlyMsg = "Please select at least one construction stage.";
        } else if (fieldKey === "stageAssignments") {
          friendlyMsg = "Assign at least one eligible employee to every selected stage.";
        } else if (fieldKey === "departmentIds") {
          friendlyMsg = "Please select valid participating departments.";
        } else if (fieldKey === "vendorId") {
          friendlyMsg = "Selected vendor is invalid or inactive.";
        }

        errMap[fieldKey] = friendlyMsg;
        if (targetStep === null && fieldToStep[rawKey] !== undefined) {
          targetStep = fieldToStep[rawKey];
        }
      }
    }

    if (err?.code === "VENDOR_INVALID" || err?.message?.toLowerCase().includes("vendor is invalid")) {
      errMap.vendorId = "Selected vendor is invalid or inactive.";
      if (targetStep === null) targetStep = 0;
    } else if (err?.code === "DEPARTMENT_INVALID") {
      errMap.departmentIds = "One or more selected departments are unavailable.";
      if (targetStep === null) targetStep = 1;
    } else if (err?.code === "PROJECT_TYPE_INVALID") {
      errMap.projectType = "Selected project type is invalid or inactive.";
      if (targetStep === null) targetStep = 0;
    } else if (err?.code === "CLIENT_EMAIL_CONFLICT" || err?.message?.toLowerCase().includes("already registered") || err?.message?.toLowerCase().includes("client with this email")) {
      errMap.clientEmail = "This email address is already registered to an existing user account.";
      if (targetStep === null) targetStep = 3;
    } else if (err?.code === "CLIENT_PASSWORD_REQUIRED") {
      errMap.temporaryPassword = "A client password is required.";
      if (targetStep === null) targetStep = 3;
    } else if (err?.code === "STAGE_INVALID") {
      errMap.stageTemplateIds = "One or more selected stages are unavailable.";
      if (targetStep === null) targetStep = 1;
    } else if (err?.code === "EMPLOYEE_INVALID") {
      errMap.assignments = "One or more selected team members are unavailable.";
      if (targetStep === null) targetStep = 2;
    } else if (err?.code === "STAGE_ASSIGNMENT_DUPLICATE") {
      errMap.stageAssignments = "Each stage can have only one assignment control. Please review the stage assignments.";
      if (targetStep === null) targetStep = 2;
    } else if (err?.code === "PROJECT_ALREADY_EXISTS" || err?.code === "PROJECT_CODE_CONFLICT") {
      generalMessage = err?.message || "A project with this name and address was recently created.";
    } else if (err?.code === "FOREIGN_KEY_VIOLATION") {
      generalMessage = "One or more referenced records (client, vendor, department, or employee) could not be verified.";
    }

    if (Object.keys(errMap).length === 0 && !generalMessage) {
      if (err?.message?.includes(">=5")) {
        errMap.address = "Site address must contain at least 5 characters.";
        targetStep = 0;
      } else if (err?.message?.includes(">=3")) {
        errMap.name = "Project name must contain at least 3 characters.";
        targetStep = 0;
      } else if (err?.message?.includes(">=8") || err?.message?.includes(">=10")) {
        errMap.temporaryPassword = "Password must contain at least 8 characters.";
        targetStep = 3;
      } else if (err?.message && !err.message.includes("could not be completed")) {
        generalMessage = err.message;
      } else {
        generalMessage = "Unable to create project. Please verify the required project details.";
      }
    }

    return { fieldErrors: errMap, targetStep, generalMessage };
  };

  const submit = async () => {
    if (busy || savingDraft) return;
    const validation = validateAllSteps();
    if (!validation.isValid && validation.firstFailedStep !== null) {
      setFieldErrors(validation.errors);
      setStep(validation.firstFailedStep);
      const firstKey = Object.keys(validation.errors)[0];
      if (firstKey) focusField(firstKey);
      return;
    }

    setBusy(true);
    setError("");
    setDraftStatus("idle");
    setFieldErrors({});
    try {
      const stageAssignments = normalizeProjectStageAssignments(form.stageAssignments);
      const payload = {
        draftId: draftId || undefined,
        name: form.name.trim(),
        description: form.description ? form.description.trim() : "",
        projectType: form.projectType,
        projectTypeId: form.projectTypeId,
        address: form.address.trim(),
        siteLatitude:
          form.siteLatitude !== undefined && String(form.siteLatitude).trim() !== ""
            ? Number(form.siteLatitude)
            : null,
        siteLongitude:
          form.siteLongitude !== undefined && String(form.siteLongitude).trim() !== ""
            ? Number(form.siteLongitude)
            : null,
        siteInformation: form.siteInformation ? form.siteInformation.trim() : "",
        clientRequirements: form.clientRequirements ? form.clientRequirements.trim() : "",
        clientBudgetPaise: null,
        estimatedCostPaise: null,
        agreedValuePaise: rupeesToPaise(stripIndianNumberSeparators(form.agreedValue)),
        expectedStartDate: form.expectedStartDate || null,
        expectedCompletionDate: form.expectedCompletionDate || null,
        client: {
          fullName: form.clientName.trim(),
          email: form.clientEmail.trim(),
          contactNumber: form.clientContact.trim(),
          existingClientId: form.existingClientId || undefined,
          ...(form.existingClientId ? {} : { permissions: form.clientPortalPermissions }),
        },
        departmentIds: form.departmentIds,
        stageTemplateIds: form.stageTemplateIds,
        stageAssignments,
        assignments: form.assignments,
      };
      const result = await api<{
        id: string;
      }>("/projects", {
        method: "POST",
        body: JSON.stringify(payload),
      });

      navigate(`/projects/${result.id}`);
    } catch (reason: any) {
      const mapped = mapBackendErrorToField(reason);
      if (Object.keys(mapped.fieldErrors).length > 0) {
        setFieldErrors(mapped.fieldErrors);
        if (mapped.targetStep !== null) {
          setStep(mapped.targetStep);
          const firstKey = Object.keys(mapped.fieldErrors)[0];
          if (firstKey) focusField(firstKey);
        }
        if (mapped.generalMessage) {
          setError(mapped.generalMessage);
        } else {
          setError("");
        }
      } else {
        setError(
          mapped.generalMessage || (reason instanceof Error ? reason.message : "Unable to create project"),
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[3000] flex items-center justify-center overflow-hidden bg-slate-950/60 p-2 backdrop-blur-xs animate-in fade-in duration-200 sm:p-5">
      <div className="erp-modal-surface relative flex max-h-[calc(100dvh-1rem)] w-full max-w-5xl flex-col overflow-hidden border border-slate-100 bg-white shadow-2xl sm:max-h-[calc(100dvh-2.5rem)]">
        <div className="flex shrink-0 items-center justify-between border-b border-slate-100 bg-white px-4 py-3 sm:px-6 sm:py-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => void closeProjectSetup()}
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-slate-100 text-slate-500 hover:bg-slate-200 hover:text-slate-900 transition-colors"
              title="Back to projects"
            >
              <ArrowLeft size={16} />
            </button>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900">Create New Project</h1>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void closeProjectSetup()}
            className="flex h-9 w-9 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition"
            aria-label="Close modal"
          >
            <X size={20} />
          </button>
        </div>

      <div className="flex min-h-0 flex-1 flex-col">
      <div className="relative z-30 shrink-0 space-y-2.5 bg-white px-4 py-4 sm:px-6 sm:py-5">
      <ol className="grid grid-cols-5 gap-1.5 sm:gap-2">
        {steps.map((label, index) => (
          <li
            key={label}
            className="min-w-0"
          >
            <button
              type="button"
              disabled={index >= step}
              onClick={() => {
                setFieldErrors({});
                setError("");
                setStep(index);
              }}
              className={`h-2 w-full rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/40 focus-visible:ring-offset-2 ${index <= step
                ? "bg-[#345CF4]"
                : "bg-slate-200"
              } ${index < step ? "cursor-pointer hover:bg-[#2347D6]" : "cursor-default"}`}
              aria-label={`Go to step ${index + 1}: ${label}`}
            />
            <div className="mt-2 hidden text-center sm:block">
              <p className={`text-[10px] font-semibold leading-none ${index === step ? "text-[#345CF4]" : index < step ? "text-slate-600" : "text-slate-400"}`}>
                Step {index + 1}
              </p>
              <p className={`mt-1 truncate text-[11px] font-medium ${index === step ? "text-[#345CF4]" : index < step ? "text-slate-600" : "text-slate-400"}`}>
                {label}
              </p>
            </div>
          </li>
        ))}
      </ol>
      <div className="text-[11px] font-medium sm:hidden">
        <span className="text-slate-500">
          <span className="ml-1.5 text-[#345CF4] sm:hidden">· {steps[step]}</span>
        </span>
      </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-6 sm:pb-5">
      {error && <ErrorNotice message={error} />}
      {draftStatus === "error" && draftError && <ErrorNotice message={`Autosave failed: ${draftError}`} />}

      <Card className={step === 1 || step === 2 ? "bg-white p-6 sm:p-8" : "p-6 sm:p-8"}>
        <h2 className="text-lg font-semibold">{steps[step]}</h2>
        <div className="mt-6">
          {step === 0 && (
            <div className="grid gap-5 sm:grid-cols-2">
              {/* 1. Project Name * */}
              <Field
                id="field-name"
                label="Project name *"
                value={form.name}
                error={fieldErrors.name}
                set={(v) => set("name", v)}
              />

              {/* 2. Project Type */}
              <div>
                <label className="label" htmlFor="field-projectTypeId">Project type *</label>
                <ModernSelect
                  id="field-projectTypeId"
                  value={form.projectTypeId || ""}
                  placeholder="Select project type..."
                  options={projectTypes.map((pt) => ({ value: pt.id, label: pt.name }))}
                  invalid={Boolean(fieldErrors.projectTypeId)}
                  onChange={onSelectProjectType}
                />
                {fieldErrors.projectTypeId && <p className="mt-1.5 text-xs font-medium text-red-600">{fieldErrors.projectTypeId}</p>}
              </div>

              {/* 3. Project Location (map and location buttons) */}
              <div id="field-siteLatitude" tabIndex={-1} className="sm:col-span-2 space-y-3 focus:outline-none">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <span className="text-sm font-semibold text-stone-900">Project Location *</span>
                </div>

                <MapLocationPicker
                  latitude={form.siteLatitude}
                  longitude={form.siteLongitude}
                  centerOnCurrentLocation={draftLoaded}
                  disabled={locating}
                  onConfirm={(lat, lng, address) => {
                    clearDetected();
                    set("siteLatitude", lat);
                    set("siteLongitude", lng);
                    if (address) {
                      set("address", address);
                    } else {
                      void resolveAndApplyAddress({
                        latitude: lat,
                        longitude: lng,
                        currentAddress: form.address ?? "",
                        setAddress: (nextAddr) => set("address", nextAddr),
                      });
                    }
                  }}
                />
                {fieldErrors.siteLatitude && <p className="text-xs font-medium text-red-600">{fieldErrors.siteLatitude}</p>}
              </div>

              {/* 4. Site Address * */}
              <Field
                id="field-address"
                label="Site address *"
                value={form.address}
                error={fieldErrors.address}
                set={(v) => {
                  markAddressManuallyEdited();
                  set("address", v);
                }}
              />

              {/* 5. Budget (INR) * */}
              <Field
                id="field-agreedValue"
                label="Budget (INR) *"
                type="text"
                inputMode="decimal"
                formatIndianNumber
                value={form.agreedValue}
                error={fieldErrors.agreedValue}
                set={(v) => set("agreedValue", v)}
              />

              {/* 6. Expected Start */}
              <Field
                id="field-expectedStartDate"
                label="Expected start *"
                type="date"
                value={form.expectedStartDate}
                error={fieldErrors.expectedStartDate}
                set={(v) => set("expectedStartDate", v)}
              />

              {/* 7. Expected Completion */}
              <Field
                id="field-expectedCompletionDate"
                label="Expected completion *"
                type="date"
                value={form.expectedCompletionDate}
                error={fieldErrors.expectedCompletionDate}
                set={(v) => set("expectedCompletionDate", v)}
              />

              {/* 8. Client Requirements */}
              <TextField
                id="field-clientRequirements"
                label="Client requirements"
                value={form.clientRequirements}
                error={fieldErrors.clientRequirements}
                set={(v) => set("clientRequirements", v)}
              />
            </div>
          )}

          {step === 1 && (
            <div className="space-y-6">
              <div>
                <label className="label font-semibold">Assign Departments *</label>
                {fieldErrors.departmentIds && (
                  <p className="mb-3 text-xs font-medium text-red-600">
                    {fieldErrors.departmentIds}
                  </p>
                )}
                <div className="flex flex-wrap gap-x-4 gap-y-3">
                  {departments.map((dept) => {
                    const checked = form.departmentIds.includes(dept.id);
                    return (
                      <button
                        type="button"
                        key={dept.id}
                        aria-pressed={checked}
                        onClick={() => toggleDepartment(dept.id)}
                        className={`min-h-10 rounded-full px-4 py-2 font-sans text-sm font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/30 ${checked
                          ? "bg-[#345CF4] text-white"
                          : "bg-[#E8EDF5] text-slate-700 hover:bg-blue-100"
                        }`}
                      >
                        {dept.name}
                      </button>
                    );
                  })}
                </div>
                {!departments.length && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800 mt-2">
                    No active departments found. Please configure departments first before creating projects.{" "}
                    <Link to="/departments" className="underline font-medium text-amber-900">
                      Configure Departments
                    </Link>
                  </div>
                )}
              </div>

              <div className="border-t border-slate-200 pt-6">
                <label className="label font-semibold">Construction stages *</label>
                {fieldErrors.stageTemplateIds && (
                  <p className="mb-3 text-xs font-medium text-red-600">{fieldErrors.stageTemplateIds}</p>
                )}
                {!form.departmentIds.length ? (
                  <div className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500">
                    Select at least one department above to view its construction stages.
                  </div>
                ) : (
                  <div className="space-y-5">
                    {selectedActiveDepartments.map((department) => {
                      const departmentStageItems = departmentStages.filter((stage) => {
                        const departmentIds = stage.departmentIds?.length
                          ? stage.departmentIds
                          : stage.departmentId
                            ? [stage.departmentId]
                            : stage.departments?.map((item: any) => item.id) || [];
                        return departmentIds.includes(department.id);
                      });
                      if (!departmentStageItems.length) return null;
                      return (
                        <section key={department.id} className="space-y-3">
                          <h3 className="text-sm font-medium text-slate-900">{department.name}</h3>
                          <div className="flex flex-wrap gap-x-4 gap-y-3">
                            {departmentStageItems.map((stage) => {
                              const selected = form.stageTemplateIds.includes(stage.id);
                              return (
                                <button
                                  key={stage.id}
                                  type="button"
                                  aria-pressed={selected}
                                  onClick={() => toggleStage(stage.id)}
                                  className={`min-h-10 rounded-full px-4 py-2 font-sans text-sm font-normal transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/30 ${selected
                                    ? "bg-[#345CF4] text-white"
                                    : "bg-[#E8EDF5] text-slate-700 hover:bg-blue-100"
                                  }`}
                                >
                                  {stage.name}
                                </button>
                              );
                            })}
                          </div>
                        </section>
                      );
                    })}
                    {!departmentStages.length && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                        No active construction stages found for the selected departments.{" "}
                        <Link to="/stages" className="font-medium underline text-amber-900">Configure Stages in Manage Stages</Link>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-7">
              {fieldErrors.stageAssignments && (
                <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700">{fieldErrors.stageAssignments}</div>
              )}
              {!!selectedStages.length && (
                <section className="space-y-3 border-t border-slate-200 pt-5">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">Stage responsibility</h3>
                  </div>
                  <div className="space-y-6">
                    {stageAssignmentGroups.map(({ department, stages: groupStages }) => {
                      const groupStageIds = new Set(groupStages.map((stage: any) => stage.id));
                      return (
                        <section key={department.id} className="space-y-3">
                          <h4 className="text-sm font-semibold text-slate-900">{department.name}</h4>
                          <ProjectStageAssignmentEditor
                            stages={groupStages}
                            employees={employees}
                            assignments={form.stageAssignments}
                            onChange={(groupAssignments) => {
                              setForm((current: any) => {
                                const stageAssignments = normalizeProjectStageAssignments([
                                  ...current.stageAssignments.filter((item: ProjectStageAssignment) => !groupStageIds.has(item.stageTemplateId)),
                                  ...groupAssignments,
                                ]);
                                const ids = new Set(stageAssignments.flatMap((item) => item.employeeIds));
                                return {
                                  ...current,
                                  stageAssignments,
                                  assignments: [
                                    ...current.assignments,
                                    ...[...ids]
                                      .filter((id) => !current.assignments.some((item: any) => item.employeeId === id))
                                      .map((employeeId) => ({ employeeId, role: "EMPLOYEE" })),
                                  ],
                                };
                              });
                              if (fieldErrors.stageAssignments) setFieldErrors((current) => ({ ...current, stageAssignments: "" }));
                            }}
                          />
                        </section>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          )}

          {false && step === 2 && (
            <div className="space-y-4">
              <div className="rounded-md bg-stone-50 p-4 border border-stone-200 text-xs text-stone-600">
                Select the construction stages required for this project.
              </div>

              {fieldErrors.stageTemplateIds && (
                <div className="rounded-md border border-red-200 bg-red-50 p-3 text-xs font-medium text-red-700">
                  {fieldErrors.stageTemplateIds}
                </div>
              )}

              {/* Department Stage Filter */}
              <div className="flex flex-wrap items-center gap-2 border-b border-stone-200 pb-3">
                <span className="text-xs font-semibold text-stone-700 mr-1">Filter by Department:</span>
                <button
                  type="button"
                  onClick={() => setStageDepartmentFilter("ALL")}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${stageDepartmentFilter === "ALL"
                      ? "bg-stone-900 text-white"
                      : "bg-stone-100 text-stone-600 hover:bg-stone-200"
                    }`}
                >
                  All ({departmentStages.length})
                </button>
                {selectedActiveDepartments.map((dept) => (
                  <button
                    key={dept.id}
                    type="button"
                    onClick={() => setStageDepartmentFilter(dept.id)}
                    className={`rounded-full px-3 py-1 text-xs font-medium transition ${stageDepartmentFilter === dept.id
                        ? "bg-stone-900 text-white"
                        : "bg-stone-100 text-stone-600 hover:bg-stone-200"
                      }`}
                  >
                    {dept.name}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {filteredStages.map((stage, stageIndex) => {
                  const isChecked = form.stageTemplateIds.includes(stage.id);
                  const deptIds = stage.departmentIds || (stage.departmentId ? [stage.departmentId] : []);
                  const isProjectDept = deptIds.some((dId: string) => form.departmentIds.includes(dId));
                  return (
                    <label
                      key={stage.id}
                      className={`flex h-full min-h-32 cursor-pointer items-start justify-between gap-3 rounded-xl border p-4 font-sans transition-colors ${isChecked
                          ? "border-[#345CF4] bg-blue-50/80 shadow-sm"
                          : "border-slate-200 bg-white hover:border-[#345CF4]/40 hover:bg-blue-50/30"
                        }`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">Stage {stage.sequence ?? stageIndex + 1}</p>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <p className={`text-sm font-semibold ${isChecked ? "text-[#345CF4]" : "text-slate-900"}`}>{stage.name}</p>
                          {stage.code && (
                            <span className="rounded bg-stone-100 px-1.5 py-0.5 text-xs font-mono text-stone-600">
                              {stage.code}
                            </span>
                          )}
                          {stage.departments && stage.departments.length > 0 ? (
                            stage.departments
                              .filter((d: any) => form.departmentIds.includes(d.id))
                              .map((d: any) => (
                                <span
                                  key={d.id}
                                  className="rounded-full px-2 py-0.5 text-xs font-medium bg-blue-50 text-blue-700"
                                >
                                  {d.name}
                                </span>
                              ))
                          ) : stage.departmentName && isProjectDept ? (
                            <span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">
                              {stage.departmentName}
                            </span>
                          ) : null}
                        </div>
                        {stage.description && (
                          <p className="mt-2 line-clamp-2 text-xs text-slate-500">{stage.description}</p>
                        )}
                        {stage.subStages && stage.subStages.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {stage.subStages.map((sub: any) => (
                              <span
                                key={sub.id}
                                className="rounded border border-stone-200 bg-white px-2 py-0.5 text-xs text-stone-600"
                              >
                                {sub.name}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <input
                        type="checkbox"
                        className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer rounded border-slate-300 accent-[#345CF4] focus:ring-[#345CF4]"
                        checked={isChecked}
                        onChange={() => toggleStage(stage.id)}
                      />
                    </label>
                  );
                })}
                {!departmentStages.length && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
                    No active construction stages found for the selected departments.{" "}
                    <Link to="/stages" className="underline font-medium text-amber-900">
                      Configure Stages in Manage Stages
                    </Link>
                  </div>
                )}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="grid gap-5 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor="field-existingClientId" className="block text-sm font-medium text-stone-700 mb-1">
                  Select existing client (optional)
                </label>
                <ModernSelect
                  id="field-existingClientId"
                  value={form.existingClientId || ""}
                  placeholder="Choose Client"
                  options={[
                    { value: "", label: "Choose Client" },
                    ...existingClients.map((client) => ({
                      value: client.id || client.clientId || client.userId,
                      label: `${client.fullName || client.name || client.displayName} (${client.email})`,
                    })),
                  ]}
                  onChange={onSelectExistingClient}
                />
              </div>
              <Field
                id="field-clientName"
                label="Client full name *"
                value={form.clientName}
                error={fieldErrors.clientName}
                placeholder="e.g. John Doe"
                set={(v) => set("clientName", v)}
              />
              <Field
                id="field-clientEmail"
                label="Client email *"
                type="email"
                value={form.clientEmail}
                error={fieldErrors.clientEmail}
                placeholder="client@example.com"
                set={(v) => set("clientEmail", v)}
              />
              <Field
                id="field-clientContact"
                label="Client contact number *"
                value={form.clientContact}
                error={fieldErrors.clientContact}
                placeholder="+91 9876543210"
                set={(v) => set("clientContact", v)}
              />
              {!form.existingClientId && (
                <div className="sm:col-span-2">
                  <ClientPortalPermissionsEditor
                    values={form.clientPortalPermissions ?? clientPortalNewClientDefaults}
                    onChange={(values) => set("clientPortalPermissions", values)}
                  />
                </div>
              )}
              <p className="text-xs font-normal text-[#345CF4] sm:col-span-2">
                Note: By default, the client's email address will be used as both their login email and password.
              </p>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-7 font-sans">
              <section className="space-y-4">
                <h3 className="text-sm font-medium text-slate-900">Project Details</h3>
                <dl className="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2">
                  <Review label="Project Name" value={form.name || "Not provided"} />
                  <Review label="Project Type" value={form.projectType || "Not provided"} />
                  <Review label="Site Address" value={form.address || "Not provided"} wide />
                  <Review label="Project Budget" value={form.agreedValue ? formatInr(rupeesToPaise(stripIndianNumberSeparators(form.agreedValue))) : "Not provided"} />
                  <Review label="Expected Start Date" value={form.expectedStartDate || "Not provided"} />
                  <Review label="Expected Completion Date" value={form.expectedCompletionDate || "Not provided"} />
                  <Review label="Client Requirements" value={form.clientRequirements?.trim() || "Not provided"} wide />
                </dl>
                <div>
                  <p className="mb-2 text-xs font-normal text-slate-500">Project Location</p>
                  <div className="pointer-events-none h-64 overflow-hidden rounded-xl border border-slate-200">
                    <MapLocationPicker latitude={form.siteLatitude} longitude={form.siteLongitude} disabled onConfirm={() => undefined} />
                  </div>
                </div>
              </section>

              <section className="space-y-4 border-t border-slate-200 pt-6">
                <h3 className="text-sm font-medium text-slate-900">Departments &amp; Stages</h3>
                <dl className="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2">
                  <Review
                    label="Selected Departments"
                    value={form.departmentIds.map((id: string) => departments.find((item) => item.id === id)?.name).filter(Boolean).join(", ") || "Not provided"}
                  />
                  <Review
                    label="Assigned Employees"
                    value={form.assignments.map((assignment: any) => employees.find((item) => item.id === assignment.employeeId)?.fullName).filter(Boolean).join(", ") || "Not provided"}
                  />
                </dl>
              </section>

              <section className="space-y-4 border-t border-slate-200 pt-6">
                <h3 className="text-sm font-medium text-slate-900">Stage Assignments</h3>
                <div className="space-y-4">
                  {selectedActiveDepartments.map((department) => {
                    const groupedStages = selectedStages.filter((stage: any) => {
                      const departmentIds = stage.departmentIds?.length
                        ? stage.departmentIds
                        : stage.departmentId
                          ? [stage.departmentId]
                          : stage.departments?.map((item: any) => item.id) || [];
                      return departmentIds.includes(department.id);
                    });
                    if (!groupedStages.length) return null;
                    return (
                      <div key={department.id}>
                        <p className="text-xs font-normal text-slate-500">{department.name}</p>
                        <p className="mt-1 text-sm font-normal text-slate-900">{groupedStages.map((stage: any) => stage.name).join(", ")}</p>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="space-y-4 border-t border-slate-200 pt-6">
                <h3 className="text-sm font-medium text-slate-900">Client Details</h3>
                <dl className="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2">
                  <Review label="Client Full Name" value={form.clientName || "Not provided"} />
                  <Review label="Client Email" value={form.clientEmail || "Not provided"} />
                  <Review label="Client Contact Number" value={form.clientContact || "Not provided"} />
                </dl>
              </section>
            </div>
          )}

          {false && step === 4 && (
            <dl className="grid gap-5 sm:grid-cols-2">
              <Review label="Project" value={form.name} />
              <Review label="Type" value={form.projectType || "General Construction"} />
              <Review
                label="Departments"
                value={
                  form.departmentIds
                    .map((dId: string) => departments.find((d) => d.id === dId)?.name)
                    .filter(Boolean)
                    .join(", ") || "None"
                }
              />
              <Review
                label="Client"
                value={`${form.clientName} · ${form.clientEmail}`}
              />
              <Review
                label="Budget"
                value={`₹${form.agreedValue || "0"}`}
              />
              <Review
                label="Stages"
                value={selectedStages.map((s: any) => s.name).join(", ") || "None"}
              />
              <Review
                label="Assigned employees"
                value={String(form.assignments.length)}
              />
            </dl>
          )}

          <div className="mt-8 flex items-center justify-between gap-2">
            {step > 0 ? (
              <Button
                variant="secondary"
                disabled={busy}
                onClick={handlePrevious}
                className="h-9 px-2 text-xs sm:px-4"
              >
                <ArrowLeft size={15} /> Previous
              </Button>
            ) : <span />}
            {step < steps.length - 1 ? (
              <Button disabled={busy} onClick={handleNext} className="h-9 px-2 text-xs sm:px-4">
                Next <ArrowRight size={15} />
              </Button>
            ) : (
              <Button disabled={busy || savingDraft} onClick={() => void submit()} className="h-9 px-2 text-xs sm:px-4">
                {busy ? "Creating project..." : "Create Project"}
              </Button>
            )}
          </div>
        </div>
      </Card>
      </div>
      </div>
      </div>
    </div>
    , document.body
  );
}

export function ModernSelect({
  id,
  value,
  options,
  placeholder,
  invalid = false,
  disabled = false,
  onChange,
}: {
  id: string;
  value: string;
  options: Array<{ value: string; label: string }>;
  placeholder: string;
  invalid?: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : null;

  const positionMenu = useCallback(() => {
    const rect = buttonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const employeeScroll = buttonRef.current?.closest("[data-employee-scroll]")?.getBoundingClientRect();
    const viewport = employeeScroll ? window.visualViewport : null;
    const viewportTop = viewport?.offsetTop ?? 0;
    const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight);
    const estimatedHeight = Math.min(280, options.length * 44 + 12);
    const spaceBelow = Math.min(viewportBottom, employeeScroll?.bottom ?? viewportBottom) - rect.bottom - 12;
    const spaceAbove = rect.top - Math.max(viewportTop, employeeScroll?.top ?? viewportTop) - 12;
    const openAbove = spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
    // A native dialog is in the top layer. Its dropdown must render inside it.
    const dialogRect = buttonRef.current?.closest("dialog")?.getBoundingClientRect();
    setMenuStyle({
      position: dialogRect ? "absolute" : "fixed",
      left: Math.max(12, rect.left) - (dialogRect?.left ?? 0),
      width: Math.min(rect.width, window.innerWidth - 24),
      ...(employeeScroll && {
        maxHeight: Math.max(0, Math.min(280, openAbove ? spaceAbove : spaceBelow)),
        visibility: rect.bottom <= employeeScroll.top || rect.top >= employeeScroll.bottom ? "hidden" : "visible",
      }),
      ...(openAbove
        ? { bottom: (dialogRect?.bottom ?? window.innerHeight) - rect.top + 6 }
        : { top: rect.bottom - (dialogRect?.top ?? 0) + 6 }),
    });
  }, [options.length]);

  const openMenu = useCallback(() => {
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    positionMenu();
    setOpen(true);
  }, [positionMenu, selectedIndex]);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!buttonRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const viewport = buttonRef.current?.closest("[data-employee-scroll]") ? window.visualViewport : null;
    const onViewportChange = () => {
      if (viewport) positionMenu();
      else setOpen(false);
    };
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Node) || !menuRef.current?.contains(event.target)) onViewportChange();
    };
    document.addEventListener("pointerdown", handleOutside);
    window.addEventListener("resize", onViewportChange);
    window.addEventListener("scroll", onScroll, true);
    viewport?.addEventListener("resize", positionMenu);
    viewport?.addEventListener("scroll", positionMenu);
    return () => {
      document.removeEventListener("pointerdown", handleOutside);
      window.removeEventListener("resize", onViewportChange);
      window.removeEventListener("scroll", onScroll, true);
      viewport?.removeEventListener("resize", positionMenu);
      viewport?.removeEventListener("scroll", positionMenu);
    };
  }, [open, positionMenu]);

  const selectActive = () => {
    const option = options[activeIndex];
    if (!option) return;
    onChange(option.value);
    setOpen(false);
    buttonRef.current?.focus();
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      setActiveIndex((current) => {
        const offset = event.key === "ArrowDown" ? 1 : -1;
        return (current + offset + options.length) % options.length;
      });
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open ? selectActive() : openMenu();
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
    } else if (event.key === "Home" && open) {
      event.preventDefault();
      setActiveIndex(0);
    } else if (event.key === "End" && open) {
      event.preventDefault();
      setActiveIndex(Math.max(0, options.length - 1));
    }
  };

  return (
    <>
      <button
        ref={buttonRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open && !disabled}
        aria-controls={`${id}-options`}
        onClick={() => open ? setOpen(false) : openMenu()}
        onKeyDown={handleKeyDown}
        className={`flex h-10 w-full items-center justify-between rounded-[11px] border bg-white px-3.5 text-left font-sans text-sm font-normal shadow-[0_2px_10px_rgba(15,23,42,0.05)] transition focus:outline-none focus:ring-2 focus:ring-[#345CF4]/20 disabled:cursor-not-allowed disabled:bg-slate-50 disabled:opacity-60 ${invalid ? "border-red-500" : open ? "border-[#345CF4]" : "border-slate-200 hover:border-slate-300"}`}
      >
        <span className={selected ? "truncate text-slate-900" : "truncate text-slate-400"}>
          {selected?.label || placeholder}
        </span>
        <ChevronDown size={16} className={`ml-3 shrink-0 text-slate-500 transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && !disabled && createPortal(
        <div
          ref={menuRef}
          id={`${id}-options`}
          role="listbox"
          aria-labelledby={id}
          style={menuStyle}
          className="z-[5000] max-h-[280px] overflow-y-auto rounded-[11px] border border-slate-200 bg-white p-1.5 font-sans shadow-[0_14px_35px_rgba(15,23,42,0.16)]"
          onKeyDown={handleKeyDown}
        >
          {options.map((option, index) => {
            const isSelected = option.value === value;
            const isActive = index === activeIndex;
            return (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={isSelected}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                  buttonRef.current?.focus();
                }}
                className={`flex min-h-10 w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-normal transition-colors ${isSelected ? "bg-blue-50 text-[#345CF4]" : isActive ? "bg-blue-50/70 text-slate-900" : "text-slate-700 hover:bg-blue-50"}`}
              >
                <span className="truncate">{option.label}</span>
                {isSelected && <Check size={15} className="ml-3 shrink-0 text-[#345CF4]" />}
              </button>
            );
          })}
        </div>,
        buttonRef.current?.closest("dialog") ?? document.body,
      )}
    </>
  );
}

export function Field({
  label,
  value,
  set,
  type = "text",
  inputMode,
  formatIndianNumber = false,
  wide = false,
  disabled = false,
  error,
  id,
  placeholder,
}: {
  label: string;
  value: string;
  set?: (value: string) => void;
  type?: string;
  inputMode?: "decimal" | "numeric";
  formatIndianNumber?: boolean;
  wide?: boolean;
  disabled?: boolean;
  error?: string;
  id?: string;
  placeholder?: string;
}) {
  return (
    <div className={wide ? "sm:col-span-2" : ""}>
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <Input
        id={id}
        type={type}
        inputMode={inputMode}
        value={formatIndianNumber ? formatIndianNumberInput(value).value : value}
        disabled={disabled}
        placeholder={placeholder}
        className={
          error
            ? "!border-red-500 focus:!border-red-500 focus:!ring-red-100"
            : ""
        }
        onChange={(event) => {
          if (!formatIndianNumber) {
            set?.(event.target.value);
            return;
          }
          const input = event.currentTarget;
          const formatted = formatIndianNumberInput(input.value, input.selectionStart ?? input.value.length);
          set?.(formatted.value);
          requestAnimationFrame(() => {
            if (document.activeElement === input) input.setSelectionRange(formatted.caret, formatted.caret);
          });
        }}
      />
      {error && (
        <p className="mt-1.5 text-xs font-medium text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}

export function TextField({
  label,
  value,
  set,
  disabled = false,
  error,
  id,
  placeholder,
}: {
  label: string;
  value: string;
  set?: (value: string) => void;
  disabled?: boolean;
  error?: string;
  id?: string;
  placeholder?: string;
}) {
  return (
    <div className="sm:col-span-2">
      <label className="label" htmlFor={id}>
        {label}
      </label>
      <textarea
        id={id}
        disabled={disabled}
        placeholder={placeholder}
        className={`field min-h-24 py-2 ${error
            ? "!border-red-500 focus:!border-red-500 focus:!ring-red-100"
            : ""
          }`}
        value={value}
        onChange={(event) => set?.(event.target.value)}
      />
      {error && (
        <p className="mt-1.5 text-xs font-medium text-red-600">
          {error}
        </p>
      )}
    </div>
  );
}

function Review({ label, value, wide = false }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={wide ? "sm:col-span-2" : ""}>
      <dt className="text-xs font-normal text-slate-500">{label}</dt>
      <dd className="mt-1 text-sm font-normal text-slate-900">{value}</dd>
    </div>
  );
}
