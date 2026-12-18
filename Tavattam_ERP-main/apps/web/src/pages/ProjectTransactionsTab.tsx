import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Download,
  Eye,
  Filter,
  RefreshCw,
  Search,
} from "lucide-react";
import { useEffect, useState } from "react";
import { formatCurrencyInr } from "@tavattam/shared";
import { Badge, Button, Card, EmptyState, ErrorNotice, Input } from "../components/ui";
import { API_URL, api } from "../lib/api";

interface TransactionItem {
  id: string;
  type: "CLIENT_COLLECTION" | "COMPANY_TRANSFER" | "ENGINEER_TRANSFER" | "SITE_EXPENSE" | "SITE_EXPENSE_REVERSAL";
  date: string;
  from: string;
  to: string;
  amountPaise: number;
  status: string;
  reference: string;
  initiatedBy: string;
  paymentMode?: string | null;
  purpose?: string | null;
  receiptR2Key?: string | null;
  receiptFileName?: string | null;
  notes?: string | null;
}

export function ProjectTransactionsTab({ projectId }: { projectId: string }) {
  const [transactions, setTransactions] = useState<TransactionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [typeFilter, setTypeFilter] = useState("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedTx, setSelectedTx] = useState<TransactionItem | null>(null);

  const loadTransactions = async () => {
    setLoading(true);
    try {
      const data = await api<{ items: TransactionItem[] }>(`/projects/${projectId}/transactions`);
      setTransactions(data.items || []);
      setError("");
    } catch (err: any) {
      setError(err.message || "Failed to load transaction history");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTransactions();
  }, [projectId]);

  const filteredTransactions = transactions.filter((tx) => {
    if (typeFilter !== "ALL" && tx.type !== typeFilter) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchRef = tx.reference?.toLowerCase().includes(q);
      const matchFrom = tx.from?.toLowerCase().includes(q);
      const matchTo = tx.to?.toLowerCase().includes(q);
      const matchNotes = tx.notes?.toLowerCase().includes(q);
      const matchPurpose = tx.purpose?.toLowerCase().includes(q);
      if (!matchRef && !matchFrom && !matchTo && !matchNotes && !matchPurpose) return false;
    }
    return true;
  });

  const getTypeBadgeClass = (type: string) => {
    switch (type) {
      case "CLIENT_COLLECTION":
        return "bg-emerald-50 text-emerald-800 ring-emerald-200";
      case "COMPANY_TRANSFER":
      case "ENGINEER_TRANSFER":
        return "bg-sky-50 text-sky-800 ring-sky-200";
      case "SITE_EXPENSE":
        return "bg-stone-100 text-stone-800 ring-stone-200";
      case "SITE_EXPENSE_REVERSAL":
        return "bg-amber-50 text-amber-800 ring-amber-200";
      default:
        return "bg-stone-100 text-stone-700 ring-stone-200";
    }
  };

  const handleDownloadReceipt = async (tx: TransactionItem) => {
    if (!tx.receiptR2Key) return;
    try {
      const res = await fetch(`${API_URL}/api/projects/${projectId}/payments/${tx.id}/proof`, {
        credentials: "include",
      });
      if (!res.ok) throw new Error("Could not download receipt");
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = tx.receiptFileName || `receipt-${tx.id}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      alert(err.message || "Failed to download receipt");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 bg-white p-5 rounded-lg border border-stone-200">
        <div>
          <h2 className="text-lg font-semibold text-stone-900">Unified Transaction History</h2>
        </div>
        <Button variant="secondary" onClick={loadTransactions} disabled={loading}>
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} /> Refresh
        </Button>
      </div>

      {error && <ErrorNotice message={error} />}

      {/* Filters & Search */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-lg border border-stone-200 bg-white">
        <div className="flex flex-wrap items-center gap-2">
          <Filter size={15} className="text-stone-400" />
          <span className="text-xs font-semibold text-stone-700 uppercase tracking-wide">Filter:</span>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="field h-8 text-xs font-medium py-1 w-44"
          >
            <option value="ALL">All Transactions</option>
            <option value="CLIENT_COLLECTION">Client Collections</option>
            <option value="COMPANY_TRANSFER">Company Transfers</option>
            <option value="ENGINEER_TRANSFER">Engineer Transfers</option>
            <option value="SITE_EXPENSE">Site Expenses</option>
            <option value="SITE_EXPENSE_REVERSAL">Expense Reversals</option>
          </select>
        </div>
        <div className="relative w-full sm:w-64">
          <Input
            type="text"
            placeholder="Search ref, party, notes..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="h-8 text-xs pl-8"
          />
          <Search size={14} className="absolute left-2.5 top-2 text-stone-400" />
        </div>
      </div>

      {/* Transactions Table */}
      <Card className="overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-stone-500 text-xs">
            <RefreshCw size={18} className="animate-spin mx-auto mb-2 text-stone-400" />
            Loading transaction history…
          </div>
        ) : filteredTransactions.length === 0 ? (
          <EmptyState title="No transactions found" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-stone-50 border-b border-stone-200 text-stone-600 font-semibold uppercase tracking-wider">
                <tr>
                  <th className="px-5 py-3.5">Date</th>
                  <th className="px-5 py-3.5">Type</th>
                  <th className="px-5 py-3.5">From → To</th>
                  <th className="px-5 py-3.5">Amount</th>
                  <th className="px-5 py-3.5">Status</th>
                  <th className="px-5 py-3.5">Reference / Notes</th>
                  <th className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100 font-medium text-stone-700">
                {filteredTransactions.map((tx) => (
                  <tr key={tx.id} className="hover:bg-stone-50/50">
                    <td className="px-5 py-3.5 whitespace-nowrap text-stone-900">{tx.date}</td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <span
                        className={`inline-flex rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${getTypeBadgeClass(
                          tx.type,
                        )}`}
                      >
                        {tx.type.replaceAll("_", " ")}
                      </span>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-1.5 text-stone-900">
                        <span className="font-semibold">{tx.from}</span>
                        <ArrowRight size={12} className="text-stone-400 shrink-0" />
                        <span className="font-semibold">{tx.to}</span>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap font-bold text-stone-900">
                      {formatCurrencyInr(tx.amountPaise)}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <Badge value={tx.status} />
                    </td>
                    <td className="px-5 py-3.5 max-w-xs truncate">
                      <span className="font-mono text-stone-800">{tx.reference || "—"}</span>
                      {tx.purpose && <span className="block text-[11px] text-stone-500 truncate">{tx.purpose}</span>}
                    </td>
                    <td className="px-5 py-3.5 text-right whitespace-nowrap">
                      <Button
                        variant="secondary"
                        className="h-7 text-xs px-2.5 py-0"
                        onClick={() => setSelectedTx(tx)}
                      >
                        <Eye size={13} /> Details
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Transaction Details Modal */}
      {selectedTx && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/50 p-4 overflow-y-auto">
          <Card className="erp-modal-surface max-w-md w-full p-6 space-y-4 my-8">
            <div className="flex justify-between items-center border-b border-stone-100 pb-3">
              <div>
                <h3 className="text-base font-semibold text-stone-900">Transaction Details</h3>
                <p className="text-xs text-stone-500 font-mono mt-0.5">{selectedTx.id}</p>
              </div>
              <button
                onClick={() => setSelectedTx(null)}
                className="text-stone-400 hover:text-stone-700 text-lg font-bold"
              >
                ×
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div className="flex justify-between py-1.5 border-b border-stone-50">
                <span className="text-stone-500">Transaction Type</span>
                <span className="font-semibold text-stone-900">{selectedTx.type.replaceAll("_", " ")}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-stone-50">
                <span className="text-stone-500">Transaction Date</span>
                <span className="font-semibold text-stone-900">{selectedTx.date}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-stone-50">
                <span className="text-stone-500">Amount</span>
                <span className="font-bold text-sm text-stone-950">{formatCurrencyInr(selectedTx.amountPaise)}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-stone-50">
                <span className="text-stone-500">From (Source)</span>
                <span className="font-medium text-stone-900">{selectedTx.from}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-stone-50">
                <span className="text-stone-500">To (Destination)</span>
                <span className="font-medium text-stone-900">{selectedTx.to}</span>
              </div>
              <div className="flex justify-between py-1.5 border-b border-stone-50">
                <span className="text-stone-500">Status</span>
                <Badge value={selectedTx.status} />
              </div>
              <div className="flex justify-between py-1.5 border-b border-stone-50">
                <span className="text-stone-500">Reference Number</span>
                <span className="font-mono text-stone-800">{selectedTx.reference || "None"}</span>
              </div>
              {selectedTx.paymentMode && (
                <div className="flex justify-between py-1.5 border-b border-stone-50">
                  <span className="text-stone-500">Payment Mode</span>
                  <span className="text-stone-800">{selectedTx.paymentMode.replaceAll("_", " ")}</span>
                </div>
              )}
              {selectedTx.purpose && (
                <div className="py-1.5 border-b border-stone-50">
                  <span className="text-stone-500 block mb-0.5">Purpose / Category</span>
                  <span className="text-stone-800">{selectedTx.purpose}</span>
                </div>
              )}
              {selectedTx.notes && (
                <div className="py-1.5 border-b border-stone-50">
                  <span className="text-stone-500 block mb-0.5">Notes / Description</span>
                  <span className="text-stone-800">{selectedTx.notes}</span>
                </div>
              )}
              {selectedTx.receiptR2Key && (
                <div className="pt-2">
                  <Button
                    variant="secondary"
                    className="w-full"
                    onClick={() => handleDownloadReceipt(selectedTx)}
                  >
                    <Download size={14} /> Download Receipt Proof ({selectedTx.receiptFileName || "attachment"})
                  </Button>
                </div>
              )}
            </div>

            <div className="pt-3 border-t border-stone-100 flex justify-end">
              <Button onClick={() => setSelectedTx(null)}>Close</Button>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
