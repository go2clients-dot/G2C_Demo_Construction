import { ArrowLeft, Building2, Calendar, ChevronDown, ChevronLeft, ChevronRight, Download, Eye, FileText, Folder, Grid3X3, Maximize2, Plus, Receipt, RefreshCw, Search, Upload, User, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../auth";
import { Button, Dialog, Dropdown, ErrorNotice, Input } from "../components/ui";
import { API_URL, api } from "../lib/api";
import { PeriodFilter, type PeriodFilterValue } from "../components/PeriodFilter";
import { TaskDateRangeControls } from "../components/TaskDateRangeControls";
import { getKolkataTodayIso, formatCurrencyInr } from "@tavattam/shared";

interface GalleryImage {
  id: string;
  stageId: string;
  stageName: string;
  departmentName?: string;
  stageSequence: number;
  taskTitle: string;
  fileName: string;
  contentType?: string;
  uploadedAt: string;
  uploadedByName: string;
  url: string;
  projectId?: string;
  projectName?: string;
}

interface StageInfo {
  id: string;
  name: string;
  sequence: number;
  status: string;
  departmentName?: string;
}

interface GalleryResponse {
  projectId: string;
  projectName: string;
  projectCode: string;
  stages: StageInfo[];
  images: GalleryImage[];
  totalCount: number;
}

type GalleryProject = { id: string; name: string; status: string; capabilities?: Record<string, boolean> };
type ReceiptItem = {
  sourceType: string;
  sourceId: string;
  projectId: string | null;
  projectName: string;
  transactionType: string;
  amountPaise: number;
  date: string;
  fileName: string;
  contentType: string;
  viewUrl: string;
  downloadUrl: string;
};

const receiptTypeOptions = [
  { value: "CLIENT_PAYMENT", label: "Client Payment" },
  { value: "EXPENSE", label: "Expense" },
  { value: "LABOUR_PAYMENT", label: "Labour Payment" },
  { value: "VENDOR_PAYMENT", label: "Vendor Settlement" },
  { value: "REIMBURSEMENT_PAYMENT", label: "Reimbursement" },
  { value: "REIMBURSEMENT_CLAIM", label: "Expense Claim" },
  { value: "PAYMENT_PROOF", label: "Payment Proof" },
];

function formatDate(value: string) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function isImageReceipt(item: Pick<ReceiptItem, "contentType" | "fileName">) {
  return item.contentType.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(item.fileName);
}

function isImageAttachment(item: Pick<GalleryImage, "contentType" | "fileName">) {
  return Boolean(item.contentType?.startsWith("image/")) || /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(item.fileName || "");
}

function isPdfAttachment(item: Pick<GalleryImage, "contentType" | "fileName">) {
  return item.contentType === "application/pdf" || /\.pdf$/i.test(item.fileName || "");
}

function photoTitle(image: GalleryImage) {
  return image.taskTitle && image.taskTitle !== "Site Progress Photo" && image.taskTitle !== "Progress Record"
    ? image.taskTitle
    : image.fileName || "Photo";
}

type GalleryDateGroup = { key: string; label: string; timestamp: number; images: GalleryImage[] };
type GalleryStageGroup = { key: string; name: string; sequence: number; images: GalleryImage[]; dates: GalleryDateGroup[] };
type GalleryDepartmentGroup = { key: string; name: string; images: GalleryImage[]; stages: GalleryStageGroup[] };

function galleryDate(image: GalleryImage) {
  const date = new Date(image.uploadedAt);
  if (Number.isNaN(date.getTime())) return { key: "unknown", label: "Date Unavailable", timestamp: 0 };
  // Local date parts intentionally use the application's/browser's configured timezone.
  const parts = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((item) => item.type === type)?.value || "";
  return {
    key: `${part("year")}-${part("month")}-${part("day")}`,
    label: date.toLocaleDateString("en-IN", { day: "2-digit", month: "long", year: "numeric" }),
    timestamp: new Date(Number(part("year")), Number(part("month")) - 1, Number(part("day"))).getTime(),
  };
}

function groupProjectImages(images: GalleryImage[]): GalleryDepartmentGroup[] {
  const departments = new Map<string, { name: string; images: GalleryImage[]; stages: Map<string, { name: string; sequence: number; images: GalleryImage[] }> }>();
  for (const image of images) {
    const departmentName = image.departmentName?.trim() || "Unassigned Department";
    const departmentKey = image.departmentName?.trim() ? `department:${departmentName}` : "department:unassigned";
    const department = departments.get(departmentKey) || {
      name: departmentName,
      images: [] as GalleryImage[],
      stages: new Map<string, { name: string; sequence: number; images: GalleryImage[] }>(),
    };
    department.images.push(image);
    const stageName = image.stageName?.trim() || "Unassigned Stage";
    const stageKey = image.stageId?.trim() ? `stage:${image.stageId}` : "stage:unassigned";
    const stage = department.stages.get(stageKey) || { name: stageName, sequence: image.stageSequence ?? Number.MAX_SAFE_INTEGER, images: [] };
    stage.images.push(image);
    department.stages.set(stageKey, stage);
    departments.set(departmentKey, department);
  }

  return Array.from(departments, ([key, department]) => ({
    key,
    name: department.name,
    images: department.images,
    stages: Array.from(department.stages, ([stageKey, stage]) => {
      const dates = new Map<string, GalleryDateGroup>();
      for (const image of stage.images) {
        const date = galleryDate(image);
        const group = dates.get(date.key) || { ...date, images: [] };
        group.images.push(image);
        dates.set(date.key, group);
      }
      return { key: stageKey, ...stage, dates: Array.from(dates.values()).sort((a, b) => b.timestamp - a.timestamp) };
    }).sort((a, b) => a.sequence - b.sequence || a.name.localeCompare(b.name)),
  })).sort((a, b) => a.name.localeCompare(b.name));
}

export function GalleryPage() {
  const [projects, setProjects] = useState<GalleryProject[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const accessible = new Map<string, GalleryProject>();
        const firstPage = await api<{ items: GalleryProject[]; totalPages: number }>("/projects?page=1&pageSize=100");
        if (!active) return;
        const totalPages = Math.max(1, firstPage.totalPages || 1);
        const results = [firstPage];

        // The page count is known after the first response. Fetch the remaining
        // pages in small batches so large workspaces do not pay a full
        // sequential network round-trip for every page or overwhelm the API.
        for (let page = 2; page <= totalPages; page += 4) {
          const batch = await Promise.all(
            Array.from({ length: Math.min(4, totalPages - page + 1) }, (_, offset) =>
              api<{ items: GalleryProject[]; totalPages: number }>(`/projects?page=${page + offset}&pageSize=100`),
            ),
          );
          if (!active) return;
          results.push(...batch);
        }

        for (const result of results) {
          for (const project of result.items) {
            if (project.status !== "DRAFT" && project.capabilities?.gallery_images !== false) accessible.set(project.id, project);
          }
        }
        setProjects(Array.from(accessible.values()));
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : "Unable to load projects");
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  if (loading) return <p role="status" className="py-16 text-center text-sm text-stone-500">Loading gallery…</p>;
  if (error) return <ErrorNotice message={error} />;
  return <GalleryWorkspace projects={projects} showProjectTabs />;
}

export function ProjectGalleryPage() {
  const { projectId } = useParams<{ projectId: string }>();
  if (!projectId) return null;
  return <ProjectGalleryView projectId={projectId} showHeader />;
}

export function ProjectGalleryView({ projectId, showHeader = false }: { projectId: string; showHeader?: boolean }) {
  return <GalleryWorkspace projects={[{ id: projectId, name: "", status: "ACTIVE" }]} showHeader={showHeader} />;
}

function ReceiptGallery({ projectId, onCount }: { projectId: string; onCount: (count: number) => void }) {
  const today = getKolkataTodayIso();
  const [search, setSearch] = useState("");
  const [type, setType] = useState("");
  const [period, setPeriod] = useState<PeriodFilterValue>("THIS_MONTH");
  const [range, setRange] = useState({ startDate: today, endDate: today });
  const [items, setItems] = useState<ReceiptItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<ReceiptItem | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ preset: period });
    if (search.trim()) query.set("search", search.trim());
    if (projectId) query.set("projectId", projectId);
    if (type) query.set("type", type);
    if (period === "CUSTOM") { query.set("startDate", range.startDate); query.set("endDate", range.endDate); }
    setLoading(true); setError("");
    api<{ items: ReceiptItem[] }>(`/gallery/receipts?${query}`, { signal: controller.signal }).then(result => {
      setItems(result.items);
      onCount(result.items.length);
    }).catch(reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load receipts."); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [search, projectId, type, period, range.startDate, range.endDate, onCount]);
  return <div className="space-y-4">
    <div className="grid gap-2 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]"><div className="relative"><Search size={15} className="pointer-events-none absolute left-3 top-3 text-slate-400" /><Input aria-label="Search receipts" placeholder="Search receipts" value={search} onChange={event => setSearch(event.target.value)} className="h-10 rounded-[11px] pl-9" /></div><Dropdown ariaLabel="Receipt Type" value={type} options={[{ value: "", label: "All Receipt Types" }, ...receiptTypeOptions]} onChange={setType} /><PeriodFilter id="gallery-receipts-period" value={period} onChange={setPeriod} /></div>
    {period === "CUSTOM" && <TaskDateRangeControls idPrefix="gallery-receipts-range" fromDate={range.startDate} toDate={range.endDate} maxDate={today} todayDate={today} displayFormat="numeric" onChangeRange={(startDate, endDate) => setRange({ startDate, endDate })} />}
    {error && <ErrorNotice message={error} />}
    {loading ? <p className="py-12 text-center text-sm text-stone-500">Loading receipts…</p> : items.length === 0 ? <div className="rounded-xl border border-dashed border-stone-200 bg-stone-50/50 px-4 py-14 text-center"><Receipt className="mx-auto h-8 w-8 text-stone-300" /><p className="mt-2 text-sm font-semibold text-stone-700">No receipts found</p></div> : <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">{items.map(item => <article key={`${item.sourceType}-${item.sourceId}`} className="overflow-hidden rounded-xl border border-stone-200 bg-white shadow-[0_2px_10px_rgba(15,23,42,0.04)]"><button type="button" aria-label={`View ${item.transactionType}`} className="group relative block aspect-[16/10] w-full overflow-hidden bg-slate-100" onClick={() => setPreview(item)}>{isImageReceipt(item) ? <img src={`${API_URL}${item.viewUrl}`} alt={item.transactionType} className="h-full w-full object-cover transition group-hover:scale-[1.02]" /> : <div className="flex h-full items-center justify-center text-[#345CF4]"><FileText size={32} /></div>}<span className="absolute right-2 top-2 rounded-md bg-white/90 p-1.5 text-[#345CF4] shadow-sm"><Eye size={15} /></span></button><div className="space-y-1.5 p-3"><p className="truncate text-sm font-semibold text-stone-900">{item.transactionType}</p><div className="flex items-center justify-between gap-2"><p className="truncate text-[11px] text-stone-500">{item.projectName}</p><span className="shrink-0 text-sm font-bold tabular-nums text-stone-900">{formatCurrencyInr(item.amountPaise)}</span></div><p className="text-[11px] text-stone-500">{formatDate(item.date)}</p></div></article>)}</div>}
    {preview && <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 p-3" role="dialog" aria-modal="true" aria-label="Receipt preview" onClick={() => setPreview(null)}><div className="relative flex h-[min(88vh,760px)] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white" onClick={event => event.stopPropagation()}><div className="flex items-center justify-between border-b border-stone-200 px-4 py-3"><div className="min-w-0"><p className="truncate text-sm font-semibold text-stone-900">{preview.transactionType}</p><p className="truncate text-[11px] text-stone-500">{preview.projectName} · {formatDate(preview.date)}</p></div><div className="flex items-center gap-2"><a href={`${API_URL}${preview.downloadUrl}`} className="inline-flex h-8 items-center gap-1 rounded-lg border border-stone-200 px-2.5 text-xs font-semibold text-stone-600"><Download size={14} />Download</a><button type="button" onClick={() => setPreview(null)} className="grid h-8 w-8 place-items-center rounded-lg text-stone-500 hover:bg-stone-100"><X size={17} /></button></div></div><div className="min-h-0 flex-1 bg-slate-100 p-3">{isImageReceipt(preview) ? <img src={`${API_URL}${preview.viewUrl}`} alt={preview.transactionType} className="h-full w-full object-contain" /> : <iframe title={`${preview.transactionType} preview`} src={`${API_URL}${preview.viewUrl}`} className="h-full w-full rounded-lg border-0 bg-white" />}</div></div></div>}
  </div>;
}

function GalleryWorkspace({
  projects,
  showHeader = false,
  showProjectTabs = false,
}: {
  projects: GalleryProject[];
  showHeader?: boolean;
  showProjectTabs?: boolean;
}) {
  const { user } = useAuth();
  const isClient = user?.role === "CLIENT";
  const canViewReceipts = !isClient && Boolean(user?.modules?.some(module => ["financial_reports", "company_expenses", "money_management"].includes(module)) || user?.permissions?.some(permission => ["reports.read", "financial_reports", "company_expenses", "money_management"].includes(permission)));
  const [activeTab, setActiveTab] = useState<"photos" | "receipts">("photos");
  const [receiptCount, setReceiptCount] = useState(0);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [galleries, setGalleries] = useState<GalleryResponse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadProjectId, setUploadProjectId] = useState("");
  const [uploadStageId, setUploadStageId] = useState("");
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadDescription, setUploadDescription] = useState("");
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const loadGallery = useCallback(async () => {
    const targets = selectedProjectId ? projects.filter((project) => project.id === selectedProjectId) : projects;
    if (targets.length === 0) {
      setGalleries([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setGalleries(await Promise.all(targets.map((project) => api<GalleryResponse>(`/projects/${project.id}/gallery`))));
    } catch (caught: any) {
      setError(caught?.error?.message || caught?.message || "Failed to load gallery");
    } finally {
      setLoading(false);
    }
  }, [projects, selectedProjectId]);

  useEffect(() => { void loadGallery(); }, [loadGallery, refreshVersion]);

  const images = useMemo(() => galleries
    .flatMap((gallery) => gallery.images.map((image) => ({ ...image, projectId: gallery.projectId, projectName: gallery.projectName })))
    .sort((a, b) => new Date(b.uploadedAt || 0).getTime() - new Date(a.uploadedAt || 0).getTime()), [galleries]);

  const activeImage = lightboxIndex === null ? null : images[lightboxIndex];
  const projectImageGroups = useMemo(() => groupProjectImages(images), [images]);
  const sidebarProjectGroups = useMemo(() => galleries.map((gallery) => {
    const projectImages = gallery.images.map((image) => ({ ...image, projectId: gallery.projectId, projectName: gallery.projectName }));
    return { key: gallery.projectId, name: gallery.projectName, images: projectImages, departments: groupProjectImages(projectImages) };
  }), [galleries]);
  const selectedUploadGallery = galleries.find((gallery) => gallery.projectId === uploadProjectId);

  useEffect(() => {
    if (lightboxIndex === null) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLightboxIndex(null);
      if (event.key === "ArrowLeft") setLightboxIndex((index) => index !== null && index > 0 ? index - 1 : index);
      if (event.key === "ArrowRight") setLightboxIndex((index) => index !== null && index < images.length - 1 ? index + 1 : index);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [images.length, lightboxIndex]);

  const openUpload = () => {
    setUploadProjectId(selectedProjectId || galleries[0]?.projectId || projects[0]?.id || "");
    setUploadStageId("");
    setUploadError(null);
    setUploadOpen(true);
  };

  const submitUpload = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!uploadProjectId || !uploadStageId || uploadFiles.length === 0) return;
    setUploading(true);
    setUploadError(null);
    try {
      const body = new FormData();
      body.append("stageId", uploadStageId);
      if (uploadTitle.trim()) body.append("title", uploadTitle.trim());
      if (uploadDescription.trim()) body.append("description", uploadDescription.trim());
      uploadFiles.forEach((file) => body.append("photos", file));
      await api(`/projects/${uploadProjectId}/gallery/photos`, { method: "POST", body });
      setUploadOpen(false);
      setUploadFiles([]);
      setUploadTitle("");
      setUploadDescription("");
      setRefreshVersion((value) => value + 1);
    } catch (caught: any) {
      setUploadError(caught?.error?.message || caught?.message || "Failed to upload photographs");
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className={showHeader ? "mx-auto w-full min-w-0 max-w-7xl space-y-4 overflow-x-hidden px-1 pb-12 sm:space-y-5 sm:px-0 sm:pb-16" : "w-full min-w-0 space-y-4 overflow-x-hidden sm:space-y-5"}>
      {showHeader && projects[0] && (
        <Link to={isClient ? `/my-project?projectId=${projects[0].id}` : `/projects/${projects[0].id}`} className="inline-flex items-center gap-1.5 text-xs font-semibold text-stone-500 hover:text-stone-900">
          <ArrowLeft size={14} /> Back to {isClient ? "Project" : "Project Overview"}
        </Link>
      )}

      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2.5 sm:gap-3">
        <div className="min-w-0 flex-1">
          <h1 className={showHeader ? "truncate text-lg font-extrabold text-stone-900 sm:text-2xl" : "truncate text-xl font-bold text-stone-900 sm:text-2xl"}>
            {showHeader && galleries[0]?.projectName ? `${galleries[0].projectName} — Gallery` : "Gallery"}
          </h1>
          <p className="mt-0.5 text-xs text-stone-500">{activeTab === "receipts" ? `${receiptCount} receipt${receiptCount === 1 ? "" : "s"}` : `${images.length} photo${images.length === 1 ? "" : "s"}`}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="secondary" onClick={() => setRefreshVersion((value) => value + 1)} className="h-10 min-w-10 px-2.5 sm:h-9 sm:min-w-0" title="Refresh Gallery" aria-label="Refresh Gallery">
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </Button>
        </div>
      </div>

      {showProjectTabs && (
        <>
        <div className="max-w-full overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:thin]"><div className="flex w-max min-w-full gap-2">
            <button type="button" aria-pressed={activeTab === "photos"} onClick={() => { setActiveTab("photos"); if (selectedProjectId === "company") setSelectedProjectId(""); }} className={`inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-4 py-2 text-xs font-semibold transition-all duration-200 ${activeTab === "photos" ? "border-[#0055FF] bg-[#0055FF] text-white shadow-sm" : "border-[#E5E7EB] bg-white text-[#374151] hover:shadow-sm"}`}><Grid3X3 className="h-3.5 w-3.5" />Photos</button>
            {canViewReceipts && <button type="button" aria-pressed={activeTab === "receipts"} onClick={() => { setActiveTab("receipts"); setLightboxIndex(null); }} className={`inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-4 py-2 text-xs font-semibold transition-all duration-200 ${activeTab === "receipts" ? "border-[#0055FF] bg-[#0055FF] text-white shadow-sm" : "border-[#E5E7EB] bg-white text-[#374151] hover:shadow-sm"}`}><Receipt className="h-3.5 w-3.5" />Receipts</button>}
          </div>
        </div>
        <div className="max-w-full overflow-x-auto overscroll-x-contain pb-1 [scrollbar-width:thin]"><div className="flex w-max min-w-full gap-2"><button type="button" aria-pressed={selectedProjectId === ""} onClick={() => { setSelectedProjectId(""); setLightboxIndex(null); }} className={`inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-4 py-2 text-xs font-semibold ${selectedProjectId === "" ? "border-[#0055FF] bg-[#0055FF] text-white shadow-sm" : "border-[#E5E7EB] bg-white text-[#374151] hover:shadow-sm"}`}><Grid3X3 className="h-3.5 w-3.5" />All Projects</button>{activeTab === "receipts" && <button type="button" aria-pressed={selectedProjectId === "company"} onClick={() => { setSelectedProjectId("company"); setLightboxIndex(null); }} className={`inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-4 py-2 text-xs font-semibold ${selectedProjectId === "company" ? "border-[#0055FF] bg-[#0055FF] text-white shadow-sm" : "border-[#E5E7EB] bg-white text-[#374151] hover:shadow-sm"}`}>Company</button>}{projects.map(project => <button key={project.id} type="button" aria-pressed={selectedProjectId === project.id} onClick={() => { setSelectedProjectId(project.id); setLightboxIndex(null); }} className={`inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-4 py-2 text-xs font-semibold ${selectedProjectId === project.id ? "border-[#0055FF] bg-[#0055FF] text-white shadow-sm" : "border-[#E5E7EB] bg-white text-[#374151] hover:shadow-sm"}`}><Folder className="h-3.5 w-3.5" />{project.name}</button>)}</div></div>
        </>
      )}

      {showProjectTabs && activeTab === "receipts" ? <ReceiptGallery projectId={selectedProjectId} onCount={setReceiptCount} /> : loading && images.length === 0 ? (
        <div className="py-16 text-center text-sm text-stone-500">Loading gallery…</div>
      ) : error ? (
        <ErrorNotice message={error} />
      ) : images.length === 0 ? (
        <div className="rounded-xl border border-dashed border-stone-200 bg-stone-50/50 px-4 py-16 text-center">
          <h2 className="text-sm font-semibold text-stone-800">No photos available</h2>
          <p className="mt-1 text-xs text-stone-500">The selected project has no gallery photos yet.</p>
        </div>
      ) : !showProjectTabs ? (
        <div className="space-y-3 sm:space-y-4">
          {projectImageGroups.map((department) => (
            <details key={department.key} className="group/department overflow-hidden rounded-xl border border-stone-200 bg-white shadow-[0_2px_10px_rgba(15,23,42,0.04)]">
              <summary className="flex cursor-pointer list-none items-center gap-2 bg-stone-50/80 px-3 py-3 text-sm font-bold text-stone-900 transition hover:bg-stone-100 sm:px-4 [&::-webkit-details-marker]:hidden">
                <ChevronDown className="h-4 w-4 shrink-0 text-stone-500 transition-transform group-open/department:rotate-180" />
                <Building2 className="h-4 w-4 shrink-0 text-[#345CF4]" />
                <span className="min-w-0 flex-1 truncate">{department.name}</span>
                <span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-stone-500 ring-1 ring-stone-200">{department.images.length}</span>
              </summary>
              <div className="space-y-3 border-t border-stone-100 p-2.5 sm:p-4">
                {department.stages.map((stage) => (
                  <details key={stage.key} className="group/stage overflow-hidden rounded-lg border border-stone-200 bg-white">
                    <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-xs font-semibold text-stone-800 transition hover:bg-blue-50/40 sm:text-sm [&::-webkit-details-marker]:hidden">
                      <ChevronDown className="h-3.5 w-3.5 shrink-0 text-stone-400 transition-transform group-open/stage:rotate-180" />
                      <Folder className="h-3.5 w-3.5 shrink-0 text-[#345CF4]" />
                      <span className="min-w-0 flex-1 truncate">{stage.name}</span>
                      <span className="shrink-0 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-[#345CF4]">{stage.images.length}</span>
                    </summary>
                    <div className="space-y-3 border-t border-stone-100 p-2.5 sm:p-3">
                      {stage.dates.map((date) => (
                        <details key={date.key} className="group/date">
                          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-1 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50 [&::-webkit-details-marker]:hidden">
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform group-open/date:rotate-180" />
                            <Calendar className="h-3.5 w-3.5 shrink-0" />
                            <span className="min-w-0 flex-1 truncate">{date.label}</span>
                            <span className="shrink-0 text-[10px] font-medium text-stone-500">{date.images.length} photo{date.images.length === 1 ? "" : "s"}</span>
                          </summary>
                          <div className="grid min-w-0 grid-cols-1 gap-3 pt-2 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
                            {date.images.map((image) => {
                              const index = images.findIndex((item) => item.projectId === image.projectId && item.id === image.id);
                              return (
                                <button key={`${image.projectId}-${image.id}`} type="button" onClick={() => setLightboxIndex(index)} className="group min-w-0 overflow-hidden rounded-xl border border-stone-200 bg-white p-2 text-left shadow-[0_2px_10px_rgba(15,23,42,0.05)] transition-all duration-200 hover:-translate-y-0.5 hover:border-[#345CF4]/30 hover:shadow-[0_8px_22px_rgba(15,23,42,0.10)] sm:p-2.5">
                                  <div className="relative flex aspect-[16/10] items-center justify-center overflow-hidden rounded-lg bg-stone-100">{isImageAttachment(image) ? <img src={`${API_URL}${image.url}`} alt={photoTitle(image)} className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.02]" loading="lazy" /> : <div className="flex flex-col items-center gap-2 px-3 text-center text-[#345CF4]"><FileText className="h-9 w-9" /><span className="max-w-full truncate text-[11px] font-semibold text-stone-600">{image.fileName || (isPdfAttachment(image) ? "PDF document" : "Document")}</span></div>}<div className="absolute inset-0 bg-black/10 opacity-0 transition group-hover:opacity-100" /></div>
                                  <div className="space-y-2 px-0.5 pb-0.5 pt-2.5"><div className="flex min-w-0 items-center justify-between gap-2"><p className="truncate text-[13px] font-semibold leading-5 text-stone-900 sm:text-sm" title={photoTitle(image)}>{photoTitle(image)}</p><Maximize2 className="h-3.5 w-3.5 shrink-0 text-stone-400 transition-colors group-hover:text-[#345CF4]" /></div><div className="flex min-w-0 flex-wrap gap-1.5"><span className="max-w-full truncate rounded-md bg-slate-100 px-2 py-1 text-[10px] font-medium text-slate-600">{image.departmentName || "Unassigned Department"}</span><span className="max-w-full truncate rounded-md bg-blue-50 px-2 py-1 text-[10px] font-medium text-[#345CF4]">{image.stageName || "Unassigned Stage"}</span></div><div className="flex min-w-0 items-center justify-between gap-2 border-t border-stone-100 pt-2 text-[11px] text-stone-500"><span className="flex shrink-0 items-center gap-1"><Calendar className="h-3.5 w-3.5" />{formatDate(image.uploadedAt)}</span><span className="flex min-w-0 items-center justify-end gap-1" title={image.uploadedByName || "Staff"}><User className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{image.uploadedByName || "Staff"}</span></span></div></div>
                                </button>
                              );
                            })}
                          </div>
                        </details>
                      ))}
                    </div>
                  </details>
                ))}
              </div>
            </details>
          ))}
        </div>
      ) : (
        <div className="space-y-3 sm:space-y-4">
          {sidebarProjectGroups.map((project) => (
            <details key={project.key} className="group/project overflow-hidden rounded-xl border border-stone-200 bg-white shadow-[0_2px_10px_rgba(15,23,42,0.04)]">
              <summary className="flex cursor-pointer list-none items-center gap-2 bg-stone-50/80 px-3 py-3 text-sm font-bold text-stone-900 transition hover:bg-stone-100 sm:px-4 [&::-webkit-details-marker]:hidden"><ChevronDown className="h-4 w-4 shrink-0 text-stone-500 transition-transform group-open/project:rotate-180" /><Folder className="h-4 w-4 shrink-0 text-[#345CF4]" /><span className="min-w-0 flex-1 truncate">{project.name}</span><span className="shrink-0 rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold text-stone-500 ring-1 ring-stone-200">{project.images.length}</span></summary>
              <div className="space-y-3 border-t border-stone-100 p-2.5 sm:p-4">
                {project.departments.map((department) => (
                  <details key={department.key} className="group/department overflow-hidden rounded-lg border border-stone-200 bg-white">
                    <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-xs font-semibold text-stone-800 transition hover:bg-blue-50/40 sm:text-sm [&::-webkit-details-marker]:hidden"><ChevronDown className="h-3.5 w-3.5 shrink-0 text-stone-400 transition-transform group-open/department:rotate-180" /><Building2 className="h-3.5 w-3.5 shrink-0 text-[#345CF4]" /><span className="min-w-0 flex-1 truncate">{department.name}</span><span className="shrink-0 rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-semibold text-[#345CF4]">{department.images.length}</span></summary>
                    <div className="space-y-3 border-t border-stone-100 p-2.5 sm:p-3">
                      {department.stages.map((stage) => (
                        <details key={stage.key} className="group/stage overflow-hidden rounded-lg border border-stone-200 bg-white">
                          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 text-xs font-semibold text-stone-700 hover:bg-stone-50 [&::-webkit-details-marker]:hidden"><ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform group-open/stage:rotate-180" /><Folder className="h-3.5 w-3.5 shrink-0 text-[#345CF4]" /><span className="min-w-0 flex-1 truncate">{stage.name}</span><span className="shrink-0 text-[10px] text-stone-500">{stage.images.length}</span></summary>
                          <div className="space-y-3 border-t border-stone-100 p-2.5 sm:p-3">
                            {stage.dates.map((date) => (
                              <details key={date.key} className="group/date">
                                <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md px-1 py-1.5 text-xs font-semibold text-stone-600 hover:bg-stone-50 [&::-webkit-details-marker]:hidden"><ChevronDown className="h-3.5 w-3.5 shrink-0 transition-transform group-open/date:rotate-180" /><Calendar className="h-3.5 w-3.5 shrink-0" /><span className="min-w-0 flex-1 truncate">{date.label}</span><span className="shrink-0 text-[10px] font-medium text-stone-500">{date.images.length} photo{date.images.length === 1 ? "" : "s"}</span></summary>
                                <div className="grid min-w-0 grid-cols-1 gap-3 pt-2 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 xl:grid-cols-4">
                                  {date.images.map((image) => {
                                    const index = images.findIndex((item) => item.projectId === image.projectId && item.id === image.id);
                                    return <button key={`${image.projectId}-${image.id}`} type="button" onClick={() => setLightboxIndex(index)} className="group min-w-0 overflow-hidden rounded-xl border border-stone-200 bg-white p-2 text-left shadow-[0_2px_10px_rgba(15,23,42,0.05)] transition-all duration-200 hover:-translate-y-0.5 hover:border-[#345CF4]/30 hover:shadow-[0_8px_22px_rgba(15,23,42,0.10)] sm:p-2.5"><div className="relative flex aspect-[16/10] items-center justify-center overflow-hidden rounded-lg bg-stone-100">{isImageAttachment(image) ? <img src={`${API_URL}${image.url}`} alt={photoTitle(image)} className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.02]" loading="lazy" /> : <div className="flex flex-col items-center gap-2 px-3 text-center text-[#345CF4]"><FileText className="h-9 w-9" /><span className="max-w-full truncate text-[11px] font-semibold text-stone-600">{image.fileName || (isPdfAttachment(image) ? "PDF document" : "Document")}</span></div>}<div className="absolute inset-0 bg-black/10 opacity-0 transition group-hover:opacity-100" /></div><div className="space-y-2 px-0.5 pb-0.5 pt-2.5"><div className="flex min-w-0 items-center justify-between gap-2"><p className="truncate text-[13px] font-semibold leading-5 text-stone-900 sm:text-sm" title={photoTitle(image)}>{photoTitle(image)}</p><Maximize2 className="h-3.5 w-3.5 shrink-0 text-stone-400 transition-colors group-hover:text-[#345CF4]" /></div><div className="flex min-w-0 flex-wrap gap-1.5"><span className="max-w-full truncate rounded-md bg-slate-100 px-2 py-1 text-[10px] font-medium text-slate-600">{image.departmentName || "Unassigned Department"}</span><span className="max-w-full truncate rounded-md bg-blue-50 px-2 py-1 text-[10px] font-medium text-[#345CF4]">{image.stageName || "Unassigned Stage"}</span></div><div className="flex min-w-0 items-center justify-between gap-2 border-t border-stone-100 pt-2 text-[11px] text-stone-500"><span className="flex shrink-0 items-center gap-1"><Calendar className="h-3.5 w-3.5" />{formatDate(image.uploadedAt)}</span><span className="flex min-w-0 items-center justify-end gap-1" title={image.uploadedByName || "Staff"}><User className="h-3.5 w-3.5 shrink-0" /><span className="truncate">{image.uploadedByName || "Staff"}</span></span></div></div></button>;
                                  })}
                                </div>
                              </details>
                            ))}
                          </div>
                        </details>
                      ))}
                    </div>
                  </details>
                ))}
              </div>
            </details>
          ))}
        </div>
      )}

      <Dialog open={uploadOpen} onClose={() => { if (!uploading) setUploadOpen(false); }} title="Add New Photographs">
        <form onSubmit={submitUpload} className="space-y-4">
          {uploadError && <ErrorNotice message={uploadError} />}
          {showProjectTabs && (
            <label className="block text-xs font-semibold text-stone-700">Project <span className="text-red-500">*</span>
              <select value={uploadProjectId} onChange={(event) => { setUploadProjectId(event.target.value); setUploadStageId(""); }} disabled={uploading || Boolean(selectedProjectId)} className="mt-1.5 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs">
                {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
            </label>
          )}
          <label className="block text-xs font-semibold text-stone-700">Construction Stage <span className="text-red-500">*</span>
            <select value={uploadStageId} onChange={(event) => setUploadStageId(event.target.value)} disabled={uploading} className="mt-1.5 w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs" required>
              <option value="">Select a construction stage…</option>
              {selectedUploadGallery?.stages.map((stage) => <option key={stage.id} value={stage.id}>Stage {stage.sequence}: {stage.name}</option>)}
            </select>
          </label>
          <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50 p-4 text-center">
            <input id="gallery-file-input" type="file" multiple accept="image/*" disabled={uploading} onChange={(event) => setUploadFiles(Array.from(event.target.files || []))} className="hidden" />
            <label htmlFor="gallery-file-input" className="inline-flex cursor-pointer flex-col items-center gap-1.5 text-xs text-stone-600"><Upload className="h-6 w-6 text-[#345CF4]" /><span className="font-semibold text-[#345CF4]">Select one or multiple photos</span>{uploadFiles.length > 0 && <span>{uploadFiles.length} file{uploadFiles.length === 1 ? "" : "s"} selected</span>}</label>
          </div>
          <input value={uploadTitle} onChange={(event) => setUploadTitle(event.target.value)} disabled={uploading} placeholder="Photo title (optional)" className="w-full rounded-lg border border-stone-300 px-3 py-2 text-xs" />
          <textarea value={uploadDescription} onChange={(event) => setUploadDescription(event.target.value)} disabled={uploading} rows={2} placeholder="Description (optional)" className="w-full resize-none rounded-lg border border-stone-300 px-3 py-2 text-xs" />
          <div className="flex justify-end gap-2 border-t border-stone-100 pt-3"><Button type="button" variant="secondary" onClick={() => setUploadOpen(false)} disabled={uploading}>Cancel</Button><Button type="submit" variant="primary" disabled={uploading || !uploadProjectId || !uploadStageId || uploadFiles.length === 0}>{uploading ? "Uploading…" : `Upload ${uploadFiles.length || ""} Photo${uploadFiles.length === 1 ? "" : "s"}`}</Button></div>
        </form>
      </Dialog>

      {activeImage && lightboxIndex !== null && createPortal(
        <div className="fixed inset-0 z-[100] flex h-[100dvh] w-screen items-center justify-center overflow-hidden bg-black/90 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-[max(0.5rem,env(safe-area-inset-top))] sm:p-5" role="dialog" aria-modal="true" aria-label="Photo preview" onClick={() => setLightboxIndex(null)}>
          <button type="button" onClick={(event) => { event.stopPropagation(); setLightboxIndex(null); }} className="absolute right-2 top-2 z-20 flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white sm:right-4 sm:top-4" aria-label="Close preview"><X className="h-5 w-5 sm:h-6 sm:w-6" /></button>
          {images.length > 1 && <button type="button" disabled={lightboxIndex === 0} onClick={(event) => { event.stopPropagation(); setLightboxIndex((index) => index !== null && index > 0 ? index - 1 : index); }} className="absolute left-1 top-1/2 z-20 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white disabled:opacity-30 sm:left-3 sm:h-12 sm:w-12" aria-label="Previous photo"><ChevronLeft className="h-5 w-5 sm:h-6 sm:w-6" /></button>}
          <div className="grid h-full min-h-0 w-full min-w-0 grid-rows-[minmax(0,1fr)_auto] gap-2 px-9 sm:gap-3 sm:px-12" onClick={(event) => event.stopPropagation()}>
            <div className="flex min-h-0 min-w-0 items-center justify-center">
              {isImageAttachment(activeImage) ? <img src={`${API_URL}${activeImage.url}`} alt={photoTitle(activeImage)} className="h-full w-full rounded-lg object-contain shadow-2xl" /> : isPdfAttachment(activeImage) ? <iframe title={activeImage.fileName || "PDF preview"} src={`${API_URL}${activeImage.url}`} className="h-full w-full rounded-lg bg-white shadow-2xl" /> : <div className="flex h-full w-full flex-col items-center justify-center gap-3 rounded-lg bg-white p-6 text-center text-stone-600 shadow-2xl"><FileText className="h-14 w-14 text-[#345CF4]" /><p className="max-w-xl text-sm font-semibold">{activeImage.fileName || "Document"}</p><a href={`${API_URL}${activeImage.url}`} download={activeImage.fileName || undefined} onClick={(event) => event.stopPropagation()} className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#345CF4] px-3 text-xs font-semibold text-white hover:bg-[#2448cf]"><Download className="h-4 w-4" />Download document</a></div>}
            </div>
            <div className="mt-2 max-w-full text-center text-white sm:mt-3 sm:max-w-3xl"><p className="truncate text-sm font-semibold sm:text-base">{photoTitle(activeImage)}</p>{showProjectTabs && <p className="mt-0.5 truncate text-xs text-blue-200 sm:mt-1">{activeImage.projectName}</p>}<p className="mt-1 line-clamp-2 text-[11px] leading-4 text-white/70 sm:text-xs">{activeImage.departmentName || "General"} · {activeImage.stageName} · {formatDate(activeImage.uploadedAt)} · by {activeImage.uploadedByName || "Staff"}</p></div>
          </div>
          {images.length > 1 && <button type="button" disabled={lightboxIndex === images.length - 1} onClick={(event) => { event.stopPropagation(); setLightboxIndex((index) => index !== null && index < images.length - 1 ? index + 1 : index); }} className="absolute right-1 top-1/2 z-20 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white disabled:opacity-30 sm:right-3 sm:h-12 sm:w-12" aria-label="Next photo"><ChevronRight className="h-5 w-5 sm:h-6 sm:w-6" /></button>}
        </div>,
        document.body,
      )}
    </div>
  );
}
