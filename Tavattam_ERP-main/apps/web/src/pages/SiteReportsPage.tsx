import { useEffect, useState } from "react";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorNotice,
  Input,
} from "../components/ui";
import { api } from "../lib/api";
import { ConfirmDeleteDialog, DeleteButton } from "../components/ConfirmDeleteDialog";
import { useAuth } from "../auth";
import { formatDate, localIsoDate } from "../lib/dates";
import type { SupervisorProject } from "./SupervisorProjectsPage";

export function SiteReportsPage() {
  const { user } = useAuth();
  const [reportToDelete, setReportToDelete] = useState<any | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [projects, setProjects] = useState<SupervisorProject[]>([]);
  const [projectId, setProjectId] = useState("");
  const [stages, setStages] = useState<any[]>([]);
  const [reports, setReports] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<any>(null);
  const loadReports = () =>
    api<{ items: any[] }>("/site/reports").then((result) =>
      setReports(result.items),
    );

  useEffect(() => {
    Promise.all([
      api<{ items: SupervisorProject[] }>("/site/projects"),
      loadReports(),
    ])
      .then(([result]) => {
        setProjects(result.items);
        if (result.items[0]) setProjectId(result.items[0].id);
      })
      .catch((cause) => setError(cause.message));
  }, []);
  useEffect(() => {
    if (projectId)
      api<any>(`/site/stages/${projectId}`)
        .then((result) => setStages(result.stages))
        .catch((cause) => setError(cause.message));
  }, [projectId]);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const files = form
      .getAll("photos")
      .filter(
        (value): value is File => value instanceof File && value.size > 0,
      );
    const submitter = (event.nativeEvent as SubmitEvent)
      .submitter as HTMLButtonElement | null;
    const wantsSubmit = submitter?.value !== "DRAFT";
    const payload = {
      projectId,
      projectStageId: form.get("projectStageId") || null,
      reportDate: form.get("reportDate"),
      workCompleted: form.get("workCompleted"),
      workInProgress: form.get("workInProgress"),
      labourCount: Number(form.get("labourCount") || 0),
      workforceSummary: form.get("workforceSummary") || "",
      materialsNotes: form.get("materialsNotes") || "",
      equipmentNotes: form.get("equipmentNotes") || "",
      issuesDelays: form.get("issuesDelays") || "",
      nextDayPlan: form.get("nextDayPlan"),
      status:
        files.length && wantsSubmit
          ? "DRAFT"
          : wantsSubmit
            ? "SUBMITTED"
            : "DRAFT",
      supersedesReportId: editing?.status === "RETURNED" ? editing.id : null,
    };
    try {
      const created =
        editing?.status === "DRAFT"
          ? { id: editing.id }
          : await api<{ id: string }>("/site/reports", {
              method: "POST",
              body: JSON.stringify(payload),
            });
      if (files.length) {
        const upload = new FormData();
        files.forEach((file) => upload.append("photos", file));
        await api(`/site/reports/${created.id}/photos`, {
          method: "POST",
          body: upload,
        });
      }
      if (editing?.status === "DRAFT" || (files.length && wantsSubmit))
        await api(`/site/reports/${created.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            ...payload,
            status: wantsSubmit ? "SUBMITTED" : "DRAFT",
          }),
        });
      setMessage(
        wantsSubmit
          ? "Daily report submitted to the Civil Engineer."
          : "Daily report saved as a draft.",
      );
      event.currentTarget.reset();
      setEditing(null);
      await loadReports();
    } catch (cause: any) {
      setError(cause.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold text-stone-950 text-balance">
          Site Reports
        </h1>
      </header>
      {error && <ErrorNotice message={error} />}
      {message && (
        <div
          role="status"
          className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800"
        >
          {message}
        </div>
      )}
      <Card className="p-5">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-semibold">
            {editing
              ? editing.status === "DRAFT"
                ? "Edit Draft Report"
                : "Correct Returned Report"
              : "Daily Site Update"}
          </h2>
          {editing && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => setEditing(null)}
            >
              Cancel Editing
            </Button>
          )}
        </div>
        <form
          key={editing?.id ?? "new"}
          onSubmit={submit}
          className="mt-4 grid gap-4 md:grid-cols-2"
        >
          <Field label="Assigned Project">
            <select
              name="projectId"
              className="field bg-white"
              value={projectId}
              onChange={(event) => setProjectId(event.target.value)}
              disabled={Boolean(editing)}
              required
            >
              {projects.map((project) => (
                <option value={project.id} key={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Report Date">
            <Input
              name="reportDate"
              type="date"
              defaultValue={editing?.reportDate ?? localIsoDate()}
              max={localIsoDate()}
              required
            />
          </Field>
          <Field label="Current Stage (optional)">
            <select
              name="projectStageId"
              className="field bg-white"
              defaultValue={editing?.projectStageId ?? ""}
            >
              <option value="">Not linked</option>
              {stages.map((stage) => (
                <option value={stage.id} key={stage.id}>
                  {stage.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Number of Labourers">
            <Input
              name="labourCount"
              type="number"
              min={0}
              max={100000}
              defaultValue={editing?.labourCount ?? 0}
              required
            />
          </Field>
          <Area
            label="Work Completed Today"
            name="workCompleted"
            defaultValue={editing?.workCompleted}
            required
          />
          <Area
            label="Work in Progress"
            name="workInProgress"
            defaultValue={editing?.workInProgress}
            required
          />
          <Area
            label="Workforce Summary"
            name="workforceSummary"
            defaultValue={editing?.workforceSummary}
          />
          <Area
            label="Materials Received or Used"
            name="materialsNotes"
            defaultValue={editing?.materialsNotes}
          />
          <Area
            label="Equipment Used"
            name="equipmentNotes"
            defaultValue={editing?.equipmentNotes}
          />
          <Area
            label="Issues or Delays"
            name="issuesDelays"
            defaultValue={editing?.issuesDelays}
          />
          <Area
            label="Next-Day Work Plan"
            name="nextDayPlan"
            defaultValue={editing?.nextDayPlan}
            required
          />
          <Field label="Site Progress Photos (optional)">
            <Input
              name="photos"
              type="file"
              accept="image/*,.heic,.heif,.bmp,.tif,.tiff"
              multiple
              className="h-auto py-2"
            />
          </Field>
          <div className="flex flex-wrap gap-3 md:col-span-2">
            <Button
              type="submit"
              name="intent"
              value="SUBMITTED"
              disabled={saving}
            >
              {saving ? "Saving…" : "Submit Daily Report"}
            </Button>
            <Button
              type="submit"
              name="intent"
              value="DRAFT"
              variant="secondary"
              disabled={saving}
            >
              Save Draft
            </Button>
          </div>
        </form>
      </Card>
      <Card>
        <div className="border-b border-stone-200 p-5">
          <h2 className="font-semibold">My Site Reports</h2>
        </div>
        {reports.length ? (
          <div className="divide-y divide-stone-200">
            {reports.map((report) => (
              <article key={report.id} className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h3 className="font-medium">{report.projectName}</h3>
                    <p className="mt-1 text-xs text-stone-500">
                      {formatDate(report.reportDate)}
                      {report.stageName ? ` · ${report.stageName}` : ""}
                    </p>
                  </div>
                  <Badge value={report.status} />
                </div>
                <div className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                  <Summary label="Completed" value={report.workCompleted} />
                  <Summary label="In Progress" value={report.workInProgress} />
                  {report.issuesDelays && (
                    <Summary
                      label="Issues / Delays"
                      value={report.issuesDelays}
                    />
                  )}
                  <Summary label="Next Plan" value={report.nextDayPlan} />
                </div>
                {(report.reviewComments || report.returnReason) && (
                  <p className="mt-3 rounded-md bg-stone-50 p-3 text-sm">
                    <span className="font-medium">Civil Engineer:</span>{" "}
                    {report.returnReason || report.reviewComments}
                  </p>
                )}
                <div className="mt-3 flex items-center gap-2">
                  {["DRAFT", "RETURNED"].includes(report.status) && (
                    <Button
                      variant="secondary"
                      onClick={() => {
                        setProjectId(report.projectId);
                        setEditing(report);
                        window.scrollTo({ top: 0, behavior: "smooth" });
                      }}
                    >
                      {report.status === "DRAFT"
                        ? "Edit Draft"
                        : "Correct & Resubmit"}
                    </Button>
                  )}
                  {user?.role === "SUPER_ADMIN" && (
                    <DeleteButton
                      onClick={() => {
                        setDeleteError(null);
                        setReportToDelete(report);
                      }}
                      title="Delete site report"
                    />
                  )}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <EmptyState title="No site reports found" />
        )}
      </Card>
      {/* Delete Site Report Confirmation */}
      <ConfirmDeleteDialog
        open={Boolean(reportToDelete)}
        recordName={reportToDelete ? `Report ${formatDate(reportToDelete.reportDate)} - ${reportToDelete.projectName}` : ""}
        recordType="site report"
        error={deleteError}
        loading={isDeleting}
        onConfirm={async () => {
          if (!reportToDelete) return;
          setIsDeleting(true);
          setDeleteError(null);
          try {
            await api(`/site/reports/${reportToDelete.id}`, { method: "DELETE" });
            setReports((prev) => prev.filter((r) => r.id !== reportToDelete.id));
            setReportToDelete(null);
          } catch (err: any) {
            setDeleteError(err.message || "Failed to delete site report");
          } finally {
            setIsDeleting(false);
          }
        }}
        onClose={() => {
          setReportToDelete(null);
          setDeleteError(null);
        }}
      />
    </section>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block text-sm font-medium text-stone-700">
      {label}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}
function Area({
  label,
  name,
  defaultValue,
  required = false,
}: {
  label: string;
  name: string;
  defaultValue?: string;
  required?: boolean;
}) {
  return (
    <Field label={label}>
      <textarea
        name={name}
        defaultValue={defaultValue}
        required={required}
        maxLength={4000}
        className="field min-h-24 resize-y"
      />
    </Field>
  );
}
function Summary({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs font-medium text-stone-500">{label}</p>
      <p className="mt-1 break-words text-stone-800">{value}</p>
    </div>
  );
}
