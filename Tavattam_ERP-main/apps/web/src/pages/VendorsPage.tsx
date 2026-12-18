import {
  Building2,
  Check,
  ExternalLink,
  FileText,
  History,
  IndianRupee,
  LocateFixed,
  Loader2,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Power,
  Plus,
  RefreshCw,
  Search,
  Store,
  User,
  Wallet,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  formatCurrencyInr,
  isValidVendorPhoneNumber,
  normalizeVendorPhoneNumber,
} from "@tavattam/shared";
import { useAuth } from "../auth";
import {
  Badge,
  Button,
  Card,
  Dialog,
  Dropdown,
  EmptyState,
  ErrorNotice,
  Input,
} from "../components/ui";
import { api } from "../lib/api";
import { ConfirmDeleteDialog, DeleteButton } from "../components/ConfirmDeleteDialog";
import { VendorCreateDialog, VendorLocationSection, sortVendorTypeOptions, type VendorTypeOption } from "../components/VendorCreateDialog";
import { VendorTypeDropdown } from "../components/VendorTypeDropdown";
import { VendorSettlementDialog } from "../components/VendorSettlementDialog";
import { VendorStatementDialog } from "../components/VendorStatementDialog";
import { MapLocationPicker } from "../components/MapLocationPicker";
import { formatDate } from "../lib/dates";
import { detectCurrentLocation, LocationDetectionError } from "../lib/geolocation";
import { loadGoogleMaps, reverseGeocodeWithGoogle } from "../lib/googleMaps";

type VendorLocationValue = {
  latitude: string;
  longitude: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  googleMapsUrl: string;
};

const EMPTY_VENDOR_LOCATION: VendorLocationValue = {
  latitude: "",
  longitude: "",
  address: "",
  city: "",
  state: "",
  pincode: "",
  googleMapsUrl: "",
};

