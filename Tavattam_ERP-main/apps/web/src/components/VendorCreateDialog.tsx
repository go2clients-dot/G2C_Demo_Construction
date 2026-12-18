import { useEffect, useId, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from "react";
import { X } from "lucide-react";
import { isValidVendorPhoneNumber, normalizeVendorPhoneNumber } from "@tavattam/shared";
import { api } from "../lib/api";
import { MapLocationPicker } from "./MapLocationPicker";
import { VendorTypeDropdown } from "./VendorTypeDropdown";
import { Button, Dialog, ErrorNotice, Input } from "./ui";

export interface VendorTypeOption { id: string; code: string; name: string; isActive?: boolean; }
export interface CreatedVendor { id: string; name: string; vendorType?: string; isActive?: boolean; }
export interface VendorLocationValue { latitude: string; longitude: string; address: string; city: string; state: string; pincode: string; googleMapsUrl: string; }

export const EMPTY_VENDOR_LOCATION: VendorLocationValue = { latitude: "", longitude: "", address: "", city: "", state: "", pincode: "", googleMapsUrl: "" };

export function sortVendorTypeOptions(types: VendorTypeOption[]) {
  return types
    .filter(type => type.isActive !== false)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(type => ({ value: type.id, label: type.name }));
}

function deriveVendorAreaFields(address: string): Pick<VendorLocationValue, "city" | "state" | "pincode"> {
  const parts = address.split(",").map((part) => part.trim()).filter(Boolean);
  const pincode = address.match(/\b\d{6}\b/)?.[0] ?? "";
  const pinIndex = pincode ? parts.findIndex((part) => part.includes(pincode)) : -1;
  const city = pinIndex > 0 ? parts[pinIndex - 1] ?? "" : parts.length > 1 ? parts[parts.length - 2] ?? "" : "";
  const state = pinIndex >= 0 ? (parts[pinIndex] ?? "").replace(pincode, "").trim() : parts.at(-1) ?? "";
  return { city, state, pincode };
}

function vendorMapsUrl(latitude: string, longitude: string): string {
  return latitude && longitude ? `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}` : "";
}

function validateVendorForm(data: { address?: string; phone?: string; email?: string; gstin?: string }): string | null {
  if (!data.address?.trim()) return "Shop location is required.";
  if (data.phone && !isValidVendorPhoneNumber(data.phone)) return "Enter a valid contact number using digits, spaces, +, - or parentheses.";
  if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email.trim())) return "Please enter a valid email address.";
  if (data.gstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(data.gstin.trim())) return "Please enter a valid 15-character GSTIN (e.g. 22AAAAA0000A1Z5).";
  return null;
}

export function VendorLocationSection({ value, onChange, onClear, required = true }: {
  value: VendorLocationValue;
  onChange: Dispatch<SetStateAction<VendorLocationValue>>;
  onClear: () => void;
  required?: boolean;
}) {
  const addressId = useId();
  const allowAddressAutofill = useRef(true);
  const [pickerVersion, setPickerVersion] = useState(0);
  const [addressStatus, setAddressStatus] = useState("");
  const hasLocation = Boolean(value.address || value.googleMapsUrl);

  return (
    <section data-vendor-location="true" className="space-y-2 sm:col-span-2">
      <h3 className="text-xs font-semibold text-[#17243B]">Shop Location</h3>
      <MapLocationPicker key={pickerVersion} latitude={value.latitude} longitude={value.longitude} vendorLocation
        onGeocodeStart={() => { allowAddressAutofill.current = true; setAddressStatus(""); }}
        onGeocodeError={() => {
          if (allowAddressAutofill.current) setAddressStatus("Address unavailable. Enter the shop address manually.");
        }}
        onConfirm={(latitude, longitude, address) => {
          const nextAddress = allowAddressAutofill.current ? address?.trim().slice(0, 500) : undefined;
          if (nextAddress) setAddressStatus("");
          onChange(current => {
            const samePin = Number(current.latitude) === Number(latitude) &&
              Number(current.longitude) === Number(longitude) && current.latitude !== "" && current.longitude !== "";
            return {
              ...current, latitude, longitude,
              googleMapsUrl: samePin && current.googleMapsUrl ? current.googleMapsUrl : vendorMapsUrl(latitude, longitude),
              ...(nextAddress && { address: nextAddress, ...deriveVendorAreaFields(nextAddress) }),
            };
          });
        }}
      />
      <div>
        <label htmlFor={addressId} className="mb-1 block text-[11px] font-semibold text-[#526174]">
          Shop Address {required && <span className="text-rose-500">*</span>}
        </label>
        <div className="relative">
          <Input id={addressId} name="address" value={value.address} required={required} maxLength={500}
            placeholder="Enter shop address" className="h-9 pr-9 text-xs"
            onChange={(event) => {
              allowAddressAutofill.current = false;
              setAddressStatus("");
              const address = event.target.value;
              onChange(current => ({ ...current, address, ...deriveVendorAreaFields(address) }));
            }}
          />
          {hasLocation && <button type="button" aria-label="Clear Location" title="Clear Location"
            className="absolute inset-y-0 right-1 my-auto grid h-7 w-7 place-items-center rounded-lg text-[#69768B] hover:bg-[#F5F7FB] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#345CF4]/25"
            onClick={() => { allowAddressAutofill.current = true; setAddressStatus(""); onClear(); setPickerVersion(version => version + 1); }}>
            <X size={14} />
          </button>}
        </div>
        {addressStatus && <p role="status" className="mt-1 text-xs text-amber-700">{addressStatus}</p>}
      </div>
      <input type="hidden" name="city" value={value.city} />
      <input type="hidden" name="state" value={value.state} />
      <input type="hidden" name="pincode" value={value.pincode} />
      <input type="hidden" name="googleMapsUrl" value={value.googleMapsUrl} />
    </section>
  );
}

