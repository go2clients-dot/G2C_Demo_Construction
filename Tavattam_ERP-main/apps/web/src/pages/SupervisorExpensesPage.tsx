import { formatCurrencyInr, rupeesToPaise } from "@tavattam/shared";
import { useEffect, useState, type FormEvent } from "react";
import { Plus, Store, X } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  Dialog,
  EmptyState,
  ErrorNotice,
  Input,
} from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../auth";
import { ConfirmDeleteDialog, DeleteButton } from "../components/ConfirmDeleteDialog";
import { formatDate, localIsoDate } from "../lib/dates";
import type { SupervisorProject } from "./SupervisorProjectsPage";
import { LabourPaymentsManager } from "../components/LabourPaymentsManager";

const categories = [
  "MATERIAL",
  "LABOUR",
  "TRANSPORT",
  "EQUIPMENT_RENTAL",
  "FUEL",
  "OTHER",
];

interface VendorItem {
  id: string;
  name: string;
  vendorType: string;
  description: string | null;
  isActive: boolean;
}

interface VendorTypeItem {
  id: string;
  code: string;
  name: string;
}

export function SupervisorExpensesPage() {
  const [subTab, setSubTab] = useState<"expenses" | "labour">("expenses");
  const [projects, setProjects] = useState<SupervisorProject[]>([]);
  const [projectId, setProjectId] = useState("");
  const [data, setData] = useState<any>(null);
  const [stages, setStages] = useState<any[]>([]);
  const [expenseTypes, setExpenseTypes] = useState<any[]>([]);
  const [vendors, setVendors] = useState<VendorItem[]>([]);
  const [vendorTypes, setVendorTypes] = useState<VendorTypeItem[]>([]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  // New Vendor modal
  const [showAddVendorModal, setShowAddVendorModal] = useState(false);
  const [newVendorSaving, setNewVendorSaving] = useState(false);
  const { user, plan } = useAuth();
  const walletEnabled = Boolean(plan?.features.includes("money_management"));
  const handleDeleteRecord = async () => {
    if (!itemToDelete) return;
    setIsDeleting(true);
    setDeleteError(null);
    try {
      if (itemToDelete.type === "expense") {
        await api(`/projects/${projectId}/expenses/${itemToDelete.id}`, { method: "DELETE" });
      } else if (itemToDelete.type === "reimbursement") {
        await api(`/site/reimbursements/${itemToDelete.id}`, { method: "DELETE" });
      } else if (itemToDelete.type === "fund_request") {
        await api(`/money-management/fund-requests/${itemToDelete.id}`, { method: "DELETE" });
      }
      setItemToDelete(null);
      void load(projectId);
    } catch (err: any) {
      setDeleteError(err?.message || "Failed to delete record");
    } finally {
      setIsDeleting(false);
    }
  };
  const [itemToDelete, setItemToDelete] = useState<{ type: "expense" | "reimbursement" | "fund_request"; id: string; name: string } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [selectedVendorId, setSelectedVendorId] = useState("");

  const load = async (id: string) => {
    setError("");
    try {
      const [workspace, stageData] = await Promise.all([
        api(`/site/expenses/${id}`),
        api<any>(`/site/stages/${id}`),
      ]);
      setData(workspace);
      setStages(stageData.stages);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const loadVendors = async () => {
    try {
      const [vendorRes, typeRes] = await Promise.all([
        api<{ items: VendorItem[] }>("/vendors"),
        api<{ items: VendorTypeItem[] }>("/vendor-types"),
      ]);
      setVendors(vendorRes.items);
      setVendorTypes(typeRes.items);
    } catch {
      // Non-fatal
    }
  };

  useEffect(() => {
    api<{ items: SupervisorProject[] }>("/site/projects")
      .then((x) => {
        setProjects(x.items);
        if (x.items[0]) setProjectId(x.items[0].id);
      })
      .catch((e) => setError(e.message));

    api<{ items: any[] }>("/expense-types")
      .then((res) => setExpenseTypes(res.items.filter((t) => t.isActive)))
      .catch(() => {});

    void loadVendors();
  }, []);

  useEffect(() => {
    if (projectId) void load(projectId);
  }, [projectId]);

  const handleCreateVendor = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setNewVendorSaving(true);
    setError("");
    const form = new FormData(e.currentTarget);
    try {
      const res = await api<{ vendor: VendorItem }>("/vendors", {
        method: "POST",
        body: JSON.stringify({
          name: form.get("name"),
          vendorType: form.get("vendorType"),
          vendorTypeId: form.get("vendorTypeId") || undefined,
          description: form.get("description") || undefined,
        }),
      });
      setShowAddVendorModal(false);
      await loadVendors();
      if (res.vendor?.id) {
        setSelectedVendorId(res.vendor.id);
      }
      setMessage(`Vendor "${form.get("name")}" created successfully.`);
    } catch (err: any) {
      setError(err.message || "Failed to create vendor");
    } finally {
      setNewVendorSaving(false);
    }
  };

  const postExpense = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving) return;
    const formElement = e.currentTarget;
    setSaving(true);
    setError("");
    setMessage("");
    const form = new FormData(formElement);
    try {
      const expenseTypeId = form.get("expenseTypeId")
        ? String(form.get("expenseTypeId"))
        : null;
      if (expenseTypeId) {
        const matched = expenseTypes.find((t) => t.id === expenseTypeId);
        if (matched && !form.get("category")) {
          form.set("category", matched.code || matched.name);
        }
      }
      form.set(
        "amountPaise",
        String(rupeesToPaise(String(form.get("amount")))),
      );
      form.delete("amount");
      form.set("idempotencyKey", crypto.randomUUID());

      const settlementType = String(form.get("settlementType") || "SITE_FUNDS");
      const vendorId = form.get("vendorId") ? String(form.get("vendorId")) : "";

      if (settlementType === "UNPAID_VENDOR" && !vendorId) {
        throw new Error("Please select a vendor for an unpaid vendor bill.");
      }

      await api(`/site/expenses/${projectId}`, {
        method: "POST",
        body: form,
      });

      setError("");
      if (settlementType === "SUPERVISOR_PERSONAL") {
        setMessage("Personal expense recorded! A linked reimbursement claim was submitted to the Civil Engineer.");
      } else if (settlementType === "UNPAID_VENDOR") {
        setMessage("Unpaid vendor bill recorded as an outstanding project liability.");
      } else {
        setMessage(walletEnabled ? "Site expense recorded and site funds balance updated." : "Site expense recorded.");
      }

      formElement.reset();
      setSelectedVendorId("");
      await load(projectId);
    } catch (err: any) {
      setMessage("");
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const postReimbursement = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving) return;
    const formElement = e.currentTarget;
    setSaving(true);
    setError("");
    setMessage("");
    const form = new FormData(formElement);
    try {
      const expenseTypeId = form.get("expenseTypeId")
        ? String(form.get("expenseTypeId"))
        : null;
      if (expenseTypeId) {
        const matched = expenseTypes.find((t) => t.id === expenseTypeId);
        if (matched && !form.get("category")) {
          form.set("category", matched.code || matched.name);
        }
      }
      form.set(
        "amountPaise",
        String(rupeesToPaise(String(form.get("amount")))),
      );
      form.delete("amount");
      form.set("idempotencyKey", crypto.randomUUID());
      await api(`/site/reimbursements/${projectId}`, {
        method: "POST",
        body: form,
      });
      setError("");
      setMessage("Reimbursement claim submitted for review.");
      formElement.reset();
      await load(projectId);
    } catch (err: any) {
      setMessage("");
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const requestFunds = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (saving) return;
    const formElement = e.currentTarget;
    setSaving(true);
    setError("");
    setMessage("");
    const f = new FormData(formElement);
    try {
      await api(`/projects/${projectId}/payment-requests`, {
        method: "POST",
        body: JSON.stringify({
          targetRole: "CIVIL_ENGINEER",
          amountPaise: rupeesToPaise(String(f.get("amount"))),
          purpose: f.get("purpose"),
          description: f.get("description") || "",
          dueDate: null,
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setError("");
      setMessage("Fund request sent to the assigned Civil Engineer.");
      formElement.reset();
      await load(projectId);
    } catch (err: any) {
      setMessage("");
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const confirm = async (transferId: string) => {
    try {
      await api(`/projects/${projectId}/transfers/${transferId}/confirm`, {
        method: "POST",
        body: JSON.stringify({
          reason: "Funds received",
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      await load(projectId);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const cancelRequest = async (requestId: string) => {
    if (!window.confirm("Cancel this pending fund request?")) return;
    try {
      await api(`/projects/${projectId}/payment-requests/${requestId}/cancel`, {
        method: "POST",
        body: JSON.stringify({
          reason: "Cancelled by requester",
          idempotencyKey: crypto.randomUUID(),
        }),
      });
      setMessage("Fund request cancelled.");
      await load(projectId);
    } catch (cause: any) {
      setError(cause.message);
    }
  };

  return (
    <section className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold text-stone-950 text-balance">
          Site Expenses & Fund Tracking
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

      {/* Tabs */}
      <div className="border-b border-stone-200">
        <div className="flex gap-6">
          <button
            type="button"
            onClick={() => setSubTab("expenses")}
            className={`border-b-2 pb-2.5 text-sm font-medium transition-colors ${
              subTab === "expenses"
                ? "border-stone-900 text-stone-900 font-semibold"
                : "border-transparent text-stone-500 hover:text-stone-800"
            }`}
          >
            {walletEnabled ? "Site Expenses & Custody Funds" : "Site Expenses"}
          </button>
          <button
            type="button"
            onClick={() => setSubTab("labour")}
            className={`border-b-2 pb-2.5 text-sm font-medium transition-colors ${
              subTab === "labour"
                ? "border-stone-900 text-stone-900 font-semibold"
                : "border-transparent text-stone-500 hover:text-stone-800"
            }`}
          >
            Labour Payments & Advances
          </button>
        </div>
      </div>

      {subTab === "labour" ? (
        <LabourPaymentsManager fixedProjectId={projectId} userRole="SITE_SUPERVISOR" />
      ) : data && (
        <>
          {/* Balance overview card */}
          {walletEnabled && <Card className="flex flex-col justify-between gap-3 p-5 sm:flex-row sm:items-center">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-stone-500">
                My Confirmed Available Site Balance
              </p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-stone-900">
                {data.account
                  ? formatCurrencyInr(data.account.availablePaise)
                  : "Account unavailable"}
              </p>
              <p className="mt-0.5 text-xs text-stone-500">
                Only confirmed fund transfers from Civil Engineer are available to spend.
              </p>
            </div>
            {data.account && (
              <div className="text-right">
                <p className="text-xs font-medium text-stone-500">Reserved in transit</p>
                <p className="text-sm font-semibold text-stone-700">
                  {formatCurrencyInr(data.account.reservedPaise)}
                </p>
              </div>
            )}
          </Card>}

          <div className="grid gap-4 xl:grid-cols-2">
            {/* Phase 7 Multi-Option Site Expense Form */}
            <SiteExpenseEntryForm
              submit={postExpense}
              stages={stages}
              expenseTypes={expenseTypes}
              vendors={vendors}
              selectedVendorId={selectedVendorId}
              onSelectVendorId={setSelectedVendorId}
              onOpenAddVendor={() => setShowAddVendorModal(true)}
              availablePaise={walletEnabled ? data.account?.availablePaise ?? 0 : null}
              saving={saving}
            />

            {/* Standalone Reimbursement Claim Form */}
            <EntryForm
              title="Direct Reimbursement Claim"
              submit={postReimbursement}
              stages={stages}
              expenseTypes={expenseTypes}
              receiptRequired
              saving={saving}
            />

            {/* Fund Request to Civil Engineer */}
            <Card className="p-5">
              <h2 className="font-semibold text-stone-900">Request Funds</h2>
              <form onSubmit={requestFunds} className="mt-4 space-y-3">
                <Field label="Amount (₹)">
                  <Input
                    name="amount"
                    required
                    inputMode="decimal"
                    placeholder="5000.00"
                  />
                </Field>
                <Field label="Purpose">
                  <Input name="purpose" required maxLength={200} placeholder="e.g. Masonry sand purchase" />
                </Field>
                <Field label="Details">
                  <textarea
                    name="description"
                    className="field min-h-20 resize-y"
                    maxLength={2000}
                    placeholder="Provide justification or stage reference..."
                  />
                </Field>
                <Button disabled={saving}>
                  {saving ? "Sending…" : "Request Funds"}
                </Button>
              </form>
            </Card>

            {/* Incoming Transfers Card with confirmation */}
            <Card>
              <SectionTitle>Incoming Fund Transfers</SectionTitle>
              {data.incomingTransfers.length ? (
                data.incomingTransfers.map((t: any) => (
                  <div
                    key={t.id}
                    className="border-b border-stone-200 p-4 last:border-0"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-stone-900">
                          {formatCurrencyInr(t.amountPaise)} from{" "}
                          {t.fromAccount}
                        </p>
                        <p className="mt-1 text-xs text-stone-500">
                          {formatDate(t.transferDate)} ·{" "}
                          {t.reference || "No reference"}
                        </p>
                      </div>
                      <Badge value={t.status} />
                    </div>
                    {t.status === "PENDING_RECEIPT" && (
                      <Button
                        className="mt-3"
                        onClick={() => void confirm(t.id)}
                      >
                        Confirm Funds Received
                      </Button>
                    )}
                  </div>
                ))
              ) : (
                <EmptyState title="No Incoming Transfers" />
              )}
            </Card>
          </div>

          {/* Expenses History */}
          <History
            title="My Site Expenses"
            items={data.expenses}
            render={(x: any) => (
              <Row
                key={x.id}
                title={x.description}
                subtitle={`${(x.expenseTypeName || x.category).replaceAll("_", " ")} · ${formatDate(x.expenseDate)}${x.stageName ? ` · ${x.stageName}` : ""}${x.vendorName ? ` · Vendor: ${x.vendorName}` : ""}`}
                amount={x.amountPaise}
                status={x.paymentStatus}
                badgeExtra={
                  x.settlementType === "SUPERVISOR_PERSONAL" ? (
                    <span className="rounded bg-purple-50 px-2 py-0.5 text-[11px] font-semibold text-purple-700 ring-1 ring-inset ring-purple-600/20">
                      Personal Money
                    </span>
                  ) : x.settlementType === "UNPAID_VENDOR" ? (
                    <span className="rounded bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800 ring-1 ring-inset ring-amber-600/20">
                      Unpaid Vendor
                    </span>
                  ) : (
                    <span className="rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-inset ring-emerald-600/20">
                      Site Funds
                    </span>
                  )
                }
              
                action={
                  user?.role === "SUPER_ADMIN" ? (
                    <DeleteButton
                      onClick={() => {
                        setDeleteError(null);
                        setItemToDelete({ type: "expense", id: x.id, name: x.description || "Expense" });
                      }}
                      title="Delete expense"
                    />
                  ) : undefined
                }
              />
            )}
          />

          {/* Reimbursements History */}
          <History
            title="My Reimbursements"
            items={data.reimbursements}
            render={(x: any) => (
              <Row
                key={x.id}
                title={x.description}
                subtitle={`${(x.expenseTypeName || x.category || "").replaceAll("_", " ")} · ${formatDate(x.expenseDate)}${x.amountReimbursedPaise > 0 ? ` · Reimbursed: ${formatCurrencyInr(x.amountReimbursedPaise)}` : ""}${x.reviewRemarks ? ` · Note: ${x.reviewRemarks}` : ""}`}
                amount={x.amountPaise}
                status={x.reimbursementStatus || x.status}
              
                action={
                  user?.role === "SUPER_ADMIN" ? (
                    <DeleteButton
                      onClick={() => {
                        setDeleteError(null);
                        setItemToDelete({ type: "reimbursement", id: x.id, name: x.description || "Reimbursement" });
                      }}
                      title="Delete reimbursement"
                    />
                  ) : undefined
                }
              />
            )}
          />

          {/* Fund Requests History */}
          {walletEnabled && <History
            title="My Fund Requests"
            items={data.fundRequests}
            render={(x: any) => (
              <Row
                key={x.id}
                title={x.purpose}
                subtitle={x.description || formatDate(x.createdAt)}
                amount={x.amountPaise}
                status={x.status}
                action={
                  <div className="flex items-center gap-1.5 justify-end">
                    {["PENDING", "PARTIALLY_FULFILLED"].includes(x.status) && (
                      <Button
                        variant="ghost"
                        className="h-7 px-2 text-xs"
                        onClick={() => void cancelRequest(x.id)}
                      >
                        Cancel Request
                      </Button>
                    )}
                    {user?.role === "SUPER_ADMIN" && (
                      <DeleteButton
                        onClick={() => {
                          setDeleteError(null);
                          setItemToDelete({ type: "fund_request", id: x.id, name: x.purpose || "Fund Request" });
                        }}
                        title="Delete fund request"
                      />
                    )}
                  </div>
                }
              />
            )}
          />}
        </>
      )}

            {/* Delete Item Confirmation Dialog */}
      <ConfirmDeleteDialog
        open={Boolean(itemToDelete)}
        onClose={() => {
          setItemToDelete(null);
          setDeleteError(null);
        }}
        recordName={itemToDelete?.name}
        recordType={itemToDelete?.type === "expense" ? "expense" : itemToDelete?.type === "reimbursement" ? "reimbursement claim" : "fund request"}
        warningMessage={
          itemToDelete?.type === "expense"
            ? "Approved or paid expenses cannot be deleted to preserve financial audit trail."
            : itemToDelete?.type === "reimbursement"
              ? "Approved or reimbursed claims cannot be deleted."
              : "Disbursed or approved fund requests cannot be deleted."
        }
        loading={isDeleting}
        error={deleteError}
        onConfirm={handleDeleteRecord}
      />

{/* Quick Add Vendor Modal */}
      {showAddVendorModal && (
        <Dialog
          open
          title="Register New Vendor"
          onClose={() => setShowAddVendorModal(false)}
        >
          <div className="space-y-4">
            <div className="flex items-center justify-between border-b border-stone-200 pb-3">
              <h2 className="text-lg font-semibold text-stone-900">
                Register New Vendor
              </h2>
              <button
                type="button"
                className="text-stone-400 hover:text-stone-600"
                onClick={() => setShowAddVendorModal(false)}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateVendor} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Vendor / Supplier Name *
                </label>
                <Input
                  name="name"
                  required
                  placeholder="e.g. Sri Lakshmi Hardware"
                  className="mt-1"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Vendor Type *
                </label>
                <select
                  name="vendorType"
                  className="field mt-1 bg-white"
                  required
                  defaultValue="BUILDING_MATERIALS"
                >
                  {vendorTypes.map((t) => (
                    <option key={t.id} value={t.code}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
                  Description / Contact Info
                </label>
                <textarea
                  name="description"
                  className="field mt-1 min-h-20 resize-y"
                  placeholder="Contact person, phone number, address..."
                  maxLength={500}
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-stone-200">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setShowAddVendorModal(false)}
                  disabled={newVendorSaving}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={newVendorSaving}>
                  {newVendorSaving ? "Registering…" : "Save & Select"}
                </Button>
              </div>
            </form>
          </div>
        </Dialog>
      )}
    </section>
  );
}

// ========================================================
// PHASE 7: SITE EXPENSE FORM WITH 3 PAYMENT SOURCES & VENDOR
// ========================================================
function SiteExpenseEntryForm({
  submit,
  stages,
  expenseTypes = [],
  vendors = [],
  selectedVendorId,
  onSelectVendorId,
  onOpenAddVendor,
  availablePaise,
  saving,
}: {
  submit: (e: React.FormEvent<HTMLFormElement>) => void;
  stages: any[];
  expenseTypes?: any[];
  vendors: VendorItem[];
  selectedVendorId: string;
  onSelectVendorId: (id: string) => void;
  onOpenAddVendor: () => void;
  availablePaise: number | null;
  saving: boolean;
}) {
  const [settlementType, setSettlementType] = useState<
    "SITE_FUNDS" | "SUPERVISOR_PERSONAL" | "UNPAID_VENDOR"
  >("SITE_FUNDS");

  return (
    <Card className="p-5">
      <div className="border-b border-stone-100 pb-3">
        <h2 className="font-semibold text-stone-900">Record Site Expense</h2>
      </div>

      <form onSubmit={submit} className="mt-4 space-y-4">
        {/* Payment Source Radio / Selector */}
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-stone-700">
            Payment Source / Settlement Type *
          </label>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <label
              className={`flex cursor-pointer flex-col rounded-lg border p-3 text-xs transition-all ${
                settlementType === "SITE_FUNDS"
                  ? "border-emerald-600 bg-emerald-50/50 ring-2 ring-emerald-600/20"
                  : "border-stone-200 hover:border-stone-300 bg-white"
              }`}
            >
              <input
                type="radio"
                name="settlementType"
                value="SITE_FUNDS"
                checked={settlementType === "SITE_FUNDS"}
                onChange={() => setSettlementType("SITE_FUNDS")}
                className="sr-only"
              />
              <span className="font-semibold text-stone-900">
                {availablePaise === null ? "1. Direct Expense" : "1. Site Funds"}
              </span>
              <span className="mt-1 text-[11px] text-stone-500">
                {availablePaise === null ? "Record an expense paid externally" : `Deducts from available balance (${formatCurrencyInr(availablePaise)})`}
              </span>
            </label>

            <label
              className={`flex cursor-pointer flex-col rounded-lg border p-3 text-xs transition-all ${
                settlementType === "SUPERVISOR_PERSONAL"
                  ? "border-purple-600 bg-purple-50/50 ring-2 ring-purple-600/20"
                  : "border-stone-200 hover:border-stone-300 bg-white"
              }`}
            >
              <input
                type="radio"
                name="settlementType"
                value="SUPERVISOR_PERSONAL"
                checked={settlementType === "SUPERVISOR_PERSONAL"}
                onChange={() => setSettlementType("SUPERVISOR_PERSONAL")}
                className="sr-only"
              />
              <span className="font-semibold text-stone-900">
                2. Personal Money
              </span>
              <span className="mt-1 text-[11px] text-stone-500">
                Creates project expense & linked reimbursement claim
              </span>
            </label>

            <label
              className={`flex cursor-pointer flex-col rounded-lg border p-3 text-xs transition-all ${
                settlementType === "UNPAID_VENDOR"
                  ? "border-amber-600 bg-amber-50/50 ring-2 ring-amber-600/20"
                  : "border-stone-200 hover:border-stone-300 bg-white"
              }`}
            >
              <input
                type="radio"
                name="settlementType"
                value="UNPAID_VENDOR"
                checked={settlementType === "UNPAID_VENDOR"}
                onChange={() => setSettlementType("UNPAID_VENDOR")}
                className="sr-only"
              />
              <span className="font-semibold text-stone-900">
                3. Unpaid Vendor Bill
              </span>
              <span className="mt-1 text-[11px] text-stone-500">
                Recorded as unpaid liability for head office payment
              </span>
            </label>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          {/* Vendor Dropdown with + Add Vendor */}
          <div className="sm:col-span-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold uppercase tracking-wider text-stone-700">
                Vendor / Supplier {settlementType === "UNPAID_VENDOR" ? "*" : "(Optional)"}
              </label>
              <button
                type="button"
                onClick={onOpenAddVendor}
                className="inline-flex items-center gap-1 text-xs font-medium text-emerald-800 hover:text-emerald-900"
              >
                <Plus size={13} /> Add New Vendor
              </button>
            </div>
            <select
              name="vendorId"
              className="field mt-1 bg-white"
              value={selectedVendorId}
              onChange={(e) => onSelectVendorId(e.target.value)}
              required={settlementType === "UNPAID_VENDOR"}
            >
              <option value="">
                {settlementType === "UNPAID_VENDOR"
                  ? "Select vendor (required)"
                  : "Select vendor (or leave blank)"}
              </option>
              {vendors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name} ({v.vendorType.replaceAll("_", " ")})
                </option>
              ))}
            </select>
          </div>

          {/* Expense Type / Category */}
          {expenseTypes.length > 0 ? (
            <Field label="Expense Type *">
              <select name="expenseTypeId" className="field bg-white" required>
                <option value="">Select expense type</option>
                {expenseTypes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.code})
                  </option>
                ))}
              </select>
            </Field>
          ) : (
            <Field label="Category *">
              <select name="category" className="field bg-white" required>
                {categories.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </Field>
          )}

          <Field label="Amount (₹) *">
            <Input
              name="amount"
              required
              inputMode="decimal"
              placeholder="1250.00"
            />
          </Field>

          <Field label="Expense Date *">
            <Input
              name="expenseDate"
              type="date"
              defaultValue={localIsoDate()}
              max={localIsoDate()}
              required
            />
          </Field>

          <Field label="Project Stage (optional)">
            <select name="projectStageId" className="field bg-white">
              <option value="">Not linked to stage</option>
              {stages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>

          <div className="sm:col-span-2">
            <Field label="Description *">
              <textarea
                name="description"
                className="field min-h-20 resize-y"
                required
                maxLength={2000}
                placeholder="What was purchased or incurred?"
              />
            </Field>
          </div>

          <Field label="Payee Name (optional)">
            <Input name="payeeName" maxLength={160} placeholder="Person or shop name" />
          </Field>

          <Field label="Bill / Reference # (optional)">
            <Input name="reference" maxLength={120} placeholder="Invoice / receipt number" />
          </Field>

          <div className="sm:col-span-2">
            <Field
              label={
                settlementType === "SUPERVISOR_PERSONAL"
                  ? "Receipt / Invoice * (Recommended for reimbursement)"
                  : "Receipt / Invoice (optional)"
              }
            >
              <Input
                name="receipt"
                type="file"
                accept="image/*,.heic,.heif,.bmp,.tif,.tiff,application/pdf"
                className="h-auto py-2"
              />
            </Field>
          </div>

          <div className="sm:col-span-2 pt-2">
            <Button disabled={saving} className="w-full sm:w-auto">
              {saving ? "Recording Expense…" : "Record Site Expense"}
            </Button>
          </div>
        </div>
      </form>
    </Card>
  );
}

function EntryForm({
  title,
  submit,
  stages,
  expenseTypes = [],
  receiptRequired,
  saving,
}: {
  title: string;
  submit: (e: React.FormEvent<HTMLFormElement>) => void;
  stages: any[];
  expenseTypes?: any[];
  receiptRequired: boolean;
  saving: boolean;
}) {
  return (
    <Card className="p-5">
      <h2 className="font-semibold text-stone-900">{title}</h2>
      <form onSubmit={submit} className="mt-4 grid gap-3 sm:grid-cols-2">
        {expenseTypes.length > 0 ? (
          <Field label="Expense Type">
            <select name="expenseTypeId" className="field bg-white" required>
              <option value="">Select expense type</option>
              {expenseTypes.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name} ({t.code})
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <Field label="Category">
            <select name="category" className="field bg-white" required>
              {categories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Amount (₹)">
          <Input
            name="amount"
            required
            inputMode="decimal"
            placeholder="2500.00"
          />
        </Field>
        <Field label="Expense Date">
          <Input
            name="expenseDate"
            type="date"
            defaultValue={localIsoDate()}
            max={localIsoDate()}
            required
          />
        </Field>
        <Field label="Project Stage (optional)">
          <select name="projectStageId" className="field bg-white">
            <option value="">Not linked</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="sm:col-span-2">
          <Field label="Description">
            <textarea
              name="description"
              className="field min-h-20 resize-y"
              required
              maxLength={2000}
            />
          </Field>
        </div>
        <Field label="Reference (optional)">
          <Input name="reference" maxLength={120} />
        </Field>
        <div className="sm:col-span-2">
          <Field label="Receipt / Bill (Required)">
            <Input
              name="receipt"
              type="file"
              accept="image/*,.heic,.heif,.bmp,.tif,.tiff,application/pdf"
              required={receiptRequired}
              className="h-auto py-2"
            />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Button disabled={saving}>{saving ? "Saving…" : title}</Button>
        </div>
      </form>
    </Card>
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

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <div className="border-b border-stone-200 p-5">
      <h2 className="font-semibold text-stone-900">{children}</h2>
    </div>
  );
}

function History({
  title,
  items,
  render,
}: {
  title: string;
  items: any[];
  render: (x: any) => React.ReactNode;
}) {
  return (
    <Card>
      <SectionTitle>{title}</SectionTitle>
      {items.length ? (
        <div className="divide-y divide-stone-200">{items.map(render)}</div>
      ) : (
        <EmptyState title={`No ${title}`} />
      )}
    </Card>
  );
}

function Row({
  title,
  subtitle,
  amount,
  status,
  badgeExtra,
  action,
}: {
  title: string;
  subtitle: string;
  amount: number;
  status?: string;
  badgeExtra?: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4 p-4">
      <div className="min-w-0">
        <p className="break-words text-sm font-medium text-stone-900">{title}</p>
        <p className="mt-1 text-xs text-stone-500">{subtitle}</p>
      </div>
      <div className="shrink-0 text-right space-y-1">
        <p className="text-sm font-semibold tabular-nums text-stone-900">
          {formatCurrencyInr(amount)}
        </p>
        <div className="flex items-center justify-end gap-1.5 flex-wrap">
          {badgeExtra}
          {status && <Badge value={status} />}
        </div>
        {action}
      </div>
    </div>
  );
}
