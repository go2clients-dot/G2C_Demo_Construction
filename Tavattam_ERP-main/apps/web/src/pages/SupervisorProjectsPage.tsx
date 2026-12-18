import { ArrowLeft, CalendarDays, HardHat, MapPin } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Badge, Card, EmptyState, ErrorNotice } from "../components/ui";
import { api, API_URL } from "../lib/api";
import { formatDate } from "../lib/dates";

export interface SupervisorProject {
  id: string;
  projectCode: string;
  name: string;
  projectType: string;
  siteLocation: string;
  workDescription: string;
  plannedStartDate: string | null;
  plannedCompletionDate: string | null;
  currentStage: string | null;
  currentStageId: string | null;
  progressPercent: number;
  civilEngineer: string | null;
  civilEngineerContact: string | null;
  operationalStatus: string;
  siteInstructions: string;
  approvedScope: string;
}

export function SupervisorProjectsPage() {
  const [items, setItems] = useState<SupervisorProject[]>([]),
    [error, setError] = useState("");
  useEffect(() => {
    api<{ items: SupervisorProject[] }>("/site/projects")
      .then((x) => setItems(x.items))
      .catch((e) => setError(e.message));
  }, []);
  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold text-stone-950 text-balance">
          My Projects
        </h1>
      </header>
      {error && <ErrorNotice message={error} />}{" "}
      {!error && !items.length ? (
        <Card>
          <EmptyState title="No active project assignments" />
        </Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-2">
          {items.map((project) => (
            <Card key={project.id} className="overflow-hidden">
              <div className="border-b border-stone-200 p-5">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <h2 className="truncate text-lg font-semibold text-stone-950">
                      {project.name}
                    </h2>
                  </div>
                  <Badge value={project.operationalStatus} />
                </div>
                <p className="mt-3 line-clamp-2 text-sm text-stone-600">
                  {project.workDescription || "No work description provided."}
                </p>
              </div>
              <div className="grid gap-3 p-5 text-sm sm:grid-cols-2">
                <p className="flex gap-2 text-stone-600">
                  <MapPin className="mt-0.5 shrink-0" size={16} />
                  <span className="break-words">{project.siteLocation}</span>
                </p>
                <p className="flex gap-2 text-stone-600">
                  <HardHat className="mt-0.5 shrink-0" size={16} />
                  <span>
                    {project.civilEngineer || "Civil Engineer not assigned"}
                  </span>
                </p>
                <p className="flex gap-2 text-stone-600">
                  <CalendarDays className="mt-0.5 shrink-0" size={16} />
                  <span>
                    {formatDate(project.plannedStartDate)} –{" "}
                    {formatDate(project.plannedCompletionDate)}
                  </span>
                </p>
                <p className="text-stone-600">
                  <span className="font-medium text-stone-900">
                    Current Stage:
                  </span>{" "}
                  {project.currentStage || "Not active"}
                </p>
              </div>
              <div className="border-t border-stone-200 p-5">
                <div className="mb-2 flex justify-between text-xs text-stone-600">
                  <span>Construction Progress</span>
                  <span className="tabular-nums">
                    {project.progressPercent}%
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-stone-200">
                  <div
                    className="h-full bg-[#9a7b45]"
                    style={{ width: `${project.progressPercent}%` }}
                  />
                </div>
                <Link
                  to={`/my-projects/${project.id}`}
                  className="mt-4 inline-flex h-10 items-center rounded-md border border-stone-300 px-4 text-sm font-medium text-stone-800 hover:bg-stone-50 focus-visible:ring-2 focus-visible:ring-stone-900"
                >
                  View Basic Details
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}
    </section>
  );
}

export function SupervisorProjectDetailsPage() {
  const { projectId = "" } = useParams(),
    [data, setData] = useState<any>(null),
    [error, setError] = useState("");
  useEffect(() => {
    api(`/site/projects/${projectId}`)
      .then(setData)
      .catch((e) => setError(e.message));
  }, [projectId]);
  if (error) return <ErrorNotice message={error} />;
  if (!data) return <p className="text-sm text-stone-500">Loading…</p>;
  const p = data.project;
  return (
    <section className="space-y-5">
      <Link
        to="/my-projects"
        className="inline-flex items-center gap-2 text-sm font-medium text-stone-600 hover:text-stone-950"
      >
        <ArrowLeft size={16} />
        Back to My Projects
      </Link>
      <header>
        <h1 className="text-2xl font-semibold text-stone-950 text-balance">
          {p.name}
        </h1>
      </header>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <h2 className="font-semibold text-stone-950">Site & Scope</h2>
          <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
            <Detail label="Site Address" value={p.siteAddress} />
            <Detail label="Project Type" value={p.projectType} />
            <Detail label="Work Description" value={p.workDescription} />
            <Detail label="Approved Scope" value={p.approvedScope} />
            <Detail label="Site Instructions" value={p.siteInstructions} />
          </dl>
        </Card>
        <Card className="p-5">
          <h2 className="font-semibold text-stone-950">Schedule & Contact</h2>
          <dl className="mt-4 space-y-4 text-sm">
            <Detail
              label="Planned Start"
              value={formatDate(p.plannedStartDate)}
            />
            <Detail
              label="Planned Completion"
              value={formatDate(p.plannedCompletionDate)}
            />
            <Detail label="Civil Engineer" value={p.civilEngineer} />
            <Detail
              label="Civil Engineer Contact"
              value={p.civilEngineerContact}
            />
            <Detail label="Site Contact" value={p.siteContactName} />
            <Detail label="Site Contact Number" value={p.siteContactNumber} />
          </dl>
        </Card>
      </div>
      <Card>
        <div className="border-b border-stone-200 p-5">
          <h2 className="font-semibold text-stone-950">
            Approved Construction Drawings
          </h2>
        </div>
        {data.drawings.length ? (
          <div className="divide-y divide-stone-200">
            {data.drawings.map((d: any) => (
              <div
                key={d.id}
                className="flex items-center justify-between gap-4 p-4"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{d.title}</p>
                  <p className="text-xs text-stone-500">
                    Version {d.currentVersion}
                  </p>
                </div>
                <a
                  href={`${API_URL}/api/projects/${projectId}/documents/${d.id}/download`}
                  className="text-sm font-medium text-[#765c31] hover:underline"
                >
                  Download
                </a>
              </div>
            ))}
          </div>
        ) : (
          <EmptyState title="No approved drawings" />
        )}
      </Card>
    </section>
  );
}
function Detail({ label, value }: { label: string; value?: string | null }) {
  return (
    <div>
      <dt className="text-xs font-medium text-stone-500">{label}</dt>
      <dd className="mt-1 break-words text-stone-900">
        {value || "Not provided"}
      </dd>
    </div>
  );
}
