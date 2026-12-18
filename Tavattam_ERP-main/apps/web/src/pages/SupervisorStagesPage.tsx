import { Check, Circle, Clock3, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  ErrorNotice,
  Input,
} from "../components/ui";
import { api, API_URL } from "../lib/api";
import { formatDate, formatDateTime, localIsoDate } from "../lib/dates";
import type { SupervisorProject } from "./SupervisorProjectsPage";

export function SupervisorStagesPage() {
  const [projects, setProjects] = useState<SupervisorProject[]>([]),
    [projectId, setProjectId] = useState(""),
    [data, setData] = useState<any>(null),
    [error, setError] = useState(""),
    [dialog, setDialog] = useState(false),
    [saving, setSaving] = useState(false);
  const active = useMemo(
    () => data?.stages?.find((x: any) => x.status === "ACTIVE"),
    [data],
  );
  const activeSub = useMemo(
    () => active?.subStages?.find((x: any) => x.status === "ACTIVE"),
    [active],
  );
  const load = async (id: string) => {
    setError("");
    try {
      setData(await api(`/site/stages/${id}`));
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => {
    api<{ items: SupervisorProject[] }>("/site/projects")
      .then((x) => {
        setProjects(x.items);
        if (x.items[0]) setProjectId(x.items[0].id);
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (projectId) void load(projectId);
  }, [projectId]);
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!active) return;
    setSaving(true);
    setError("");
    const form = new FormData(e.currentTarget);
    form.set("idempotencyKey", crypto.randomUUID());
    try {
      await api(`/site/stages/${projectId}/${active.id}/submissions`, {
        method: "POST",
        body: form,
      });
      setDialog(false);
      await load(projectId);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold text-stone-950 text-balance">
          Project Stages
        </h1>
      </header>
      {error && <ErrorNotice message={error} />}
      <label className="block max-w-xl text-sm font-medium text-stone-700">
        Assigned Project
        <select
          className="field mt-1 bg-white"
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      {!projects.length ? (
        <Card>
          <EmptyState title="No assigned projects" />
        </Card>
      ) : (
        data && (
          <>
            <Card className="p-5">
              <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                <div>
                  <p className="text-xs text-stone-500">Current Active Stage</p>
                  <h2 className="mt-1 text-lg font-semibold">
                    {active ? (
                      <>
                        {active.name}
                        {activeSub && (
                          <span className="ml-2 text-sm font-normal text-stone-600">
                            ({activeSub.sequence}. {activeSub.nameSnapshot || activeSub.name})
                          </span>
                        )}
                      </>
                    ) : (
                      "No active stage"
                    )}
                  </h2>
                </div>
                {active && active.displayStatus !== "AWAITING_APPROVAL" && (
                  <Button onClick={() => setDialog(true)}>
                    {activeSub
                      ? `Submit ${activeSub.nameSnapshot || activeSub.name}`
                      : "Submit for Completion"}
                  </Button>
                )}
              </div>
              <div className="mt-5">
                <div className="mb-2 flex justify-between text-xs text-stone-600">
                  <span>Overall Stage Progress</span>
                  <span className="tabular-nums">{data.progressPercent}%</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-stone-200">
                  <div
                    className="h-full bg-[#9a7b45]"
                    style={{ width: `${data.progressPercent}%` }}
                  />
                </div>
              </div>
            </Card>
            <Card>
              <div className="border-b border-stone-200 p-5">
                <h2 className="font-semibold">Ordered Stages</h2>
              </div>
              <ol className="divide-y divide-stone-200">
                {data.stages.map((s: any) => (
                  <li key={s.id} className="flex gap-4 p-4 sm:p-5">
                    <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-stone-100">
                      {s.displayStatus === "COMPLETED" ? (
                        <Check size={17} />
                      ) : s.displayStatus === "RETURNED" ? (
                        <RotateCcw size={16} />
                      ) : s.displayStatus === "AWAITING_APPROVAL" ? (
                        <Clock3 size={16} />
                      ) : (
                        <Circle size={14} />
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-medium text-stone-950">
                          {s.sequence}. {s.name}
                        </h3>
                        <Badge value={s.displayStatus} />
                      </div>
                      {s.description && (
                        <p className="mt-1 text-sm text-stone-600">
                          {s.description}
                        </p>
                      )}
                      {s.subStages && s.subStages.length > 0 && (
                        <div className="mt-3 space-y-1.5 border-l-2 border-stone-200 pl-3">
                          {s.subStages.map((sub: any) => (
                            <div
                              key={sub.id}
                              className="flex items-center justify-between gap-2 text-xs"
                            >
                              <span className="text-stone-700">
                                {sub.sequence}. {sub.nameSnapshot || sub.name}
                              </span>
                              <Badge value={sub.displayStatus || sub.status} />
                            </div>
                          ))}
                        </div>
                      )}
                      {s.completedAt && (
                        <p className="mt-2 text-xs text-stone-500">
                          Completed {formatDate(s.completedAt)}
                        </p>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </Card>
            <Card>
              <div className="border-b border-stone-200 p-5">
                <h2 className="font-semibold">Completion & Approval History</h2>
              </div>
              {data.history.length ? (
                <div className="divide-y divide-stone-200">
                  {data.history.map((h: any) => (
                    <article className="p-5" key={h.id}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-medium">
                          {h.stageName}
                          {h.subStageName ? ` → ${h.subStageName}` : ""}
                        </h3>
                        <Badge value={h.status} />
                      </div>
                      <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
                        <Info label="Submitted By" value={h.submittedBy} />
                        <Info
                          label="Submitted At"
                          value={formatDateTime(h.submittedAt)}
                        />
                        <Info
                          label="Actual Completion"
                          value={formatDate(h.actualCompletionDate)}
                        />
                        <Info
                          label="Reviewed By"
                          value={h.reviewedBy || "Pending"}
                        />
                        <Info label="Remarks" value={h.remarks} />
                        {h.returnReason && (
                          <Info label="Return Reason" value={h.returnReason} />
                        )}
                      </dl>
                      {data.evidence.filter((e: any) => e.submissionId === h.id)
                        .length > 0 && (
                        <div className="mt-3 flex flex-wrap gap-2">
                          {data.evidence
                            .filter((e: any) => e.submissionId === h.id)
                            .map((e: any) => (
                              <a
                                key={e.id}
                                href={`${API_URL}/api/site/stage-evidence/${e.id}`}
                                target="_blank"
                                rel="noreferrer"
                                className="rounded-md border border-stone-300 px-3 py-2 text-xs font-medium hover:bg-stone-50"
                              >
                                {e.fileName}
                              </a>
                            ))}
                        </div>
                      )}
                    </article>
                  ))}
                </div>
              ) : (
                <EmptyState title="No submission history" />
              )}
            </Card>
          </>
        )
      )}
      <Dialog
        open={dialog}
        onClose={() => setDialog(false)}
        title="Submit Stage Completion"
      >
        <form className="space-y-4" onSubmit={submit}>
          <div className="grid gap-3 rounded-md bg-stone-50 p-4 text-sm sm:grid-cols-2">
            <Info label="Project" value={data?.project?.name} />
            <Info label="Stage" value={active?.name} />
            {activeSub && (
              <Info
                label="Sub-Stage"
                value={`${activeSub.sequence}. ${activeSub.nameSnapshot || activeSub.name}`}
              />
            )}
          </div>
          {activeSub && (
            <input type="hidden" name="subStageId" value={activeSub.id} />
          )}
          <label className="block text-sm font-medium">
            Actual Work-Completion Date
            <Input
              name="actualCompletionDate"
              type="date"
              required
              max={localIsoDate()}
              defaultValue={localIsoDate()}
              className="mt-1"
            />
          </label>
          <label className="block text-sm font-medium">
            Completion Remarks
            <textarea
              name="remarks"
              className="field mt-1 min-h-28 resize-y"
              required
              minLength={2}
              maxLength={4000}
            />
          </label>
          <label className="block text-sm font-medium">
            Progress Photos{" "}
            <span className="font-normal text-stone-500">(optional)</span>
            <Input
              name="evidence"
              type="file"
              accept="image/*,.heic,.heif,.bmp,.tif,.tiff"
              multiple
              className="mt-1 h-auto py-2"
            />
          </label>
          <div className="flex justify-end gap-3">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setDialog(false)}
            >
              Cancel
            </Button>
            <Button disabled={saving}>
              {saving ? "Submitting…" : "Submit for Approval"}
            </Button>
          </div>
        </form>
      </Dialog>
    </section>
  );
}
function Info({ label, value }: { label: string; value: any }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-stone-500">{label}</dt>
      <dd className="mt-1 break-words text-stone-900">
        {value || "Not available"}
      </dd>
    </div>
  );
}