export function VendorCreateDialog({ open, initialName = "", onClose, onCreated }: { open: boolean; initialName?: string; onClose: () => void; onCreated: (vendor: CreatedVendor) => void | Promise<void> }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [location, setLocation] = useState<VendorLocationValue>(EMPTY_VENDOR_LOCATION);
  const [types, setTypes] = useState<VendorTypeOption[]>([]);
  const [vendorTypeId, setVendorTypeId] = useState("");
  const [loadingTypes, setLoadingTypes] = useState(false);

  useEffect(() => {
    if (!open) {
      setError(null);
      setLocation(EMPTY_VENDOR_LOCATION);
      setVendorTypeId("");
      setTypes([]);
      return;
    }
    const controller = new AbortController();
    setLoadingTypes(true);
    api<{ items: VendorTypeOption[] }>("/vendor-types", { signal: controller.signal }).then(({ items }) => {
      if (!controller.signal.aborted) setTypes(items);
    }).catch(reason => {
      if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Unable to load vendor types.");
    }).finally(() => {
      if (!controller.signal.aborted) setLoadingTypes(false);
    });
    return () => controller.abort();
  }, [open]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget); const optional = (name: string) => { const value = String(form.get(name) || "").trim(); return value || undefined; };
    const selectedType = types.find(type => type.id === vendorTypeId && type.isActive !== false);
    if (!selectedType) {
      setError("Select an active vendor type.");
      return;
    }
    const payload = { name: String(form.get("name") || "").trim(), vendorType: selectedType.code, vendorTypeId: selectedType.id, contactPerson: optional("contactPerson"), phone: optional("phone"), email: optional("email"), address: optional("address"), city: optional("city"), state: optional("state"), pincode: optional("pincode"), gstin: optional("gstin")?.toUpperCase(), googleMapsUrl: optional("googleMapsUrl"), description: optional("description") };
    const validationError = validateVendorForm(payload); if (validationError) { setError(validationError); return; }
    try {
      setSaving(true); setError(null);
      const result = await api<{ vendor?: CreatedVendor } & CreatedVendor>("/vendors", { method: "POST", body: JSON.stringify({ ...payload, phone: payload.phone ? normalizeVendorPhoneNumber(payload.phone) : undefined }) });
      await onCreated(result.vendor ?? result);
    } catch (caught: any) { setError(caught?.message || "Failed to create vendor"); } finally { setSaving(false); }
  };

  return <Dialog open={open} title="Add New Company Vendor" onClose={() => { if (!saving) onClose(); }} className="w-[min(48rem,calc(100%-2rem))]" contentClassName="p-4 sm:p-5">
    <div className="w-full min-w-0 space-y-2">{error && <ErrorNotice message={error} />}<form onSubmit={handleSubmit} className="space-y-2"><div className="max-h-[70vh] min-w-0 space-y-2 overflow-y-auto overflow-x-hidden pr-1"><div className="grid min-w-0 grid-cols-1 gap-2.5 text-xs [&>div]:min-w-0 sm:grid-cols-2">
      <div><label className="mb-1 block text-[11px] font-semibold text-[#526174]">Vendor Name *</label><Input name="name" required defaultValue={initialName} placeholder="e.g. UltraTech Cement Agency" className="box-border min-w-0 h-9 text-xs focus:!border-[#345CF4] focus:!outline-none focus:!ring-0 focus:!ring-offset-0" /></div>
      <div>
        <label htmlFor="vendor-type" className="mb-1 block text-[11px] font-semibold text-[#526174]">Vendor Type *</label>
        <VendorTypeDropdown id="vendor-type" value={vendorTypeId} options={sortVendorTypeOptions(types)}
          placeholder="Select Vendor Type" onChange={setVendorTypeId} disabled={saving || loadingTypes} />
      </div>
      <div><label className="mb-1 block text-[11px] font-semibold text-[#526174]">Contact Person Name</label><Input name="contactPerson" className="box-border min-w-0 h-9 text-xs focus:!border-[#345CF4] focus:!outline-none focus:!ring-0 focus:!ring-offset-0" /></div>
      <div><label className="mb-1 block text-[11px] font-semibold text-[#526174]">Contact Number</label><Input name="phone" type="tel" className="box-border min-w-0 h-9 text-xs font-mono focus:!border-[#345CF4] focus:!outline-none focus:!ring-0 focus:!ring-offset-0" /></div>
      <div><label className="mb-1 block text-[11px] font-semibold text-[#526174]">Email Address</label><Input name="email" type="email" className="box-border min-w-0 h-9 text-xs focus:!border-[#345CF4] focus:!outline-none focus:!ring-0 focus:!ring-offset-0" /></div>
      <div><label className="mb-1 block text-[11px] font-semibold text-[#526174]">GSTIN</label><Input name="gstin" maxLength={15} className="box-border min-w-0 h-9 text-xs uppercase font-mono focus:!border-[#345CF4] focus:!outline-none focus:!ring-0 focus:!ring-offset-0" /></div>
      {open && <VendorLocationSection value={location} onChange={setLocation} onClear={() => setLocation(EMPTY_VENDOR_LOCATION)} />}
    </div></div><div className="flex justify-end gap-2 border-t border-[#E5EAF2] pt-2"><Button type="button" variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Creating…" : "Save Vendor"}</Button></div></form></div>
  </Dialog>;
}
