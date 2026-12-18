import { useAuth } from "../auth";
import {
  Camera,
  FileText,
  Trash2,
  Upload,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { formatInr } from "@tavattam/shared";
import { Button, Dialog, ErrorNotice, Input } from "./ui";
import { api } from "../lib/api";
import {
  ProjectMultiSelectDropdown,
  type ProjectOptionItem,
} from "./ProjectMultiSelectDropdown";
import { LabourRoleSelect } from "./LabourRoleSelect";

interface ProjectOption extends ProjectOptionItem { }

interface CreateLabourModalProps {
  open: boolean;
  preselectedProjectId?: string;
  availableProjects: ProjectOption[];
  onClose: () => void;
  onSuccess: () => void | Promise<void>;
}

export function CreateLabourModal({
  open,
  preselectedProjectId,
  availableProjects,
  onClose,
  onSuccess,
}: CreateLabourModalProps) {
  const { plan } = useAuth();
  const isStandard = plan?.name === "STANDARD";
  const [overtimePercentage, setOvertimePercentage] = useState("100");
  const [name, setName] = useState("");
  const [age, setAge] = useState("");
  const [phone, setPhone] = useState("");
  const [wageRupees, setWageRupees] = useState("");
  const [roleId, setRoleId] = useState("");
  const [projectIds, setProjectIds] = useState<string[]>([]);

  const [labourType, setLabourType] = useState<"TEMPORARY" | "PERMANENT">("TEMPORARY");
  const [status, setStatus] = useState<"ACTIVE" | "INACTIVE">("ACTIVE");

  // Aadhaar Document Upload
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [filePreview, setFilePreview] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);

  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Existing worker conflict modal
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const [conflictData, setConflictData] = useState<{
    message: string;
    existingLabour: any;
    targetProjectIds: string[];
  } | null>(null);

  // Initialize or reset form when modal opens
  useEffect(() => {
    if (!open) return;
    setName("");
    setAge("");
    setPhone("");
    setWageRupees("");
    setRoleId("");
    setLabourType("TEMPORARY");
    setStatus("ACTIVE");
    setOvertimePercentage("100");
    setSelectedFile(null);
    setFilePreview(null);
    setError("");

    if (preselectedProjectId && preselectedProjectId !== "ALL") {
      setProjectIds([preselectedProjectId]);
    } else {
      setProjectIds([]);
    }
  }, [open, preselectedProjectId]);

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

    if (!roleId) {
      setError("Please select a role for this labourer.");
      return;
    }

    setSubmitting(true);
    try {
      let aadhaarPhotoKey: string | null = null;
      let aadhaarPhotoUrl: string | null = null;

      // Upload document if provided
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

      await api("/labours", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          age: age ? parseInt(age, 10) : null,
          phoneNumber: phone.trim(),
          labourType: isStandard ? labourType : "TEMPORARY",
          status: isStandard ? status : "ACTIVE",
          dailyWagePaise: Math.round(wageNum * 100),
          overtimePercentage: isStandard ? Number(overtimePercentage) : 100,
          roleId,
          projectIds: isStandard && status === "INACTIVE" ? [] : projectIds,
          aadhaarPhotoKey,
          aadhaarPhotoUrl,
        }),
      });

      await onSuccess();
      onClose();
    } catch (err: any) {
      if (err.code === "LABOUR_EXISTS_UNASSIGNED") {
        const existingLabour = err.details?.existingLabour || err.existingLabour;
        setConflictData({
          message: err.message || "An existing profile was found with this phone number.",
          existingLabour,
          targetProjectIds: projectIds,
        });
        setConflictModalOpen(true);
      } else {
        setError(err.message || "Failed to create labour profile");
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmAssignConflict = async () => {
    if (!conflictData?.existingLabour?.id) return;
    setSubmitting(true);
    try {
      for (const pid of conflictData.targetProjectIds) {
        await api(`/labours/${conflictData.existingLabour.id}/assign-project`, {
          method: "POST",
          body: JSON.stringify({ projectId: pid }),
        });
      }
      setConflictModalOpen(false);
      setConflictData(null);
      await onSuccess();
      onClose();
    } catch (err: any) {
      setError(err.message || "Failed to assign existing worker");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <Dialog open={open} title="Add New Labourer" onClose={onClose}>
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
          <div>
            <label className="block text-xs font-semibold text-stone-700 mb-1">
              Role *
            </label>
            <LabourRoleSelect
              value={roleId}
              onChange={(id) => {
                setRoleId(id);
                if (error) setError("");
              }}
              required
            />
          </div>

          {isStandard && <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs font-semibold text-stone-700">Labour Type
              <select value={labourType} onChange={event => setLabourType(event.target.value as typeof labourType)}
                className="mt-1 h-10 w-full rounded-md border border-stone-300 bg-white px-3 text-sm">
                <option value="TEMPORARY">Temporary</option><option value="PERMANENT">Permanent</option>
              </select>
            </label>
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

            {!selectedFile ? (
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
                  ) : (
                    <div className="h-10 w-10 rounded bg-stone-200 flex items-center justify-center shrink-0 text-stone-600">
                      <FileText size={18} />
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-stone-900 truncate">
                      {selectedFile.name}
                    </p>
                    <p className="text-[10px] text-stone-400">
                      {(selectedFile.size / 1024).toFixed(0)} KB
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
            <ProjectMultiSelectDropdown
              availableProjects={availableProjects}
              selectedProjectIds={projectIds}
              onChange={setProjectIds}
              required
            />

            <div className="mt-5 flex justify-end gap-3 pt-3 border-t border-stone-200">
              <Button type="button" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? "Adding…" : "Add Labourer"}
              </Button>
            </div>
        </form>
      </Dialog>

      {/* Duplicate / Existing Labour modal */}
      <Dialog
        open={conflictModalOpen}
        title="Existing Worker Profile Found"
        onClose={() => setConflictModalOpen(false)}
      >
        <div className="space-y-4">
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-md text-sm text-amber-900">
            {conflictData?.message}
          </div>

          {conflictData?.existingLabour && (
            <div className="p-3 bg-stone-50 rounded-md text-xs space-y-1 text-stone-700">
              <div>
                <strong>Name:</strong> {conflictData.existingLabour.name}
              </div>
              <div>
                <strong>Phone:</strong> {conflictData.existingLabour.phoneNumber}
              </div>
              <div>
                <strong>Daily Wage:</strong> {formatInr(conflictData.existingLabour.dailyWagePaise)}
              </div>
            </div>
          )}

          <p className="text-xs text-stone-500">
            Assigning this existing worker directly attaches them to the selected project(s)
            without duplicating records.
          </p>

          <div className="flex justify-end gap-3 pt-3 border-t border-stone-200">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setConflictModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => void handleConfirmAssignConflict()}
              disabled={submitting}
            >
              {submitting ? "Assigning…" : "Assign Existing Worker"}
            </Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