function parseVendorCoordinates(value?: string | null): Pick<VendorLocationValue, "latitude" | "longitude"> {
  if (!value) return { latitude: "", longitude: "" };
  const match = value.match(/[?&](?:q|query|ll)=(-?\d+(?:\.\d+)?)(?:,|%2c)(-?\d+(?:\.\d+)?)(?:[&#]|$)/i);
  return match ? { latitude: match[1]!, longitude: match[2]! } : { latitude: "", longitude: "" };
}

function deriveVendorAreaFields(address: string): Pick<VendorLocationValue, "city" | "state" | "pincode"> {
  const parts = address.split(",").map((part) => part.trim()).filter(Boolean);
  const pincodeMatch = address.match(/\b\d{6}\b/);
  const pincode = pincodeMatch?.[0] ?? "";
  const pinIndex = pincode ? parts.findIndex((part) => part.includes(pincode)) : -1;
  const city = pinIndex > 0 ? parts[pinIndex - 1] ?? "" : parts.length > 1 ? parts[parts.length - 2] ?? "" : "";
  const state = pinIndex >= 0
    ? (parts[pinIndex] ?? "").replace(pincode, "").trim()
    : parts.length > 0 ? parts[parts.length - 1] ?? "" : "";
  return { city, state, pincode };
}

function vendorMapsUrl(latitude: string, longitude: string): string {
  return latitude && longitude
    ? `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`
    : "";
}

function LegacyVendorLocationSection({
  value,
  onChange,
  onClear,
  required = false,
}: {
  value: VendorLocationValue;
  onChange: (value: VendorLocationValue) => void;
  onClear: () => void;
  required?: boolean;
}) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const [mapOpen, setMapOpen] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locationError, setLocationError] = useState("");
  const hasLocation = Boolean(value.latitude && value.longitude);

  useEffect(() => {
    if (!mapOpen) return;
    const collapseOnOutsideInteraction = (event: MouseEvent | FocusEvent) => {
      if (!sectionRef.current?.contains(event.target as Node)) setMapOpen(false);
    };
    document.addEventListener("mousedown", collapseOnOutsideInteraction);
    document.addEventListener("focusin", collapseOnOutsideInteraction);
    return () => {
      document.removeEventListener("mousedown", collapseOnOutsideInteraction);
      document.removeEventListener("focusin", collapseOnOutsideInteraction);
    };
  }, [mapOpen]);

  const handleCurrentLocation = async () => {
    if (locating) return;
    setLocating(true);
    setLocationError("");
    try {
      const location = await detectCurrentLocation();
      const latitude = location.latitude.toFixed(6);
      const longitude = location.longitude.toFixed(6);
      onChange({
        ...value,
        latitude,
        longitude,
        googleMapsUrl: vendorMapsUrl(latitude, longitude),
      });
      setMapOpen(true);

      try {
        await loadGoogleMaps();
        const address = await reverseGeocodeWithGoogle(location.latitude, location.longitude);
        if (address) {
          onChange({
            ...value,
            latitude,
            longitude,
            address,
            ...deriveVendorAreaFields(address),
            googleMapsUrl: vendorMapsUrl(latitude, longitude),
          });
        }
      } catch {
        // The map remains usable even when reverse geocoding is unavailable.
      }
    } catch (error) {
      setLocationError(
        error instanceof LocationDetectionError
          ? error.message
          : "Location access was denied. You can search for the shop manually in the map.",
      );
      setMapOpen(false);
    } finally {
      setLocating(false);
    }
  };

  return (
    <section ref={sectionRef} data-vendor-location="true" className="space-y-2 rounded-xl border border-[#E5EAF2] bg-[#F8FAFC] p-2 sm:col-span-2 sm:p-2.5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-xs font-semibold text-[#17243B]">
            Shop Location {required ? <span className="text-rose-500">*</span> : <span className="font-normal text-[#69768B]">(optional)</span>}
          </h3>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => void handleCurrentLocation()}
          disabled={locating}
          className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-xl border border-[#DCE3ED] bg-white px-2.5 text-xs font-semibold text-[#526174] transition-colors hover:border-[#345CF4]/50 hover:text-[#345CF4] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/25 disabled:cursor-wait disabled:opacity-60"
        >
          {locating ? <Loader2 size={14} className="animate-spin" /> : <LocateFixed size={14} />}
          Current Location
        </button>
        <button
          type="button"
          onClick={() => {
            setLocationError("");
            setMapOpen(true);
          }}
          className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-xl border border-[#DCE3ED] bg-white px-2.5 text-xs font-semibold text-[#345CF4] transition-colors hover:border-[#345CF4]/50 hover:bg-[#F5F7FB] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/25"
        >
          <MapPin size={14} /> Fetch in Map
        </button>
      </div>

      {mapOpen && (
        <div className="h-72 overflow-hidden rounded-xl sm:h-80">
          <MapLocationPicker
            key={`${value.latitude}:${value.longitude}`}
            latitude={value.latitude || null}
            longitude={value.longitude || null}
            onConfirm={(latitude, longitude, address) => {
              const nextAddress = address || value.address;
              const area = deriveVendorAreaFields(nextAddress);
              onChange({
                ...value,
                latitude,
                longitude,
                address: nextAddress,
                ...area,
                googleMapsUrl: vendorMapsUrl(latitude, longitude),
              });
            }}
          />
        </div>
      )}

      {locationError && <p className="text-[11px] leading-relaxed text-amber-700" role="status">{locationError}</p>}

      <div className="relative">
        <MapPin size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#8F9CAE]" />
        <input
          value={value.address}
          onChange={(event) => {
            const address = event.target.value;
            onChange({ ...value, address, ...deriveVendorAreaFields(address) });
          }}
          placeholder="Formatted address will appear here; you can correct it"
          aria-label="Shop location address"
          aria-required={required}
          required={required}
          className="h-9 w-full rounded-xl border border-[#E5EAF2] bg-white pl-9 pr-3 text-xs text-[#17243B] outline-none transition focus:border-[#345CF4] focus:ring-2 focus:ring-[#345CF4]/15"
        />
      </div>

      {hasLocation && (
        <div className="flex justify-end">
          <button
            type="button"
            onClick={() => {
              onClear();
              setMapOpen(false);
              setLocationError("");
            }}
            className="inline-flex min-h-8 items-center gap-1 rounded-lg px-2 font-semibold text-[#69768B] transition-colors hover:bg-white hover:text-[#17243B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/25"
          >
            <X size={13} /> Clear Location
          </button>
        </div>
      )}

      <input type="hidden" name="address" value={value.address} />
      <input type="hidden" name="city" value={value.city} />
      <input type="hidden" name="state" value={value.state} />
      <input type="hidden" name="pincode" value={value.pincode} />
      <input type="hidden" name="googleMapsUrl" value={value.googleMapsUrl} />
    </section>
  );
}

interface VendorItem {
  id: string;
  name: string;
  vendorType: string;
  vendorTypeId: string | null;
  vendorTypeName: string | null;
  description: string | null;
  shopName: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  pincode: string | null;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  gstin: string | null;
  googleMapsUrl: string | null;
  isActive: boolean;
  totalExpensesCount: number;
  purchaseCount: number;
  totalBilledPaise: number;
  totalPaidPaise: number;
  outstandingPaise: number;
  createdAt: string;
}



interface VendorHistoryItem {
  id: string;
  projectId: string;
  projectName: string;
  expenseDate: string;
  description: string;
  category: string;
  amountPaise: number;
  amountPaidPaise: number;
  outstandingPaise: number;
  paymentStatus: string;
  settlementType: string;
  payments: Array<{
    id: string;
    amountPaise: number;
    paymentDate: string;
    paymentMode: string;
    reference: string;
    notes: string;
  }>;
}

const validateVendorForm = (data: {
  address?: string;
  phone?: string;
  email?: string;
  pincode?: string;
  gstin?: string;
  googleMapsUrl?: string | null;
}, requireAddress = false): string | null => {
  if (requireAddress && !data.address?.trim()) {
    return "Shop location is required.";
  }
  if (data.phone && data.phone.trim()) {
    if (!isValidVendorPhoneNumber(data.phone)) {
      return "Enter a valid contact number using digits, spaces, +, - or parentheses.";
    }
  }
  if (data.email && data.email.trim()) {
    const cleanEmail = data.email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return "Please enter a valid email address.";
    }
  }
  if (data.pincode && data.pincode.trim()) {
    const cleanPin = data.pincode.trim();
    if (!/^\d{6}$/.test(cleanPin)) {
      return "PIN Code must be exactly 6 digits.";
    }
  }
  if (data.gstin && data.gstin.trim()) {
    const cleanGst = data.gstin.trim();
    if (!/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/i.test(cleanGst)) {
      return "Please enter a valid 15-character GSTIN (e.g. 22AAAAA0000A1Z5).";
    }
  }
  if (data.googleMapsUrl && data.googleMapsUrl.trim()) {
    const cleanUrl = data.googleMapsUrl.trim();
    try {
      const parsed = new URL(cleanUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return "Google Maps URL must start with http:// or https://";
      }
    } catch {
      return "Please enter a valid URL for Google Maps location.";
    }
  }
  return null;
};

export function VendorsPage() {
  const { user, plan } = useAuth();
  const canManage = Boolean(
    user?.role === "SUPER_ADMIN" ||
      user?.role === "ADMIN" ||
      user?.permissions.includes("vendors.manage"),
  );

  const canSettle = user?.role === "SUPER_ADMIN" || user?.role === "ADMIN" || user?.role === "OWNER" || user?.role === "ACCOUNTS" ||
    user?.role === "SITE_SUPERVISOR" || (user?.role === "CIVIL_ENGINEER" && user.permissions.includes("expenses.create"));

  const [vendors, setVendors] = useState<VendorItem[]>([]);
  const [types, setTypes] = useState<VendorTypeOption[]>([]);
  const [error, setError] = useState("");
  const [successNotice, setSuccessNotice] = useState("");
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "INACTIVE">("ALL");

  const [paymentFilter, setPaymentFilter] = useState("ALL");
  const [settlingVendor, setSettlingVendor] = useState<VendorItem | null>(null);
  const [statementVendor, setStatementVendor] = useState<VendorItem | null>(null);

  // Modals state
  const [showAddModal, setShowAddModal] = useState(false);
  const [editingVendor, setEditingVendor] = useState<VendorItem | null>(null);
  const [historyVendor, setHistoryVendor] = useState<VendorItem | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [vendorHistory, setVendorHistory] = useState<VendorHistoryItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [editingVendorLocation, setEditingVendorLocation] = useState<VendorLocationValue>(EMPTY_VENDOR_LOCATION);
  const [editedTypeId, setEditedTypeId] = useState<string>();
  const [vendorToDelete, setVendorToDelete] = useState<VendorItem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const loadVendors = async () => {
    setError("");
    try {
      const [vendorRes, typeRes] = await Promise.all([
        api<{ items: VendorItem[] }>("/admin/vendors"),
        api<{ items: VendorTypeOption[] }>("/vendor-types"),
      ]);
      setVendors(vendorRes.items);
      setTypes(typeRes.items);
    } catch (e: any) {
      setError(e.message || "Failed to load vendors");
    }
  };

  useEffect(() => {
    void loadVendors();
  }, []);

  const openHistory = async (vendor: VendorItem) => {
    setHistoryVendor(vendor);
    setHistoryLoading(true);
    try {
      const res = await api<{ items: VendorHistoryItem[] }>(
        `/vendors/${vendor.id}/history`,
      );
      setVendorHistory(res.items);
    } catch (e: any) {
      setError(e.message || "Failed to load vendor transaction history");
    } finally {
      setHistoryLoading(false);
    }
  };

  function vendorMasterType(vendor: VendorItem) {
    if (vendor.vendorTypeId) return types.find(type => type.id === vendor.vendorTypeId);
    const legacyType = vendor.vendorType.trim().toLowerCase();
    return types.find(type => type.code.toLowerCase() === legacyType)
      ?? types.find(type => type.name.trim().toLowerCase() === legacyType);
  }

  const activeTypeOptions = useMemo(() => sortVendorTypeOptions(types), [types]);
  const currentEditType = editingVendor ? vendorMasterType(editingVendor) : undefined;
  const currentEditTypeOption = currentEditType?.isActive === false ? undefined : currentEditType;
  const savedTypeOption = "saved-vendor-type";

  function openVendorEdit(vendor: VendorItem) {
    setEditingVendor(vendor);
    setEditedTypeId(undefined);
    setModalError(null);
    const coordinates = parseVendorCoordinates(vendor.googleMapsUrl);
    setEditingVendorLocation({
      ...EMPTY_VENDOR_LOCATION, ...coordinates, address: vendor.address || "",
      city: vendor.city || "", state: vendor.state || "", pincode: vendor.pincode || "", googleMapsUrl: vendor.googleMapsUrl || "",
    });
    void api<{ items: VendorTypeOption[] }>("/vendor-types")
      .then(({ items }) => setTypes(items))
      .catch(reason => setModalError(reason instanceof Error ? reason.message : "Unable to load vendor types."));
  }

  const handleEditVendor = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editingVendor) return;
    setSaving(true);
    setError("");
    setModalError(null);
    const form = new FormData(e.currentTarget);
    const selectedType = editedTypeId && types.find(type => type.id === editedTypeId && type.isActive !== false);
    if (editedTypeId && !selectedType) {
      setModalError("Select an active vendor type.");
      setSaving(false);
      return;
    }
    const payload = {
      name: String(form.get("name") || "").trim(),
      ...(selectedType && { vendorType: selectedType.code, vendorTypeId: selectedType.id }),
      contactPerson: form.get("contactPerson") ? String(form.get("contactPerson")).trim() : undefined,
      phone: form.get("phone") ? normalizeVendorPhoneNumber(String(form.get("phone"))) : undefined,
      email: form.get("email") ? String(form.get("email")).trim() : undefined,
      address: form.get("address") ? String(form.get("address")).trim() : undefined,
      city: form.get("city") ? String(form.get("city")).trim() : undefined,
      state: form.get("state") ? String(form.get("state")).trim() : undefined,
      pincode: form.get("pincode") ? String(form.get("pincode")).trim() : undefined,
      gstin: form.get("gstin") ? String(form.get("gstin")).trim().toUpperCase() : undefined,
      googleMapsUrl: editingVendorLocation.googleMapsUrl || (editingVendor.googleMapsUrl ? null : undefined),
      // Notes are intentionally not editable in this compact form, but must be preserved.
      description: editingVendor.description ?? undefined,
    };

    const valErr = validateVendorForm(payload);
    if (valErr) {
      setModalError(valErr);
      setSaving(false);
      return;
    }

    try {
      await api(`/admin/vendors/${editingVendor.id}`, {
        method: "PATCH",
        body: JSON.stringify(payload),
      });
      setEditingVendor(null);
      await loadVendors();
    } catch (e: any) {
      setModalError(e.message || "Failed to update vendor");
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (vendor: VendorItem) => {
    const nextStatus = !vendor.isActive;
    const actionLabel = nextStatus ? "activate" : "deactivate";
    if (
      !window.confirm(
        `Are you sure you want to ${actionLabel} vendor "${vendor.name}"?`,
      )
    )
      return;

    try {
      await api(`/admin/vendors/${vendor.id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ isActive: nextStatus }),
      });
      setEditingVendor((current) => current?.id === vendor.id ? { ...current, isActive: nextStatus } : current);
      await loadVendors();
    } catch (e: any) {
      setError(e.message || `Failed to ${actionLabel} vendor`);
    }
  };

  // Filtered vendors
  const filteredVendors = vendors.filter((v) => {
    if (search.trim()) {
      const q = search.toLowerCase();
      const matchName = v.name.toLowerCase().includes(q);
      const matchShop = (v.shopName || "").toLowerCase().includes(q);
      const matchPerson = (v.contactPerson || "").toLowerCase().includes(q);
      const matchPhone = (v.phone || "").toLowerCase().includes(q);
      const matchCity = (v.city || "").toLowerCase().includes(q);
      const matchGst = (v.gstin || "").toLowerCase().includes(q);
      const matchDesc = (v.description || "").toLowerCase().includes(q);
      const matchType = (v.vendorTypeName || v.vendorType || "")
        .toLowerCase()
        .includes(q);
      if (
        !matchName &&
        !matchShop &&
        !matchPerson &&
        !matchPhone &&
        !matchCity &&
        !matchGst &&
        !matchDesc &&
        !matchType
      )
        return false;
    }
    if (typeFilter !== "ALL") {
      if (vendorMasterType(v)?.id !== typeFilter)
        return false;
    }
    if (statusFilter === "ACTIVE" && !v.isActive) return false;
    if (statusFilter === "INACTIVE" && v.isActive) return false;
    if (paymentFilter === "PENDING" && v.outstandingPaise <= 0) return false;
    if (paymentFilter === "SETTLED" && (v.purchaseCount === 0 || v.outstandingPaise !== 0)) return false;
    if (paymentFilter === "NO_PURCHASES" && v.purchaseCount !== 0) return false;
    return true;
  });

  function statementAction(vendor: VendorItem) {
    return (
      <button type="button" aria-label="View Statement" title="View Statement" onClick={() => setStatementVendor(vendor)}
        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[#345CF4] hover:bg-[#F5F7FB] focus-visible:ring-2 focus-visible:ring-[#345CF4]/25">
        <FileText size={16} aria-hidden="true" />
      </button>
    );
  }

  function settlementAction(vendor: VendorItem) {
    return plan?.features.includes("money_management") && canSettle && (
      <button type="button" aria-label="Settle Payment" title="Settle Payment"
        disabled={vendor.outstandingPaise <= 0} onClick={() => setSettlingVendor(vendor)}
        className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-[#345CF4] hover:bg-[#F5F7FB] focus-visible:ring-2 focus-visible:ring-[#345CF4]/25 disabled:text-stone-400 disabled:hover:bg-transparent">
        <Wallet size={16} aria-hidden="true" />
      </button>
    );
  }

  // Aggregated totals
  const totalVendors = vendors.length;
  const activeVendorsCount = vendors.filter((v) => v.isActive).length;
  const totalBilled = vendors.reduce((acc, v) => acc + (v.totalBilledPaise || 0), 0);
  const totalPaid = vendors.reduce((acc, v) => acc + (v.totalPaidPaise || 0), 0);
  const totalOutstanding = vendors.reduce(
    (acc, v) => acc + (v.outstandingPaise || 0),
    0,
  );

  return (
    <section className="space-y-4 lg:space-y-5">
      {/* Page Header */}
      <div className="flex flex-row items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#17243B] sm:text-3xl">Vendors</h1>
          <p className="mt-1 text-xs font-medium text-[#69768B] lg:hidden">{activeVendorsCount} active vendors</p>
        </div>
        {canManage && (
          <Button onClick={() => {
            setShowAddModal(true);
          }} className="h-9 shrink-0 px-3 text-xs font-bold sm:h-10 sm:px-4 sm:text-sm">
            <Plus size={16} /> Add Vendor
          </Button>
        )}
      </div>

      {error && <ErrorNotice message={error} />}

      {successNotice && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800">
          <span>{successNotice}</span>
          <button type="button" onClick={() => setSuccessNotice("")} aria-label="Dismiss success message">×</button>
        </div>
      )}

      {/* Summary Stats Cards */}
      <div className="hidden grid-cols-2 gap-4 sm:grid-cols-4 lg:grid">
        <Card className="p-5 border border-[#E5EAF2] rounded-2xl bg-white shadow-xs transition-all hover:border-[#D5DFEC] hover:-translate-y-0.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Active Vendors
          </p>
          <p className="mt-1 text-2xl font-bold text-stone-900">
            {activeVendorsCount}{" "}
            <span className="text-xs font-normal text-stone-500">
              / {totalVendors} total
            </span>
          </p>
        </Card>
        <Card className="p-4 border-stone-200">
          <p className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Total Invoiced
          </p>
          <p className="mt-1 text-2xl font-bold text-stone-900">
            {formatCurrencyInr(totalBilled)}
          </p>
        </Card>
        <Card className="p-4 border-stone-200">
          <p className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Total Paid
          </p>
          <p className="mt-1 text-2xl font-bold text-emerald-800">
            {formatCurrencyInr(totalPaid)}
          </p>
        </Card>
        <Card className="p-4 border-stone-200">
          <p className="text-xs font-semibold uppercase tracking-wider text-stone-500">
            Total Outstanding
          </p>
          <p className="mt-1 text-2xl font-bold text-amber-700">
            {formatCurrencyInr(totalOutstanding)}
          </p>
        </Card>
      </div>

      <div className="space-y-3 lg:hidden">
        <Card className="border-[#0052FF] bg-[#0052FF] p-4 text-white shadow-[0_8px_24px_rgba(0,82,255,0.18)]">
          <div className="flex items-start justify-between gap-3">
            <div><p className="text-xs font-semibold text-blue-100">Total invoiced</p><p className="mt-2 text-2xl font-bold tabular-nums">{formatCurrencyInr(totalBilled)}</p></div>
            <span className="grid h-10 w-10 place-items-center rounded-xl bg-white/10 text-blue-100"><IndianRupee size={19} /></span>
          </div>
          <div className="mt-4 flex items-center justify-between border-t border-white/15 pt-3 text-xs"><span className="text-blue-100/80">Active vendors</span><span className="font-semibold">{activeVendorsCount} / {totalVendors}</span></div>
        </Card>
        <div className="grid grid-cols-2 gap-3">
          <Card className="p-3.5"><p className="text-xs font-medium text-[#69768B]">Total paid</p><p className="mt-2 text-lg font-bold tabular-nums text-emerald-600">{formatCurrencyInr(totalPaid)}</p></Card>
          <Card className="p-3.5"><p className="text-xs font-medium text-[#69768B]">Outstanding</p><p className="mt-2 text-lg font-bold tabular-nums text-amber-600">{formatCurrencyInr(totalOutstanding)}</p></Card>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-[minmax(0,1.35fr)_repeat(3,minmax(0,1fr))] [&>*]:min-w-0">
        <div className="relative min-w-0">
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" aria-hidden="true" />
          <Input type="search" aria-label="Search Vendor" placeholder="Search Vendor" value={search}
            onChange={event => setSearch(event.target.value)} className="h-10 pl-9" />
        </div>
        <Dropdown ariaLabel="Vendor Type" value={typeFilter} onChange={setTypeFilter}
          options={[{ value: "ALL", label: "All Vendor Types" }, ...activeTypeOptions]} />
        <Dropdown ariaLabel="Vendor Status" value={statusFilter} onChange={value => setStatusFilter(value as typeof statusFilter)}
          options={[{ value: "ALL", label: "All Statuses" }, { value: "ACTIVE", label: "Active Only" }, { value: "INACTIVE", label: "Inactive Only" }]} />
        <Dropdown ariaLabel="Payments" value={paymentFilter} onChange={setPaymentFilter}
          options={[
            { value: "ALL", label: "All Payments" }, { value: "PENDING", label: "Pending" },
            { value: "SETTLED", label: "Settled" }, { value: "NO_PURCHASES", label: "No Purchases" },
          ]} />
        {(search || typeFilter !== "ALL" || statusFilter !== "ALL" || paymentFilter !== "ALL") && <Button type="button" variant="secondary"
          className="col-span-2 h-8 justify-self-start px-2 text-xs sm:hidden"
          onClick={() => { setSearch(""); setTypeFilter("ALL"); setStatusFilter("ALL"); setPaymentFilter("ALL"); }}>Clear filters</Button>}
      </div>

      {/* Vendors Table */}
      <Card className="hidden overflow-hidden border-stone-200 lg:block">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm min-w-[800px]">
            <thead className="border-b border-stone-200 bg-stone-50 text-xs font-semibold uppercase tracking-wider text-stone-600">
              <tr>
                <th className="px-5 py-3">Vendor</th>
                <th className="px-5 py-3">Type</th>
                <th className="px-5 py-3 text-center">Status</th>
                <th className="px-5 py-3 text-right">Total Invoiced</th>
                <th className="px-5 py-3 text-right">Settled</th>
                <th className="px-5 py-3 text-right">Outstanding</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {filteredVendors.length > 0 ? (
                filteredVendors.map((vendor) => (
                  <tr
                    key={vendor.id}
                    className="hover:bg-stone-50/70 transition-colors"
                  >
                    <td className="px-5 py-3.5">
                      <div className="font-semibold text-stone-900">
                        {vendor.name}
                      </div>
                      {vendor.shopName && (
                        <div className="text-xs text-stone-700 font-medium flex items-center gap-1 mt-0.5">
                          <Store size={12} className="text-stone-400 shrink-0" />
                          <span>{vendor.shopName}</span>
                        </div>
                      )}
                      {(vendor.contactPerson || vendor.phone || vendor.city) && (
                        <div className="text-xs text-stone-500 flex flex-wrap items-center gap-x-2 mt-0.5">
                          {vendor.contactPerson && (
                            <span>{vendor.contactPerson}</span>
                          )}
                          {vendor.phone && (
                            <span className="font-mono text-stone-600">{vendor.phone}</span>
                          )}
                          {vendor.city && (
                            <span className="text-stone-400">({vendor.city})</span>
                          )}
                        </div>
                      )}
                      {vendor.gstin && (
                        <div className="text-[10px] text-stone-500 font-mono mt-0.5">
                          GSTIN: <span className="text-stone-700 font-semibold">{vendor.gstin}</span>
                        </div>
                      )}
                      {vendor.description && (
                        <div className="text-[11px] text-stone-400 truncate max-w-xs mt-0.5" title={vendor.description}>
                          {vendor.description}
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <span className="inline-flex items-center rounded-md bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-800">
                        {vendor.vendorTypeName || vendor.vendorType.replaceAll("_", " ")}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-center whitespace-nowrap">
                      {vendor.isActive ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 ring-1 ring-inset ring-emerald-600/20">
                          Active
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-xs font-medium text-stone-600 ring-1 ring-inset ring-stone-500/20">
                          Inactive
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3.5 text-right font-medium text-stone-900 whitespace-nowrap">
                      {formatCurrencyInr(vendor.totalBilledPaise)}
                    </td>
                    <td className="px-5 py-3.5 text-right font-medium text-emerald-800 whitespace-nowrap">
                      {formatCurrencyInr(vendor.totalPaidPaise)}
                    </td>
                    <td className="px-5 py-3.5 text-right font-bold whitespace-nowrap">
                      {vendor.outstandingPaise > 0 ? (
                        <span className="text-amber-800">
                          {formatCurrencyInr(vendor.outstandingPaise)}
                        </span>
                      ) : (
                        <span className="text-stone-400">₹0</span>
                      )}
                    </td>
                    <td className="px-5 py-3.5 text-center whitespace-nowrap">
                      <div className="flex items-center justify-center gap-2">
                        {statementAction(vendor)}
                        {settlementAction(vendor)}
                        {canManage && (
                          <>
                            <Button
                              variant="ghost"
                              className="h-8 w-8 justify-center p-0"
                              onClick={() => openVendorEdit(vendor)}
                              title="Edit vendor"
                              aria-label={`Edit ${vendor.name}`}
                            >
                              <Pencil size={16} aria-hidden="true" />
                            </Button>
                              {user?.role === "SUPER_ADMIN" && (
                                <DeleteButton
                                  onClick={() => {
                                    setDeleteError(null);
                                    setVendorToDelete(vendor);
                                  }}
                                  title={`Delete ${vendor.name}`}
                                  label=""
                                  iconSize={16}
                                  className="h-8 w-8 justify-center gap-0 p-0"
                                />
                              )}
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td
                    colSpan={7}
                    className="px-5 py-10 text-center text-xs text-stone-500"
                  >
                    No vendors match the specified filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="space-y-3 lg:hidden">
        {filteredVendors.length > 0 ? filteredVendors.map((vendor) => (
          <article key={vendor.id} className="rounded-2xl border border-[#E5EAF2] bg-white p-3">
            <div className="flex items-start gap-3">
              <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-blue-100 text-sm font-bold text-[#2347B8]">{vendor.name.slice(0, 2).toUpperCase()}</div>
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0"><p className="break-words text-sm font-semibold text-[#17243B]">{vendor.name}</p><p className="mt-0.5 break-words text-xs text-[#69768B]">{vendor.vendorTypeName || vendor.vendorType.replaceAll("_", " ")}</p></div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {statementAction(vendor)}
                    {settlementAction(vendor)}
                    {canManage && <button type="button" className="grid h-9 w-9 place-items-center rounded-lg border border-stone-200 text-stone-500" onClick={() => openVendorEdit(vendor)} title="Edit vendor" aria-label={`Edit ${vendor.name}`}><Pencil size={16} /></button>}
                    {canManage && user?.role === "SUPER_ADMIN" && <DeleteButton onClick={() => { setDeleteError(null); setVendorToDelete(vendor); }} title={`Delete ${vendor.name}`} label="" iconSize={16} className="h-9 w-9 justify-center gap-0 p-0" />}
                  </div>
                </div>
                <div className="mt-1.5"><span className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-semibold ${vendor.isActive ? "bg-emerald-50 text-emerald-700" : "bg-stone-100 text-stone-600"}`}>{vendor.isActive ? "Active" : "Inactive"}</span></div>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-[minmax(0,1fr)_minmax(128px,0.8fr)] items-start gap-3 text-xs text-stone-600">
              <div className="min-w-0 space-y-1.5"><div className="flex min-w-0 items-center gap-2"><User size={14} className="shrink-0 text-stone-400" /><span className="min-w-0 break-words">{vendor.contactPerson || "No contact person"}</span></div><div className="flex min-w-0 items-center gap-2"><Phone size={14} className="shrink-0 text-stone-400" /><span className="min-w-0 break-words">{vendor.phone || "No phone number"}</span></div><div className="flex min-w-0 items-start gap-2"><MapPin size={14} className="mt-0.5 shrink-0 text-stone-400" /><span className="min-w-0 break-words">{vendor.city || vendor.address || "Location not added"}</span></div></div>
              <div className="min-w-0 space-y-2 rounded-xl bg-[#EEF4FF] p-2.5"><div className="flex items-center justify-between gap-2"><span className="min-w-0 text-[10px] text-[#69768B]">Invoiced</span><span className="shrink-0 text-right text-xs font-semibold tabular-nums text-[#17243B]">{formatCurrencyInr(vendor.totalBilledPaise)}</span></div><div className="flex items-center justify-between gap-2"><span className="min-w-0 text-[10px] text-[#69768B]">Paid</span><span className="shrink-0 text-right text-xs font-semibold tabular-nums text-emerald-700">{formatCurrencyInr(vendor.totalPaidPaise)}</span></div><div className="flex items-center justify-between gap-2"><span className="min-w-0 text-[10px] text-[#69768B]">Outstanding</span><span className="shrink-0 text-right text-xs font-semibold tabular-nums text-amber-700">{formatCurrencyInr(vendor.outstandingPaise)}</span></div></div>
            </div>
          </article>
        )) : <EmptyState title="No vendors found" />}
      </div>

      {statementVendor && <VendorStatementDialog key={statementVendor.id} vendor={statementVendor}
        onClose={() => setStatementVendor(null)} />}

      {settlingVendor && <VendorSettlementDialog key={settlingVendor.id} vendor={settlingVendor}
        onClose={() => setSettlingVendor(null)} onPaid={() => void loadVendors()} />}

      {/* Add Vendor Modal */}
      <VendorCreateDialog
        open={showAddModal}
        onClose={() => setShowAddModal(false)}
        onCreated={async () => {
          setShowAddModal(false);
          await loadVendors();
        }}
      />

      {/* Edit Vendor Modal */}
      {editingVendor && (
        <Dialog
          open
          title="Edit Vendor Details"
          className="w-[min(48rem,calc(100%-2rem))]"
          contentClassName="p-4 sm:p-5"
          onClose={() => {
            setEditingVendor(null);
            setModalError(null);
            setEditingVendorLocation(EMPTY_VENDOR_LOCATION);
          }}
        >
          <div className="w-full min-w-0 space-y-2">
            {modalError && <ErrorNotice message={modalError} />}
            <form onSubmit={handleEditVendor} className="space-y-2">
              <div className="max-h-[70vh] min-w-0 space-y-2 overflow-y-auto overflow-x-hidden">
                <div className="grid min-w-0 grid-cols-1 gap-2.5 text-xs [&>div]:min-w-0 sm:grid-cols-2">
                  {/* Vendor Name * */}
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#526174]">
                      Vendor Name *
                    </label>
                    <Input
                      name="name"
                      required
                      defaultValue={editingVendor.name}
                      className="box-border min-w-0 h-9 text-xs focus:!border-[#345CF4] focus:!outline-none focus:!ring-0 focus:!ring-offset-0"
                    />
                  </div>

                  {/* Vendor Type * */}
                  <div>
                    <label htmlFor="edit-vendor-type" className="mb-1 block text-[11px] font-semibold text-[#526174]">
                      Vendor Type *
                    </label>
                    <VendorTypeDropdown id="edit-vendor-type"
                      value={editedTypeId ?? currentEditTypeOption?.id ?? savedTypeOption}
                      options={currentEditTypeOption ? activeTypeOptions : [
                        { value: savedTypeOption, label: editingVendor.vendorTypeName || editingVendor.vendorType.replaceAll("_", " ") },
                        ...activeTypeOptions,
                      ]}
                      placeholder="Select Vendor Type" disabled={saving}
                      onChange={value => setEditedTypeId(value === savedTypeOption || value === currentEditTypeOption?.id ? undefined : value)}
                    />
                  </div>

                  {/* Contact Person Name */}
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#526174]">
                      Contact Person Name
                    </label>
                    <Input
                      name="contactPerson"
                      defaultValue={editingVendor.contactPerson || ""}
                      placeholder="e.g. Ramesh Kumar"
                      className="box-border min-w-0 h-9 text-xs focus:!border-[#345CF4] focus:!outline-none focus:!ring-0 focus:!ring-offset-0"
                    />
                  </div>

                  {/* Contact Number */}
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#526174]">
                      Contact Number
                    </label>
                    <Input
                      name="phone"
                      type="tel"
                      defaultValue={editingVendor.phone || ""}
                      placeholder="e.g. +91 98765 43210 or 044-2345 6789"
                      className="box-border min-w-0 h-9 text-xs font-mono focus:!border-[#345CF4] focus:!outline-none focus:!ring-0 focus:!ring-offset-0"
                    />
                  </div>

                  {/* Email Address */}
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#526174]">
                      Email Address
                    </label>
                    <Input
                      name="email"
                      type="email"
                      defaultValue={editingVendor.email || ""}
                      placeholder="e.g. vendor@example.com"
                      className="box-border min-w-0 h-9 text-xs focus:!border-[#345CF4] focus:!outline-none focus:!ring-0 focus:!ring-offset-0"
                    />
                  </div>

                  {/* GSTIN */}
                  <div>
                    <label className="mb-1 block text-[11px] font-semibold text-[#526174]">
                      GSTIN
                    </label>
                    <Input
                      name="gstin"
                      maxLength={15}
                      defaultValue={editingVendor.gstin || ""}
                      placeholder="e.g. 33AAAAA0000A1Z5"
                      className="box-border min-w-0 h-9 text-xs uppercase font-mono focus:!border-[#345CF4] focus:!outline-none focus:!ring-0 focus:!ring-offset-0"
                    />
                  </div>

                  <VendorLocationSection
                    value={editingVendorLocation}
                    onChange={setEditingVendorLocation}
                    onClear={() => setEditingVendorLocation(EMPTY_VENDOR_LOCATION)}
                  />

                </div>
              </div>

              <div className="border-t border-[#E5EAF2] pt-2">
                <div className="flex items-center gap-1.5">
                  <Button type="button" variant="ghost" className="h-8 gap-1.5 px-2 text-xs" onClick={() => void openHistory(editingVendor)} title="View transaction history">
                    <History size={16} aria-hidden="true" /> History
                  </Button>
                  {canManage && <Button type="button" variant="ghost" className={`h-8 gap-1.5 px-2 text-xs ${editingVendor.isActive ? "text-red-700 hover:bg-red-50 hover:text-red-800" : "text-emerald-700 hover:bg-emerald-50 hover:text-emerald-800"}`} onClick={() => void handleToggleStatus(editingVendor)} title={editingVendor.isActive ? "Deactivate vendor" : "Activate vendor"}>
                    <Power size={16} aria-hidden="true" /> {editingVendor.isActive ? "Deactivate" : "Activate"}
                  </Button>}
                </div>
                <div className="mt-2 flex justify-end gap-2 border-t border-[#E5EAF2] pt-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setEditingVendor(null);
                    setModalError(null);
                    setEditingVendorLocation(EMPTY_VENDOR_LOCATION);
                  }}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving ? "Updating…" : "Update Vendor"}
                </Button>
                </div>
              </div>
            </form>
          </div>
        </Dialog>
      )}

      {/* Delete Vendor Confirmation */}
      <ConfirmDeleteDialog
        open={Boolean(vendorToDelete)}
        onClose={() => {
          setVendorToDelete(null);
          setDeleteError(null);
        }}
        recordName={vendorToDelete?.name}
        recordType="vendor"
        warningMessage="Vendors with recorded expenses, liabilities, or payment history cannot be deleted to preserve financial audit trail."
        loading={isDeleting}
        error={deleteError}
        onConfirm={async () => {
          if (!vendorToDelete) return;
          setIsDeleting(true);
          setDeleteError(null);
          try {
            await api(`/vendors/${vendorToDelete.id}`, { method: "DELETE" });
            setVendorToDelete(null);
            await loadVendors();
          } catch (err: any) {
            setDeleteError(err.message || "Failed to delete vendor");
          } finally {
            setIsDeleting(false);
          }
        }}
      />

      {/* Vendor Transaction History & Profile Modal */}
      {historyVendor && (
        <Dialog
          open
          title={`${historyVendor.name} — Vendor Details & History`}
          onClose={() => setHistoryVendor(null)}
        >
          <div className="space-y-4 max-w-3xl">
            {/* Vendor Profile & Shop Details Card */}
            <div className="rounded-xl border border-stone-200 bg-stone-50/70 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-stone-200">
                <div>
                  <h4 className="text-base font-bold text-stone-900 flex items-center gap-1.5">
                    {historyVendor.name}
                  </h4>
                  {historyVendor.shopName && (
                    <p className="text-xs text-stone-600 font-medium flex items-center gap-1 mt-0.5">
                      <Store size={13} className="text-stone-400" />
                      {historyVendor.shopName}
                    </p>
                  )}
                </div>
                <span className="inline-flex items-center rounded-md bg-stone-100 px-2.5 py-0.5 text-xs font-semibold text-stone-800">
                  {historyVendor.vendorTypeName || historyVendor.vendorType.replaceAll("_", " ")}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 text-xs">
                {/* Contact Person */}
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-400 block">
                    Contact Person
                  </span>
                  <span className="font-medium text-stone-800 mt-0.5 block">
                    {historyVendor.contactPerson || "—"}
                  </span>
                </div>

                {/* Contact Phone */}
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-400 block">
                    Contact Number
                  </span>
                  {historyVendor.phone ? (
                    <a
                      href={`tel:${historyVendor.phone}`}
                      className="font-medium text-blue-600 hover:underline flex items-center gap-1 mt-0.5 font-mono"
                    >
                      <Phone size={12} className="shrink-0" />
                      {historyVendor.phone}
                    </a>
                  ) : (
                    <span className="text-stone-400 mt-0.5 block">—</span>
                  )}
                </div>

                {/* Email */}
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-400 block">
                    Email Address
                  </span>
                  {historyVendor.email ? (
                    <a
                      href={`mailto:${historyVendor.email}`}
                      className="font-medium text-blue-600 hover:underline flex items-center gap-1 mt-0.5 truncate"
                    >
                      <Mail size={12} className="shrink-0" />
                      <span className="truncate">{historyVendor.email}</span>
                    </a>
                  ) : (
                    <span className="text-stone-400 mt-0.5 block">—</span>
                  )}
                </div>

                {/* Location / Address */}
                <div className="sm:col-span-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-400 block">
                    Shop Location / Address
                  </span>
                  <span className="text-stone-800 mt-0.5 block">
                    {historyVendor.address
                      ? `${historyVendor.address}${historyVendor.city ? `, ${historyVendor.city}` : ""}${
                          historyVendor.state ? `, ${historyVendor.state}` : ""
                        }${historyVendor.pincode ? ` - ${historyVendor.pincode}` : ""}`
                      : historyVendor.city || historyVendor.state
                      ? `${historyVendor.city || ""}${historyVendor.state ? `, ${historyVendor.state}` : ""}`
                      : "—"}
                  </span>
                </div>

                {/* GSTIN */}
                <div>
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-400 block">
                    GSTIN
                  </span>
                  <span className="font-mono font-medium text-stone-800 mt-0.5 block">
                    {historyVendor.gstin || "—"}
                  </span>
                </div>

                {/* Google Maps Location */}
                {historyVendor.googleMapsUrl && (
                  <div className="sm:col-span-2">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-400 block">
                      Map Location
                    </span>
                    <a
                      href={historyVendor.googleMapsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline font-medium mt-0.5"
                    >
                      <MapPin size={12} className="text-red-500 shrink-0" />
                      <span>Open in Google Maps</span>
                      <ExternalLink size={11} className="shrink-0" />
                    </a>
                  </div>
                )}

                {/* Additional Notes */}
                {historyVendor.description && (
                  <div className="sm:col-span-2 md:col-span-3 pt-1 border-t border-stone-200/60">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-stone-400 block">
                      Additional Notes
                    </span>
                    <p className="text-xs text-stone-600 mt-0.5 whitespace-pre-wrap">
                      {historyVendor.description}
                    </p>
                  </div>
                )}
              </div>
            </div>

            {historyLoading ? (
              <div className="p-8 text-center text-xs text-stone-500">
                <RefreshCw size={16} className="animate-spin mx-auto mb-2 text-stone-400" />
                Loading history…
              </div>
            ) : vendorHistory.length > 0 ? (
              <div className="max-h-[60vh] overflow-y-auto divide-y divide-stone-100 border border-stone-200 rounded-md">
                {vendorHistory.map((item) => (
                  <div key={item.id} className="p-4 space-y-2 hover:bg-stone-50/50">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sm text-stone-900">
                            {item.description}
                          </span>
                          <span className="text-xs font-medium text-stone-500">
                            · {item.projectName}
                          </span>
                        </div>
                        <p className="text-xs text-stone-500 mt-0.5">
                          Date: {formatDate(item.expenseDate)} · Settlement:{" "}
                          <span className="font-medium text-stone-700">
                            {item.settlementType.replaceAll("_", " ")}
                          </span>
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-semibold text-stone-900 text-sm">
                          {formatCurrencyInr(item.amountPaise)}
                        </p>
                        <Badge value={item.paymentStatus} />
                      </div>
                    </div>

                    {/* Associated Payments */}
                    {item.payments && item.payments.length > 0 && (
                      <div className="mt-2 pl-3 border-l-2 border-emerald-500/30 text-xs space-y-1">
                        <p className="font-semibold text-stone-600">
                          Payments Made ({item.payments.length}):
                        </p>
                        {item.payments.map((p) => (
                          <div
                            key={p.id}
                            className="flex items-center justify-between text-stone-600"
                          >
                            <span>
                              {formatDate(p.paymentDate)} · {p.paymentMode}{" "}
                              {p.reference ? `(${p.reference})` : ""}
                            </span>
                            <span className="font-medium text-emerald-800">
                              {formatCurrencyInr(p.amountPaise)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="No invoices or bills found" />
            )}

            <div className="flex justify-end pt-2 border-t border-stone-200">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setHistoryVendor(null)}
              >
                Close
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </section>
  );
}
