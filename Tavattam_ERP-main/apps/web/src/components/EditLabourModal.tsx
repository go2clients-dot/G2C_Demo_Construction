import { useAuth } from "../auth";
import {
  Camera,
  FileText,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button, Dialog, ErrorNotice, Input } from "./ui";
import { api } from "../lib/api";
import {
  ProjectMultiSelectDropdown,
  type ProjectOptionItem,
} from "./ProjectMultiSelectDropdown";
import { LabourRoleSelect } from "./LabourRoleSelect";

interface ProjectItem extends ProjectOptionItem { }

interface LabourDetails {
  id: string;
  name: string;
  age?: number | null;
  phoneNumber: string;
  aadhaarPhotoKey?: string | null;
  aadhaarPhotoUrl?: string | null;
  labourType: "TEMPORARY" | "PERMANENT";
  status: "ACTIVE" | "INACTIVE";
  dailyWagePaise: number;
  overtimePercentage: number;
  roleId?: string | null;
  roleName?: string | null;
  assignedProjects: ProjectItem[];
}

interface EditLabourModalProps {
  open: boolean;
  labourId: string | null;
  onClose: () => void;
  onSuccess: () => void | Promise<void>;
}

export function EditLabourModal({
  open,
  labourId,
  onClose,
  onSuccess,
}: EditLabourModalProps) {
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const { plan } = useAuth();
  const isStandard = plan?.name === "STANDARD";
  const [overtimePercentage, setOvertimePercentage] = useState("100");
  const [name, setName] = useState("");
  const [age, setAge] = useState("");
  const [phone, setPhone] = useState("");
  const [wageRupees, setWageRupees] = useState("");
  const [roleId, setRoleId] = useState("");
  const [labourType, setLabourType] = useState<"TEMPORARY" | "PERMANENT">("TEMPORARY");
  const [status, setStatus] = useState<"ACTIVE" | "INACTIVE">("ACTIVE");
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [availableProjects, setAvailableProjects] = useState<ProjectItem[]>([]);

  // Aadhaar Document
  const [existingAadhaarKey, setExistingAadhaarKey] = useState<string | null>(null);
  const [existingAadhaarUrl, setExistingAadhaarUrl] = useState<string | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open || !labourId) return;

    let isMounted = true;
    setLoading(true);
    setError("");
    setSelectedFile(null);
    setFilePreview(null);

    Promise.all([
      api<{ labour: LabourDetails }>(`/labours/${labourId}`),
      api<{ items?: ProjectItem[]; projects?: ProjectItem[] }>("/projects").catch(() => ({
        items: [] as ProjectItem[],
        projects: [] as ProjectItem[],
      })),
    ])
      .then(([labourRes, projRes]) => {
        if (!isMounted) return;
        const l = labourRes.labour;
        setName(l.name || "");
        setAge(l.age ? String(l.age) : "");
        setPhone(l.phoneNumber || "");
        setWageRupees(String(Math.round((l.dailyWagePaise || 0) / 100)));
        setRoleId(l.roleId || "");
        setLabourType(l.labourType);
        setOvertimePercentage(String(l.overtimePercentage));
        setStatus(l.status);
        setExistingAadhaarKey(l.aadhaarPhotoKey || null);
        setExistingAadhaarUrl(l.aadhaarPhotoUrl || null);
        const projs = projRes.items || projRes.projects || [];
        setAvailableProjects(projs);
        const availableProjectIds = new Set(projs.map((p) => p.id));
        setProjectIds(
          (l.assignedProjects || [])
            .map((p) => p.id)
            .filter((id) => availableProjectIds.has(id)),
        );
      })
      .catch((err: any) => {
        if (!isMounted) return;
        setError(err.message || "Failed to load labourer details");
      })
      .finally(() => {
        if (isMounted) setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [open, labourId]);

  const handleFileChange = (file: File | null) => {
    if (!file) return;

    const allowed = ["application/pdf", "image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "image/heif", "image/bmp", "image/x-ms-bmp", "image/tiff"];
    if (!allowed.includes(file.type)) {
      setError("Document must be a JPG, PNG, or PDF file.");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError("File size must be under 10MB.");
      return;
    }

    setError("");
    setSelectedFile(file);

    if (file.type.startsWith("image/")) {
      const url = URL.createObjectURL(file);
      setFilePreview(url);
    } else {
      setFilePreview(null);
    }
  };

  const removeSelectedFile = () => {
    setSelectedFile(null);
    if (filePreview) {
      URL.revokeObjectURL(filePreview);
      setFilePreview(null);
    }
    setExistingAadhaarKey(null);
    setExistingAadhaarUrl(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (cameraInputRef.current) cameraInputRef.current.value = "";
  };

  const toggleProject = (projectId: string) => {
    setProjectIds((prev) =>
      prev.includes(projectId) ? prev.filter((id) => id !== projectId) : [...prev, projectId],
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!labourId) return;
    setError("");

    if (projectIds.length === 0) {
      setError("Please select at least one project for this labourer.");
      return;
    }

    const wageNum = parseFloat(wageRupees);
    if (isNaN(wageNum) || wageNum < 0) {
      setError("Please enter a valid daily wage in rupees");
      return;
    }

    setSubmitting(true);
    try {
      let aadhaarPhotoKey = existingAadhaarKey;
      let aadhaarPhotoUrl = existingAadhaarUrl;

      // Upload newly selected file if provided
      if (selectedFile) {
        const formData = new FormData();
        formData.append("file", selectedFile);
        const uploadRes = await api<{ r2Key: string; fileName: string }>("/labours/document", {
          method: "POST",
          body: formData,
        });
        aadhaarPhotoKey = uploadRes.r2Key;
        aadhaarPhotoUrl = `/api/labours/document?key=${encodeURIComponent(uploadRes.r2Key)}`;
      }

      await api(`/labours/${labourId}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: name.trim(),
          age: age ? parseInt(age, 10) : null,
          phoneNumber: phone.trim(),
          ...(plan?.name !== "BASIC" ? { labourType } : {}),
          ...(isStandard ? { status, overtimePercentage:Number(overtimePercentage) } : {}),
          dailyWagePaise: Math.round(wageNum * 100),
          roleId: roleId || null,
          ...(status === "ACTIVE" ? { projectIds } : {}),
          aadhaarPhotoKey,
          aadhaarPhotoUrl,
        }),
      });

      await onSuccess();
      onClose();
    } catch (err: any) {
      setError(err.message || "Failed to update labour profile");
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusChange = async () => {
    if (!labourId) return;
    const nextStatus = status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    if (
      nextStatus === "INACTIVE" &&
      !window.confirm("Deactivate this labourer? Historical attendance, wages and payments will be preserved.")
    ) return;

    setSubmitting(true);
    setError("");
    try {
      await api(`/labours/${labourId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: nextStatus }),
      });
      setStatus(nextStatus);
      await onSuccess();
      onClose();
    } catch (err: any) {
      setError(err.message || `Failed to ${nextStatus === "ACTIVE" ? "activate" : "deactivate"} labourer`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} title="Edit Labourer" onClose={onClose}>
      {loading ? (
        <div className="py-12 text-center text-sm text-stone-500">
          Loading labour profile…
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          {error && <ErrorNotice message={error} />}

          {/* Row 1: Full Name & Age */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Full Name *
              </label>
              <Input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Ramesh Kumar"
                className="h-10"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Age
              </label>
              <Input
                type="number"
                min={16}
                max={100}
                value={age}
                onChange={(e) => setAge(e.target.value)}
                placeholder="e.g. 30"
                className="h-10"
              />
            </div>
          </div>

          {/* Row 2: Phone Number & Daily Wage */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Phone Number *
              </label>
              <Input
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="e.g. 9876543210"
                className="h-10"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-stone-700 mb-1">
                Daily Wage (₹) *
              </label>
              <Input
                required
                type="number"
                min={0}
                step={1}
                value={wageRupees}
                onChange={(e) => setWageRupees(e.target.value)}
                placeholder="e.g. 800"
                className="h-10"
              />
            </div>
          </div>

          {/* Row 3: Role (below Daily Wage) */}
          {plan?.name !== "BASIC" && <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1" htmlFor="edit-labour-type">Labour Type</label>
            <select id="edit-labour-type" value={labourType} onChange={(e) => setLabourType(e.target.value as "TEMPORARY" | "PERMANENT")} className="h-10 w-full rounded-md border border-stone-300 bg-white px-3 text-sm">
              <option value="TEMPORARY">Temporary</option>
              <option value="PERMANENT">Permanent</option>
            </select>
          </div>}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Role
            </label>
            <LabourRoleSelect
              value={roleId}
              onChange={(id) => {
                setRoleId(id);
                if (error) setError("");
              }}
            />
          </div>

          {isStandard && <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-semibold text-stone-700">Status
              <select value={status} onChange={event => setStatus(event.target.value as typeof status)}
                className="mt-1 h-10 w-full rounded-md border border-stone-300 bg-white px-3 text-sm">
                <option value="ACTIVE">Active</option><option value="INACTIVE">Inactive</option>
              </select>
            </label>
            <label className="text-xs font-semibold text-stone-700">Overtime (%)
              <Input required type="number" min={0} max={500} step={1} value={overtimePercentage}
                onChange={event => setOvertimePercentage(event.target.value)} className="mt-1 h-10" />
            </label>
          </div>}

          {/* Row 4: Aadhaar Document (Optional) */}
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Aadhaar Document (Optional)
            </label>

            {/* Hidden native inputs for file picker and camera */}
            <input
              type="file"
              ref={fileInputRef}
              accept="image/*,.heic,.heif,.bmp,.tif,.tiff,application/pdf"
              className="hidden"
              onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
            />
            <input
              type="file"
              ref={cameraInputRef}
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={(e) => handleFileChange(e.target.files?.[0] || null)}
            />

            {!selectedFile && !existingAadhaarKey && !existingAadhaarUrl ? (
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-stone-300 bg-stone-50/80 px-3 py-2.5 text-xs font-medium text-stone-700 hover:bg-stone-100 hover:border-stone-400 transition"
                >
                  <Upload size={14} className="text-stone-500" />
                  <span>Upload Document</span>
                </button>

                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-stone-300 bg-stone-50/80 px-3 py-2.5 text-xs font-medium text-stone-700 hover:bg-stone-100 hover:border-stone-400 transition"
                >
                  <Camera size={14} className="text-stone-500" />
                  <span>Take Photo</span>
                </button>
              </div>
            ) : (
              <div className="flex items-center justify-between rounded-lg border border-stone-200 bg-stone-50 p-2.5">
                <div className="flex items-center gap-2.5 min-w-0">
                  {filePreview ? (
                    <img
                      src={filePreview}
                      alt="Aadhaar Preview"
                      className="h-10 w-10 rounded object-cover border border-stone-200 shrink-0"
                    />
                  ) : existingAadhaarUrl ? (
                    <a
                      href={existingAadhaarUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="h-10 w-10 rounded bg-stone-200 flex items-center justify-center shrink-0 text-stone-600 hover:bg-stone-300 transition"
                      title="View Document"
                    >
                      <FileText size={18} />
                    </a>
                  ) : (
                    <div className="h-10 w-10 rounded bg-stone-200 flex items-center justify-center shrink-0 text-stone-600">
                      <FileText size={18} />
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-stone-900 truncate">
                      {selectedFile
                        ? selectedFile.name
                        : existingAadhaarKey
                          ? existingAadhaarKey.split("/").pop()
                          : "Aadhaar Document on File"}
                    </p>
                    <p className="text-[10px] text-stone-400">
                      {selectedFile
                        ? `${(selectedFile.size / 1024).toFixed(0)} KB`
                        : "Uploaded Document"}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="p-1 text-xs text-stone-500 hover:text-stone-900"
                    title="Replace document"
                  >
                    Replace
                  </button>
                  <button
                    type="button"
                    onClick={removeSelectedFile}
                    className="p-1 text-rose-600 hover:text-rose-700"
                    title="Remove document"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              </div>
            )}
            <p className="mt-1 text-[11px] text-stone-400">
              Supported formats: JPG, PNG, PDF (max 10MB).
            </p>
          </div>

            {/* Row 4: Assigned Project(s) Dropdown */}
            {status === "ACTIVE" ? (
              <ProjectMultiSelectDropdown
                availableProjects={availableProjects}
                selectedProjectIds={projectIds}
                onChange={setProjectIds}
                required
              />
            ) : (
              <div className="rounded-md border border-stone-200 bg-stone-50 px-3 py-2 text-xs text-stone-600">
                Activate this labourer before changing project assignments.
              </div>
            )}

            <div className="mt-5 flex justify-end gap-3 pt-3 border-t border-stone-200">
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleStatusChange()}
                className={`mr-auto h-9 rounded-md border bg-white px-3 text-xs font-semibold disabled:opacity-50 ${status === "ACTIVE"
                  ? "border-red-500 text-red-600 hover:bg-red-50"
                  : "border-emerald-600 text-emerald-700 hover:bg-emerald-50"}`}
              >
                {status === "ACTIVE" ? "Deactivate" : "Activate"}
              </button>
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? "Saving…" : "Save Changes"}
              </Button>
            </div>
        </form>
      )}
    </Dialog>
  );
}
