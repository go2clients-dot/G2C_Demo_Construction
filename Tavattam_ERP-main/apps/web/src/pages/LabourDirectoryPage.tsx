import {
  AlertCircle,
  Building2,
  Calendar,
  CheckCircle2,
  Clock,
  Coins,
  Edit2,
  Eye,
  Filter,
  HardHat,
  Phone,
  Plus,
  RefreshCw,
  Search,
  User,
  X,
  Loader2,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { formatCurrencyInr } from "@tavattam/shared";
import { useAuth } from "../auth";
import { Badge, Button, Card, Dialog, Dropdown, EmptyState, ErrorNotice, Input } from "../components/ui";
import { api } from "../lib/api";
import { EditLabourModal } from "../components/EditLabourModal";
import { CreateLabourModal } from "../components/CreateLabourModal";

interface ProjectOption {
  id: string;
  name: string;
  projectCode?: string;
}

interface LabourItem {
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
  assignedProjects: ProjectOption[];
  createdAt: string;
  updatedAt: string;
}

export function LabourDirectoryPage() {
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const role = user?.role;
  const isAdmin = role === "SUPER_ADMIN" || role === "ADMIN" || role === "OWNER" || role === "PROJECT_MANAGER" || role === "ACCOUNTS";
  const canEditLabour =
    role === "SUPER_ADMIN" ||
    role === "ADMIN" ||
    role === "SITE_SUPERVISOR" ||
    Boolean(user?.permissions?.includes("labours.manage"));

  const [labours, setLabours] = useState<LabourItem[]>([]);
  const [projects, setProjects] = useState<ProjectOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [search, setSearch] = useState("");
  const [selectedProjectId, setSelectedProjectId] = useState<string>(
    searchParams.get("projectId") || "ALL"
  );
  const [statusFilter, setStatusFilter] = useState<string>("ALL");
  const [typeFilter, setTypeFilter] = useState<string>("ALL");

  const [openAddLabour, setOpenAddLabour] = useState(false);
  const [viewingLabour, setViewingLabour] = useState<LabourItem | null>(null);
  const [editingLabourId, setEditingLabourId] = useState<string | null>(null);

  const prevSearchRef = useRef(search);
  const activeRequestIdRef = useRef(0);

  const loadProjects = async () => {
    try {
      const res = await api<{ items: Array<{ id: string; name: string; projectCode?: string }> }>("/projects");
      setProjects((res.items || []).map((p) => ({ id: p.id, name: p.name, projectCode: p.projectCode })));
    } catch {
      // ignore project load errors
    }
  };

  const loadLabours = async (searchOverride?: string) => {
    const currentSearch = searchOverride !== undefined ? searchOverride : search;
    const requestId = ++activeRequestIdRef.current;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (selectedProjectId && selectedProjectId !== "ALL") {
        params.set("projectId", selectedProjectId);
      }
      if (statusFilter && statusFilter !== "ALL") {
        params.set("status", statusFilter);
      }
      if (typeFilter && typeFilter !== "ALL") {
        params.set("labourType", typeFilter);
      }
      if (currentSearch.trim()) {
        params.set("search", currentSearch.trim());
      }

      const queryString = params.toString() ? `?${params.toString()}` : "";
      const res = await api<{ items: LabourItem[] }>(`/labours${queryString}`);
      if (requestId !== activeRequestIdRef.current) return;
      const items = res.items || [];
      setLabours(items);

      // Keep viewingLabour synchronized if details modal is open
      if (viewingLabour) {
        const updated = items.find((l) => l.id === viewingLabour.id);
        if (updated) setViewingLabour(updated);
      }
    } catch (err: any) {
      if (requestId !== activeRequestIdRef.current) return;
      setError(err?.message || "Failed to load labour list");
    } finally {
      if (requestId === activeRequestIdRef.current) {
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    void loadProjects();
  }, []);

  useEffect(() => {
    void loadLabours();
  }, [selectedProjectId, statusFilter, typeFilter]);

  // Debounced search - skip on initial mount to avoid duplicate request
  useEffect(() => {
    if (prevSearchRef.current === search) {
      return;
    }
    prevSearchRef.current = search;
    const handler = setTimeout(() => {
      void loadLabours(search);
    }, 300);
    return () => clearTimeout(handler);
  }, [search]);

  return (
    <div className="space-y-6">
      {/* Mobile header */}
      <div className="space-y-3 lg:hidden">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B]">Labour Management</h1>
          <p className="mt-1 text-sm text-stone-500">View, add, and manage labourers across projects.</p>
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <label htmlFor="mobile-labour-project" className="sr-only">Project</label>
          <Dropdown value={selectedProjectId} ariaLabel="Filter labour by project" options={[{ value: "ALL", label: "All Projects" }, ...projects.map((project) => ({ value: project.id, label: project.name }))]} onChange={(val) => {
              setSelectedProjectId(val);
              setSearchParams((prev) => {
                const next = new URLSearchParams(prev);
                if (val === "ALL") next.delete("projectId");
                else next.set("projectId", val);
                return next;
              });
            }} className="min-w-0 flex-1" />
          <Button variant="primary" onClick={() => setOpenAddLabour(true)} className="h-9 shrink-0 gap-1.5 px-3 text-xs font-semibold">
            <Plus size={14} /> Add Labour
          </Button>
        </div>
      </div>

      {/* Desktop header */}
      <div className="hidden flex-col gap-4 sm:flex-row sm:items-center sm:justify-between lg:flex">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">
            Labour Management
          </h1>
          <p className="mt-1 text-sm text-stone-500">
            View, add, and manage labourers across projects.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium uppercase tracking-wider text-stone-500">Project:</span>
            <Dropdown value={selectedProjectId} ariaLabel="Filter labour by project" options={[{ value: "ALL", label: "All Projects" }, ...projects.map((project) => ({ value: project.id, label: project.name }))]} onChange={(val) => {
                setSelectedProjectId(val);
                setSearchParams((prev) => {
                  const next = new URLSearchParams(prev);
                  if (val === "ALL") {
                    next.delete("projectId");
                  } else {
                    next.set("projectId", val);
                  }
                  return next;
                });
              }} className="min-w-[12rem]" />
          </div>

          <Button
            variant="primary"
            onClick={() => setOpenAddLabour(true)}
            className="flex items-center gap-1.5 text-xs font-semibold h-9"
          >
            <Plus size={14} /> Add Labour
          </Button>
        </div>
      </div>

      {error && <ErrorNotice message={error} />}

        {/* Mobile workers overview */}
        <Card className="border-[#345CF4]/15 bg-[#345CF4]/[0.06] p-3 shadow-none lg:hidden">
          <div className="flex items-center">
            <div className="min-w-0 flex-1 pr-3">
              <div className="flex items-center gap-2">
                <User size={16} className="text-[#345CF4]" />
                <p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">Total Workers</p>
              </div>
              <p className="mt-1 text-xl font-bold leading-none text-[#345CF4]">{labours.length}</p>
            </div>
            <div className="h-12 w-px shrink-0 bg-[#345CF4]/15" aria-hidden="true" />
            <div className="min-w-0 flex-1 pl-3">
              <div className="flex items-center gap-2">
                <CheckCircle2 size={16} className="text-emerald-600" />
                <p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">Active Workers</p>
              </div>
              <p className="mt-1 text-xl font-bold leading-none text-emerald-600">
                {labours.filter((l) => l.status === "ACTIVE").length}
              </p>
            </div>
          </div>
        </Card>

        {/* Desktop summary metrics */}
        <div className="hidden grid-cols-2 gap-4 sm:grid-cols-2 lg:grid">
          <Card className="p-4">
            <p className="text-xs font-medium uppercase tracking-wider text-stone-500">Total Workers</p>
            <p className="mt-1 text-xl font-bold text-stone-900">{labours.length}</p>
            <p className="mt-0.5 text-xs text-stone-400">Registered in company</p>
          </Card>

          <Card className="p-4">
            <p className="text-xs font-medium uppercase tracking-wider text-stone-500">Active</p>
            <p className="mt-1 text-xl font-bold text-emerald-700">
              {labours.filter((l) => l.status === "ACTIVE").length}
            </p>
            <p className="mt-0.5 text-xs text-stone-400">Available for attendance</p>
          </Card>
        </div>

        {/* Mobile search & filters */}
        <div className="flex min-w-0 items-center gap-2 lg:hidden">
          <div className="relative min-w-0 flex-1">
            <Search size={16} className="absolute left-3 top-2.5 text-stone-400" />
            <Input
              placeholder="Search labourer..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-9 min-w-0 pl-9 text-sm"
            />
          </div>
          <label htmlFor="mobile-labour-status" className="sr-only">Filter by Status</label>
          <Dropdown value={statusFilter} onChange={setStatusFilter} ariaLabel="Filter labour by status" options={[{ value: "ALL", label: "All Status" }, { value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} className="w-[6.5rem] shrink-0" />
          <Button variant="ghost" className="h-9 w-9 shrink-0 p-0" onClick={() => void loadLabours()} title="Refresh list" aria-label="Refresh list">
            <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
          </Button>
        </div>

        {/* Desktop search & compact dropdown filters */}
        <div className="hidden flex-col gap-3 sm:flex-row sm:items-center sm:justify-between lg:flex">
          <div className="flex flex-1 flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <div className="relative flex-1 max-w-sm">
              <Search size={16} className="absolute left-3 top-2.5 text-stone-400" />
              <Input
                placeholder="Search labourer by name or phone…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9 h-9"
              />
            </div>

            <div className="flex items-center gap-2">
              {/* Status Dropdown */}
              <Dropdown value={statusFilter} onChange={setStatusFilter} ariaLabel="Filter labour by status" options={[{ value: "ALL", label: "All Status" }, { value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }]} className="min-w-[9rem]" />

              <Button variant="ghost" className="h-9 px-2" onClick={() => void loadLabours()} title="Refresh list">
                <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
              </Button>
            </div>
          </div>
        </div>

        {/* Simplified Labour Table */}
        {loading && labours.length === 0 ? (
          <Card className="min-h-[360px] flex flex-col items-center justify-center p-12 text-center text-sm text-stone-500 border border-stone-200/80 bg-white shadow-sm">
            <Loader2 size={24} className="animate-spin text-[#345CF4] mb-3" />
            <p className="font-medium text-stone-600">Loading labourers…</p>
            <p className="text-xs text-stone-400 mt-1">Fetching records from directory</p>
          </Card>
        ) : !loading && labours.length === 0 ? (
          <Card className="min-h-[360px] flex items-center justify-center">
            <EmptyState title="No labourers found">
              <p className="text-xs text-stone-500 mb-3">Add labourers or adjust your search / filters.</p>
              <Button
                variant="primary"
                onClick={() => setOpenAddLabour(true)}
                className="text-xs"
              >
                <Plus size={14} className="mr-1" /> Add Labour
              </Button>
            </EmptyState>
          </Card>
        ) : (
          <Card className="relative hidden min-h-[360px] overflow-hidden border border-stone-200/80 bg-white p-0 shadow-sm lg:block">
            {loading && (
              <div className="absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r from-transparent via-[#345CF4] to-transparent animate-pulse z-10" />
            )}
            <div className={`overflow-x-auto transition-opacity duration-150 ${loading ? "opacity-60 pointer-events-none" : "opacity-100"}`}>
              <table className="w-full text-left border-collapse min-w-[650px]">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50/90 text-[11px] font-semibold uppercase tracking-wider text-stone-500">
                    <th className="py-3 px-4 text-left w-[40%]">Labour Name</th>
                    <th className="py-3 px-4 text-left w-[30%]">Contact Info</th>
                    <th className="py-3 px-4 text-right w-[18%]">Daily Wage</th>
                    <th className="py-3 px-4 text-center w-[12%]">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200/70 text-xs">
                  {labours.map((item) => (
                    <tr key={item.id} className="hover:bg-stone-50/60 transition-colors">
                      {/* 1. Labour Name */}
                      <td className="py-3 px-4 text-left align-middle">
                        <div className="font-semibold text-stone-900 text-sm truncate">{item.name}</div>
                        <div className="flex items-center gap-2 mt-0.5 text-[11px] text-stone-400">
                          {item.roleName && (
                            <span className="inline-flex items-center px-1.5 py-0.2 rounded bg-[#345CF4]/10 text-[#345CF4] font-medium text-[10px]">
                              {item.roleName}
                            </span>
                          )}
                          {item.age && <span>{item.age} yrs</span>}
                        </div>
                      </td>

                      {/* 2. Contact Info */}
                      <td className="py-3 px-4 text-left align-middle">
                        <div className="flex items-center gap-1.5 text-stone-700">
                          <Phone size={13} className="text-stone-400 shrink-0" />
                          <span className="font-medium">{item.phoneNumber || "No phone"}</span>
                        </div>
                      </td>

                      {/* 3. Daily Wage */}
                      <td className="py-3 px-4 text-right align-middle whitespace-nowrap font-semibold text-stone-900 text-sm">
                        ₹{(item.dailyWagePaise / 100).toFixed(0)} <span className="text-xs font-normal text-stone-500">/ day</span>
                      </td>

                      {/* 4. Actions */}
                      <td className="py-3 px-4 text-center align-middle whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          <Button
                            variant="secondary"
                            className="h-[30px] w-[30px] p-0 rounded-lg border border-stone-200 hover:bg-stone-100 text-stone-700 inline-flex items-center justify-center"
                            onClick={() => setViewingLabour(item)}
                            title="View"
                            aria-label="View labourer"
                          >
                            <Eye size={13} />
                          </Button>
                          {canEditLabour && (
                            <Button
                              variant="secondary"
                              className="h-[30px] w-[30px] p-0 rounded-lg border border-stone-200 hover:bg-stone-100 text-stone-700 inline-flex items-center justify-center"
                              onClick={() => setEditingLabourId(item.id)}
                              title="Edit"
                              aria-label="Edit labourer"
                            >
                              <Edit2 size={13} />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        {/* Mobile labour cards */}
        {!loading && labours.length > 0 && (
          <div className={`space-y-3 lg:hidden ${loading ? "opacity-60" : ""}`}>
            {labours.map((item) => {
              const initials = item.name
                .split(" ")
                .filter(Boolean)
                .slice(0, 2)
                .map((part) => part[0])
                .join("")
                .toUpperCase();

              return (
                <Card key={item.id} className="border border-stone-200/80 bg-white p-3 shadow-none">
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#E0EFFF] text-sm font-bold text-[#345CF4]">
                      {initials || <User size={17} />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-stone-900">{item.name}</p>
                      <p className="mt-0.5 truncate text-xs text-stone-500">
                        {item.roleName || "Unassigned"}{item.age ? ` · ${item.age} yrs` : ""}
                      </p>
                    </div>
                    <Badge value={item.status} />
                  </div>
                  <div className="my-3 h-px bg-stone-100" aria-hidden="true" />
                  <div className="flex min-w-0 items-center gap-3 text-xs text-stone-600">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <Phone size={14} className="shrink-0 text-stone-400" />
                      <span className="truncate">{item.phoneNumber || "No phone"}</span>
                    </div>
                    <span className="shrink-0 font-semibold text-stone-800">₹{(item.dailyWagePaise / 100).toFixed(0)}<span className="ml-1 font-normal text-stone-500">/ day</span></span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button variant="secondary" className="h-8 w-8 rounded-lg border border-stone-200 p-0 text-stone-700" onClick={() => setViewingLabour(item)} title="View" aria-label={`View ${item.name}`}>
                        <Eye size={14} />
                      </Button>
                      {canEditLabour && (
                        <Button variant="secondary" className="h-8 w-8 rounded-lg border border-stone-200 p-0 text-stone-700" onClick={() => setEditingLabourId(item.id)} title="Edit" aria-label={`Edit ${item.name}`}>
                          <Edit2 size={14} />
                        </Button>
                      )}
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>
        )}

        {/* Labour Details Modal */}
        {viewingLabour && (
          <Dialog
            open={Boolean(viewingLabour)}
            title={`Labour Details — ${viewingLabour.name}`}
            onClose={() => setViewingLabour(null)}
          >
            <div className="space-y-5">
              {/* Header / Basic details */}
              <div className="flex items-start justify-between border-b border-stone-200 pb-4">
                <div>
                  <h3 className="text-lg font-bold text-stone-900">{viewingLabour.name}</h3>
                  <div className="mt-1 flex items-center gap-2">
                    <Badge value={viewingLabour.status} />
                  </div>
                </div>

                {canEditLabour && (
                  <Button
                    variant="primary"
                    className="h-8 px-3 text-xs font-semibold flex items-center gap-1.5"
                    onClick={() => {
                      setEditingLabourId(viewingLabour.id);
                    }}
                  >
                    <Edit2 size={13} />
                    <span>Edit Labour</span>
                  </Button>
                )}
              </div>

              {/* Profile Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="rounded-lg bg-stone-50 p-3 border border-stone-200/80">
                    <span className="text-stone-400 block font-medium uppercase text-[10px] tracking-wider">Role</span>
                    <span className="font-semibold text-stone-800 text-sm mt-0.5 block truncate">
                      {viewingLabour.roleName || "Unassigned"}
                    </span>
                  </div>

                  <div className="rounded-lg bg-stone-50 p-3 border border-stone-200/80">
                    <span className="text-stone-400 block font-medium uppercase text-[10px] tracking-wider">Phone Number</span>
                    <span className="font-semibold text-stone-800 text-sm mt-0.5 block">
                      {viewingLabour.phoneNumber || "Not provided"}
                    </span>
                  </div>

                  <div className="rounded-lg bg-stone-50 p-3 border border-stone-200/80">
                    <span className="text-stone-400 block font-medium uppercase text-[10px] tracking-wider">Age</span>
                    <span className="font-semibold text-stone-800 text-sm mt-0.5 block">
                      {viewingLabour.age ? `${viewingLabour.age} years` : "Not specified"}
                    </span>
                  </div>

                  <div className="rounded-lg bg-stone-50 p-3 border border-stone-200/80">
                    <span className="text-stone-400 block font-medium uppercase text-[10px] tracking-wider">Daily Wage</span>
                    <span className="font-bold text-stone-900 text-sm mt-0.5 block">
                      ₹{(viewingLabour.dailyWagePaise / 100).toFixed(0)} / day
                    </span>
                  </div>
                </div>

                {/* Assigned Projects */}
                <div>
                  <h4 className="text-xs font-semibold text-stone-700 uppercase tracking-wider mb-2">
                    Assigned Projects
                  </h4>
                  {viewingLabour.assignedProjects && viewingLabour.assignedProjects.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {viewingLabour.assignedProjects.map((p) => (
                        <span
                          key={p.id}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-stone-50 px-2.5 py-1 text-xs font-medium text-stone-800"
                        >
                          <Building2 size={12} className="text-stone-400" />
                          <span>{p.name}</span>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-stone-400 italic">No projects assigned to this worker yet.</p>
                  )}
                </div>

                {/* Close action */}
                <div className="pt-3 border-t border-stone-200 flex justify-end">
                  <Button
                    variant="secondary"
                    className="h-9 px-4 text-xs font-medium"
                    onClick={() => setViewingLabour(null)}
                  >
                    Close
                  </Button>
                </div>
              </div>
          </Dialog>
        )}

        {/* Add Labour Modal */}
        {openAddLabour && (
          <CreateLabourModal
            open={openAddLabour}
            availableProjects={projects}
            preselectedProjectId={selectedProjectId !== "ALL" ? selectedProjectId : undefined}
            onClose={() => setOpenAddLabour(false)}
            onSuccess={async () => {
              setOpenAddLabour(false);
              await loadLabours();
            }}
          />
        )}

        {/* Edit Labour Modal */}
        {editingLabourId && (
          <EditLabourModal
            open={Boolean(editingLabourId)}
            labourId={editingLabourId}
            onClose={() => setEditingLabourId(null)}
            onSuccess={async () => {
              setEditingLabourId(null);
              await loadLabours();
            }}
          />
        )}
      </div>
      );
}
