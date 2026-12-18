import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BOQ_FORMULA_LIBRARY, calculateBoqAlternativeQuantity, calculateBoqEstimateAdjustments, calculateBoqQuantityInBillingUnit, compatibleBoqBillingUnits, defaultBoqVariableUnit, extractBoqFormulaVariables, getBoqMeasurementMethods, validateBoqCustomFormula, type BoqEstimateAdjustments, type BoqFormulaDefinition, type BoqFormulaType } from "@tavattam/shared";
import { Check, ChevronDown, ChevronRight, Copy, Eye, FileDown, FileSpreadsheet, GripVertical, Pencil, Plus, Printer, Save, Trash2, X } from "lucide-react";
import { api, ApiClientError } from "../lib/api";
import { Button, Dialog, ErrorNotice, Input } from "../components/ui";
import { exportToExcel } from "../lib/export";
import { createBoqPdf, type BoqCompanyDetails, type BoqDocumentData } from "../lib/boq-document";
import { useBranding, type CompanyBranding } from "../branding";

const DEFAULT_BOQ_TEMPLATE = "Residential Building";
const LENGTH_FIELDS = new Set(["length", "width", "height", "depth", "thickness", "cuttingLength", "radius", "innerRadius", "outerRadius", "topLength", "topWidth"]);
const LABELS: Record<string, string> = { number: "Number", length: "Length", width: "Width / second parallel side", height: "Height", depth: "Depth / prism length", thickness: "Thickness", quantity: "Measured quantity", weight: "Weight", diameter: "Bar diameter", cuttingLength: "Cutting length", faces: "Faces", radius: "Radius", innerRadius: "Inner radius", outerRadius: "Outer radius", area: "First section area", area2: "Second section area", volume: "Volume", density: "Density", angle: "Angle", topLength: "Top length", topWidth: "Top width" };
const METHODS: { value: BoqFormulaType; label: string; fields: string[] }[] = [
  { value: "COUNT_LWH", label: "Volume", fields: ["number", "length", "width", "depth"] },
  { value: "COUNT_LW", label: "Area", fields: ["number", "length", "width"] },
  { value: "WALL_VOLUME", label: "Wall Volume", fields: ["number", "length", "height", "thickness"] },
  { value: "WALL_AREA", label: "Wall Area", fields: ["number", "length", "height", "faces"] },
  { value: "COUNT_L", label: "Running Length", fields: ["number", "length"] },
  { value: "CIRCULAR_VOLUME", label: "Circular Volume", fields: ["number", "radius", "height"] },
  { value: "REINFORCEMENT", label: "Steel Weight", fields: ["number", "cuttingLength", "diameter"] },
  { value: "DIRECT_WEIGHT", label: "Direct Weight", fields: ["weight"] },
  { value: "NUMBER", label: "Number of Units", fields: ["number"] },
  { value: "MANUAL", label: "Manual Quantity", fields: ["quantity"] },
  { value: "LUMP_SUM", label: "Lump Sum", fields: ["quantity"] },
  { value: "CUSTOM", label: "Custom arithmetic", fields: [] },
];

type InputUnit = "m" | "ft" | "in" | "cm" | "mm" | "kg" | "t";
type Measurement = { id: string; kind: "ADDITION" | "DEDUCTION"; label: string; lengthUnit: InputUnit; values: Record<string, number>; appliesToMeasurementId: string | null; calculationMode: "FORMULA" | "DIRECT"; measurementMethod?: string };
type Item = { id: string; code: string; name: string; description: string; unit: string; formulaType: BoqFormulaType; formulaExpression?: string | null; measurementFields: string[]; variableUnits?: Record<string, string>; allowsDeductions: boolean; isCustom: boolean; measurements: Measurement[]; ratePaise: number | null; materialRatePaise?: number | null; labourRatePaise?: number | null };
type Section = { code: string; name: string; items: Item[] };
type ProjectType = { id: string; name: string };
type Client = { id: string; clientCode: string; fullName: string; email: string; contactNumber: string; address?: string };
type Adjustments = BoqEstimateAdjustments;
type SavedEstimate = { id: string; referenceNumber: string; clientName: string; projectType: string; status: string; estimateDate: string; grandTotalPaise: number; updatedAt: string };
type PreviewEstimate = { id?: string; clientId: string; projectTypeId?: string | null; referenceNumber: string; clientName: string; clientEmail?: string; clientContactNumber?: string; clientAddress?: string; siteAddress?: string; projectType: string; status: string; estimateDate: string; subtotalPaise: number; grandTotalPaise: number; adjustments: Adjustments; sections: Section[] };

function numberSections(sections: Section[]) {
  return sections.map((section, index) => {
    let prefix = "";
    for (let position = index + 1; position > 0; position = Math.floor((position - 1) / 26)) {
      prefix = String.fromCharCode(65 + (position - 1) % 26) + prefix;
    }
    return { ...section, displayCode: prefix, items: section.items.map((item, itemIndex) => ({ ...item, displayCode: `${prefix}.${itemIndex + 1}` })) };
  });
}

function moveRow<T>(rows: T[], identify: (row: T) => string, source: string, target: string) {
  const from = rows.findIndex((row) => identify(row) === source);
  const to = rows.findIndex((row) => identify(row) === target);
  if (from === to || from < 0 || to < 0) return rows;
  const reordered = [...rows];
  reordered.splice(to, 0, reordered.splice(from, 1)[0]!);
  return reordered;
}

type BoqDrag = {
  startX: number; startY: number; x: number; y: number; frame: number; scroller: Element;
  parent: HTMLElement; parentTop: number; rows: { element: HTMLElement; rect: DOMRect }[]; sourceIndex: number;
  ghost?: HTMLElement; marker?: HTMLElement; target?: number;
};

const grabbingClasses = ["cursor-grabbing!", "[&_*]:cursor-grabbing!"];

function dragTarget(drag: BoqDrag) {
  const bounds = drag.parent.getBoundingClientRect();
  if (drag.x < bounds.left || drag.x > bounds.right) return -1;
  if (!drag.parent.contains(document.elementFromPoint(drag.x, drag.y))) return -1;
  // Use the original layout slots so moving cards do not change the drop target.
  const y = drag.y - bounds.top + drag.parentTop;
  return drag.rows.findIndex(({ rect }) => y >= rect.top && y <= rect.bottom);
}

function updateDragPreview(drag: BoqDrag, top: number, bottom: number) {
  const source = drag.rows[drag.sourceIndex]!;
  if (!drag.ghost) {
    const ghost = source.element.cloneNode(true) as HTMLElement;
    ghost.querySelectorAll("[id], [data-boq-sort], [data-boq-sort-id]").forEach((node) => {
      for (const attribute of ["id", "data-boq-sort", "data-boq-sort-id"]) node.removeAttribute(attribute);
    });
    ghost.removeAttribute("data-boq-sort");
    ghost.removeAttribute("data-boq-sort-id");
    ghost.inert = true;
    ghost.setAttribute("aria-hidden", "true");
    ghost.dataset.boqDragPreview = "";
    ghost.classList.add("pointer-events-none", "fixed", "left-0", "top-0", "z-[100]", "origin-top-left", "rounded-xl", "bg-white", "shadow-lg", "ring-1", "ring-blue-400");
    ghost.style.width = `${source.rect.width}px`;
    const marker = document.createElement("div");
    marker.dataset.boqDropMarker = "";
    marker.className = "pointer-events-none fixed z-[101] h-1 rounded-full bg-blue-500 shadow-sm";
    marker.style.left = `${source.rect.left}px`;
    marker.style.width = `${source.rect.width}px`;
    document.body.append(ghost, marker);
    source.element.classList.add("opacity-0");
    drag.ghost = ghost;
    drag.marker = marker;
  }
  drag.ghost.style.transform = `translate3d(${source.rect.left + drag.x - drag.startX}px, ${source.rect.top + drag.y - drag.startY}px, 0) scale(1.015)`;

  const targetIndex = dragTarget(drag);
  const target = drag.rows[targetIndex];
  const downward = targetIndex > drag.sourceIndex;
  const showMarker = target && targetIndex !== drag.sourceIndex;
  const next = drag.rows[drag.sourceIndex + 1];
  const previous = drag.rows[drag.sourceIndex - 1];
  const gap = next ? next.rect.top - source.rect.bottom : previous ? source.rect.top - previous.rect.bottom : 0;
  const offset = source.rect.height + gap;
  if (drag.target !== targetIndex) {
    drag.rows.forEach(({ element }, index) => {
      const shifting = showMarker && (downward ? index > drag.sourceIndex && index <= targetIndex : index >= targetIndex && index < drag.sourceIndex);
      if (index === drag.sourceIndex) return;
      element.classList.add("motion-safe:transition-transform", "duration-150", "ease-out");
      element.style.translate = shifting ? `0 ${downward ? -offset : offset}px` : "";
    });
    drag.target = targetIndex;
  }
  const markerY = target ? (downward ? target.rect.bottom - source.rect.height : target.rect.top) + drag.parent.getBoundingClientRect().top - drag.parentTop : 0;
  drag.marker!.hidden = !showMarker || markerY < top || markerY > bottom;
  drag.marker!.style.top = `${markerY - 2}px`;
}

function BoqDragHandle({ name, disabled, onMove }: { name: string; disabled: boolean; onMove: (target: string) => void }) {
  const drag = useRef<BoqDrag | undefined>(undefined);
  const stop = () => {
    const active = drag.current;
    if (!active) return;
    cancelAnimationFrame(active.frame);
    document.body.classList.remove(...grabbingClasses);
    if (active.ghost) {
      active.rows[active.sourceIndex]!.element.classList.remove("opacity-0");
      for (const { element } of active.rows) {
        element.classList.remove("motion-safe:transition-transform", "duration-150", "ease-out");
        element.style.removeProperty("translate");
      }
      active.ghost.remove();
      active.marker?.remove();
    }
    drag.current = undefined;
  };
  useEffect(() => stop, []);

  return <button
    type="button"
    aria-label={`Reorder ${name}`}
    title="Drag or use the up and down arrow keys to reorder"
    disabled={disabled}
    className="grid size-8 shrink-0 touch-none select-none place-items-center rounded text-slate-400 hover:bg-blue-50 hover:text-blue-700 enabled:cursor-grab enabled:active:cursor-grabbing disabled:opacity-40"
    onPointerDown={(event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      const handle = event.currentTarget;
      const source = handle.closest<HTMLElement>("[data-boq-sort]");
      const parent = source?.parentElement;
      if (!source || !parent) return;
      const rows = Array.from(parent.querySelectorAll<HTMLElement>(`:scope > [data-boq-sort="${source.dataset.boqSort}"]`)).map((element) => ({ element, rect: element.getBoundingClientRect() }));
      const sourceIndex = rows.findIndex(({ element }) => element === source);
      if (sourceIndex < 0) return;
      handle.setPointerCapture(event.pointerId);
      document.body.classList.add(...grabbingClasses);
      let scroller = handle.parentElement;
      while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
      drag.current = { startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, frame: 0, parent, parentTop: parent.getBoundingClientRect().top, rows, sourceIndex, scroller: scroller ?? document.scrollingElement ?? document.documentElement };
    }}
    onPointerMove={(event) => {
      const active = drag.current;
      if (!active || !event.isPrimary) return;
      active.x = event.clientX;
      active.y = event.clientY;
      if (active.frame || Math.abs(active.y - active.startY) < 5) return;
      const render = () => {
        if (drag.current !== active) return;
        const viewport = active.scroller === document.scrollingElement;
        const bounds = active.scroller.getBoundingClientRect();
        const top = viewport ? 0 : Math.max(0, bounds.top);
        const bottom = viewport ? window.innerHeight : Math.min(window.innerHeight, bounds.bottom);
        if (active.y < top + 48) active.scroller.scrollTop -= 12;
        else if (active.y > bottom - 64) active.scroller.scrollTop += 12;
        updateDragPreview(active, top, bottom);
        active.frame = requestAnimationFrame(render);
      };
      render();
    }}
    onPointerUp={(event) => {
      if (!event.isPrimary) return;
      const active = drag.current;
      stop();
      if (!active || Math.abs(event.clientY - active.startY) < 5) return;
      active.x = event.clientX;
      active.y = event.clientY;
      const target = active.rows[dragTarget(active)]?.element.dataset.boqSortId;
      if (target) onMove(target);
    }}
    onPointerCancel={stop}
    onLostPointerCapture={stop}
    onKeyDown={(event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      const source = event.currentTarget.closest<HTMLElement>("[data-boq-sort]");
      const target = (event.key === "ArrowUp" ? source?.previousElementSibling : source?.nextElementSibling) as HTMLElement | null | undefined;
      if (target?.dataset.boqSortId && target.dataset.boqSort === source?.dataset.boqSort) onMove(target.dataset.boqSortId);
    }}
  ><GripVertical size={15} aria-hidden="true" /></button>;
}

const blankAdjustments = (): Adjustments => ({ overheadPercent: 0, contractorProfitPercent: 0, contingencyPercent: 0, discountPercent: 0, gstPercent: 0 });
const ADJUSTMENT_FIELDS: { key: keyof Adjustments; label: string }[] = [
  { key: "overheadPercent", label: "Overhead" }, { key: "contractorProfitPercent", label: "Contractor Profit" }, { key: "contingencyPercent", label: "Contingency" }, { key: "discountPercent", label: "Discount" }, { key: "gstPercent", label: "GST" },
];
type AddItemForm = { category: string; newCategory: string; workItem: string; name: string; description: string; formulaId: string; unit: string; expression: string; variableUnits: Record<string, string>; customVariableName: string; customVariableUnit: string };
const defaultFormula = BOQ_FORMULA_LIBRARY.find((entry) => entry.id === "rectangular_area")!;
const blankCustomItem = (): AddItemForm => ({ category: "", newCategory: "", workItem: "", name: "", description: "", formulaId: defaultFormula.id, unit: defaultFormula.units[0]!, expression: defaultFormula.expression ?? "", variableUnits: { ...defaultFormula.variableUnits }, customVariableName: "", customVariableUnit: "m" });

const money = (paise: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 }).format(paise / 100);
const round = (value: number) => Math.round(value * 10000) / 10000;
const clientPricing = (estimate: Pick<PreviewEstimate, "subtotalPaise" | "adjustments">) => {
  const amounts = calculateBoqEstimateAdjustments(estimate.subtotalPaise, estimate.adjustments);
  const internalPricingPaise = amounts.overheadPaise + amounts.contractorProfitPaise;
  return { ...amounts, internalPricingPaise, pricedSubtotalPaise: estimate.subtotalPaise + internalPricingPaise, itemPriceFactor: estimate.subtotalPaise > 0 ? (estimate.subtotalPaise + internalPricingPaise) / estimate.subtotalPaise : 1 };
};
const amountInWords = (paise: number) => {
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"], tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const underThousand = (value: number): string => value < 20 ? (ones[value] ?? "") : value < 100 ? `${tens[Math.floor(value / 10)] ?? ""} ${ones[value % 10] ?? ""}`.trim() : `${ones[Math.floor(value / 100)] ?? ""} Hundred${value % 100 ? ` ${underThousand(value % 100)}` : ""}`;
  let value = Math.floor(paise / 100); if (!value) return "Zero Rupees Only"; const parts: string[] = [];
  for (const [size, label] of [[10_000_000, "Crore"], [100_000, "Lakh"], [1_000, "Thousand"]] as const) if (value >= size) { parts.push(`${underThousand(Math.floor(value / size))} ${label}`); value %= size; }
  if (value) parts.push(underThousand(value)); return `${parts.join(" ")} Rupees Only`;
};
const methodLabel = (type: BoqFormulaType) => type === "REINFORCEMENT" ? "No. × cutting length (m) × diameter² (mm) ÷ 162" : type === "COUNT_LH" ? "Vertical / concrete contact area" : type === "QUANTITY_WEIGHT" ? "Quantity × unit weight" : METHODS.find((m) => m.value === type)?.label ?? type;
const selectedMeasurementMethod = (item: Item, row: Measurement) => row.measurementMethod ? getBoqMeasurementMethods(item)?.alternatives.find(({ id }) => id === row.measurementMethod) : undefined;
const measurementMethodLabel = (item: Item, row: Measurement) => row.calculationMode === "DIRECT" ? "Direct quantity" : selectedMeasurementMethod(item, row)?.label ?? methodLabel(item.formulaType);
const measurementDetails = (item: Item, row: Measurement) => {
  const alternative = selectedMeasurementMethod(item, row);
  return Object.entries(row.values).filter(([key, value]) => value !== 0 || (alternative && !key.endsWith("Inches"))).map(([key, value]) => {
    const fieldKey = key.replace(/Inches$/, "");
    const field = alternative?.fields.find(({ key }) => key === fieldKey);
    const unit = field?.kind === "area" ? ` ${row.lengthUnit}²` : field?.kind === "length" || LENGTH_FIELDS.has(fieldKey) ? (key.endsWith("Inches") ? " in" : ` ${row.lengthUnit}`) : "";
    return `${field?.label ?? LABELS[key] ?? key}: ${value}${unit}`;
  }).join(" × ");
};

function blankMeasurement(item: Item, kind: Measurement["kind"]): Measurement {
  const values: Record<string, number> = {};
  if (item.measurementFields.includes("number")) values.number = 1;
  if (item.formulaType === "LUMP_SUM") values.quantity = 1;
  return { id: crypto.randomUUID(), kind, label: "", lengthUnit: item.formulaType === "DIRECT_WEIGHT" ? "kg" : "m", values, appliesToMeasurementId: null, calculationMode: "FORMULA" };
}

const cloneItem = (item: Item): Item => ({
  ...item,
  measurementFields: [...item.measurementFields],
  measurements: item.measurements.map((row) => ({ ...row, values: { ...row.values } })),
});

function calculateRowQuantity(item: Item, row: Measurement) {
  if (row.kind === "DEDUCTION" && row.calculationMode === "DIRECT") return round(Math.max(0, row.values.quantity ?? 0));
  if (row.measurementMethod) return calculateBoqAlternativeQuantity(item, row.measurementMethod, row.values, row.lengthUnit);
  return calculateBoqQuantityInBillingUnit(item.formulaType, row.values, row.lengthUnit, item.unit, item.formulaExpression, item.variableUnits);
}

function rowQuantity(item: Item, row: Measurement) {
  try { return calculateRowQuantity(item, row); } catch { return 0; }
}

function alternativeMeasurementError(item: Item, row: Measurement) {
  if (!row.measurementMethod) return "";
  try { calculateRowQuantity(item, row); return ""; }
  catch (error) { return error instanceof Error ? error.message : "Invalid measurement"; }
}

function totals(item: Item) {
  const additions = item.measurements.filter((row) => row.kind === "ADDITION");
  const deductions = item.measurements.filter((row) => row.kind === "DEDUCTION");
  const gross = round(additions.reduce((sum, row) => sum + rowQuantity(item, row), 0));
  const deduction = round(deductions.reduce((sum, row) => sum + rowQuantity(item, row), 0));
  const signatures = deductions.map((row) => `${row.appliesToMeasurementId ?? "item"}|${row.label.trim().toLowerCase()}|${row.calculationMode}|${row.measurementMethod ?? ""}|${row.lengthUnit}|${JSON.stringify(row.values)}`);
  const targetTotals = new Map<string, number>();
  deductions.forEach((row) => { const target = row.appliesToMeasurementId ?? "item"; targetTotals.set(target, (targetTotals.get(target) ?? 0) + rowQuantity(item, row)); });
  const targetExceeded = [...targetTotals].some(([target, value]) => target !== "item" && value > rowQuantity(item, additions.find((row) => row.id === target) ?? blankMeasurement(item, "ADDITION")) + 0.00005);
  const hasItemWide = deductions.some((row) => !row.appliesToMeasurementId);
  return { gross, deduction, net: round(Math.max(0, gross - deduction)), invalid: deduction > gross + 0.00005 || targetExceeded || new Set(signatures).size !== signatures.length, overlap: (hasItemWide && deductions.some((row) => row.appliesToMeasurementId)) || [...targetTotals].some(([target]) => deductions.filter((row) => (row.appliesToMeasurementId ?? "item") === target).length > 1) };
}

const printedMoney = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const printedQuantity = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 4 });
const printedDate = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

function clientDocumentData(source: PreviewEstimate, branding: CompanyBranding, company: BoqCompanyDetails): BoqDocumentData {
  const pricing = clientPricing(source);
  const amount = (paise: number) => printedMoney.format(paise / 100);
  let missingRates = false;
  const categories = numberSections(source.sections).flatMap((section) => {
    let subtotal = 0;
    let missingCategoryRate = false;
    const rows = section.items.flatMap((item) => {
      const { gross, net } = totals(item);
      if (gross <= 0) return [];
      const rate = item.ratePaise === null ? null : Math.round(item.ratePaise * pricing.itemPriceFactor);
      const rowAmount = item.ratePaise === null ? null : Math.round(net * item.ratePaise * pricing.itemPriceFactor);
      if (rowAmount === null) {
        missingRates = true;
        missingCategoryRate = true;
      } else {
        subtotal += rowAmount;
      }
      return [{ number: item.displayCode, name: item.name, description: item.description, unit: item.unit,
        quantity: printedQuantity.format(net), rate: rate === null ? "Pending" : amount(rate), amount: rowAmount === null ? "Pending" : amount(rowAmount) }];
    });
    return rows.length ? [{ name: `${section.displayCode}. ${section.name}`, subtotal: missingCategoryRate ? "Incomplete" : amount(subtotal), rows }] : [];
  });
  const adjustments = [
    { label: "Contingency", percent: source.adjustments.contingencyPercent, paise: pricing.contingencyPaise },
    { label: "Discount", percent: source.adjustments.discountPercent, paise: -pricing.discountPaise },
    { label: "GST", percent: source.adjustments.gstPercent, paise: pricing.gstPaise },
  ].filter(({ paise }) => paise !== 0);
  const rupees = amountInWords(pricing.grandTotalPaise);
  const paise = pricing.grandTotalPaise % 100;
  return {
    company: { ...company, name: branding.companyName, logoUrl: branding.logoUrl },
    client: { name: source.clientName, phone: source.clientContactNumber, email: source.clientEmail, address: source.clientAddress },
    reference: source.referenceNumber,
    date: printedDate.format(new Date(source.estimateDate)),
    projectType: source.projectType || "Project type not selected",
    siteAddress: source.siteAddress,
    status: source.status === "FINALIZED" && !missingRates ? "Final" : "Draft",
    missingRates,
    categories,
    summary: [
      { label: "BOQ subtotal", amount: amount(pricing.pricedSubtotalPaise) },
      ...adjustments.map(({ label, percent, paise }) => ({ label: `${label} (${percent ?? 0}%)`, amount: amount(paise) })),
      { label: "Grand total", amount: missingRates ? "Incomplete" : amount(pricing.grandTotalPaise) },
    ],
    amountInWords: missingRates ? "To be confirmed when all rates are entered." : paise
      ? `${rupees.replace(/ Only$/, "")} and ${amountInWords(paise * 100).replace(/ Rupees Only$/, "")} Paise Only`
      : rupees,
  };
}

export function BoqCalculatorPage() {
  const { branding } = useBranding();
  const [companyDetails, setCompanyDetails] = useState<BoqCompanyDetails>({});
  const [documentPreview, setDocumentPreview] = useState<{ pdfUrl: string; markup: string } | null>(null);
  const [pdfError, setPdfError] = useState("");
  const pdfFrame = useRef<HTMLIFrameElement>(null);
  const savePending = useRef(false);
  const [clients, setClients] = useState<Client[]>([]), [clientId, setClientId] = useState("");
  const [projectTypes, setProjectTypes] = useState<ProjectType[]>([]);
  const [projectType, setProjectType] = useState<ProjectType | null>(null);
  const templateRequest = useRef(0);
  const [sections, setSections] = useState<Section[]>([]), [librarySections, setLibrarySections] = useState<Section[]>([]), [openCategories, setOpenCategories] = useState<Set<string>>(new Set()), [openItems, setOpenItems] = useState<Set<string>>(new Set());
  const [draftItems, setDraftItems] = useState<Record<string, Item>>({});
  const [saved, setSaved] = useState<SavedEstimate[]>([]), [estimateId, setEstimateId] = useState<string>(), [referenceNumber, setReferenceNumber] = useState(""), [status, setStatus] = useState("DRAFT");
  const [adjustments, setAdjustments] = useState<Adjustments>(blankAdjustments);
  const [addOpen, setAddOpen] = useState(false), [reportOpen, setReportOpen] = useState(false), [internalOpen, setInternalOpen] = useState(false), [advancedRates, setAdvancedRates] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<"create" | "list">("create"), [previewEstimate, setPreviewEstimate] = useState<PreviewEstimate | null>(null);
  const [custom, setCustom] = useState(blankCustomItem);
  const [error, setError] = useState(""), [notice, setNotice] = useState(""), [busy, setBusy] = useState(false);

  const loadSaved = () => api<{ items: SavedEstimate[] }>("/boq").then((result) => setSaved(result.items)).catch(() => undefined);
  useEffect(() => {
    const boqContext = api<{ clients: Client[]; projectTypes: ProjectType[]; company?: BoqCompanyDetails }>("/boq/context");
    // BOQ access can exist without access to the Projects module.
    void api<{ items: ProjectType[] }>("/projects/types")
      .then(({ items }) => items)
      .catch(() => boqContext.then(({ projectTypes }) => projectTypes))
      .then(setProjectTypes)
      .catch((reason) => setError(reason instanceof Error ? reason.message : "Unable to load project types"));
    Promise.all([boqContext, api<{ items: SavedEstimate[] }>("/boq"), api<{ items: any[] }>("/boq/library")]).then(([context, list, library]) => {
    setClients(context.clients); setSaved(list.items); setCompanyDetails(context.company ?? {});
    setLibrarySections((current) => { const next = current.map((section) => ({ ...section, items: [...section.items] })); for (const raw of library.items) { const item: Item = { id: raw.id, code: raw.code, name: raw.name, description: raw.description, unit: raw.unit, formulaType: raw.formulaType, formulaExpression: raw.formulaExpression, measurementFields: raw.measurementFields, variableUnits: raw.variableUnits, allowsDeductions: raw.unit !== "LS", isCustom: true, measurements: [], ratePaise: null, materialRatePaise: null, labourRatePaise: null }; const target = next.find((section) => section.code === raw.categoryCode || section.name === raw.categoryName); if (target) { if (!target.items.some((entry) => entry.id === item.id)) target.items.push(item); } else next.push({ code: raw.categoryCode, name: raw.categoryName, items: [item] }); } return next; });
  }).catch((reason) => setError(reason instanceof Error ? reason.message : "Unable to load BOQ")); }, []);
  const updateItem = (id: string, updater: (item: Item) => Item) => setSections((current) => current.map((section) => ({ ...section, items: section.items.map((item) => item.id === id ? updater(item) : item) })));
  const updateDraftItem = (id: string, updater: (item: Item) => Item) => setDraftItems((current) => current[id] ? { ...current, [id]: updater(current[id]) } : current);

  const loadTemplate = async (type: ProjectType | null, updateSelection = true, preserveExisting = true) => {
    if (updateSelection && Object.keys(draftItems).length) { setError("Save or cancel the open work item before changing the project type"); return; }
    const request = ++templateRequest.current;
    if (updateSelection) setProjectType(type);
    if (updateSelection && !type) return;
    try {
      const result = await api<{ items: any[] }>(`/boq/templates/${encodeURIComponent(type?.id ?? DEFAULT_BOQ_TEMPLATE)}`);
      if (request !== templateRequest.current) return;
      const old = new Map((preserveExisting ? sections : []).flatMap((section) => section.items).map((item) => [item.code, item])); const grouped = new Map<string, Section>();
      result.items.forEach((raw) => { const item: Item = old.get(raw.code) ?? { id: crypto.randomUUID(), code: raw.code, name: raw.name, description: raw.description, unit: raw.unit, formulaType: raw.formulaType, formulaExpression: raw.formulaExpression, measurementFields: raw.measurementFields, allowsDeductions: raw.unit !== "LS", isCustom: false, measurements: [], ratePaise: null, materialRatePaise: null, labourRatePaise: null }; const section: Section = grouped.get(raw.categoryCode) ?? { code: raw.categoryCode, name: raw.categoryName, items: [] }; section.items.push(item); grouped.set(raw.categoryCode, section); });
      if (preserveExisting) sections.forEach((section) => section.items.forEach((item) => { if (!result.items.some((raw) => raw.code === item.code) && (item.isCustom || totals(item).gross > 0)) { const target: Section = grouped.get(section.code) ?? { code: section.code, name: section.name, items: [] }; target.items.push(item); grouped.set(section.code, target); } }));
      const next = [...grouped.values()]; setSections(next);
      setLibrarySections((current) => {
        const customSections = current.map((section) => ({ ...section, items: section.items.filter((item) => item.isCustom) })).filter((section) => section.items.length);
        const defaults: Section[] = next.map((section) => ({ ...section, items: section.items.filter((item) => !item.isCustom).map((item) => ({ ...cloneItem(item), measurements: [], ratePaise: null, materialRatePaise: null, labourRatePaise: null })) }));
        for (const section of customSections) { const target = defaults.find((entry) => entry.code === section.code); if (target) target.items.push(...section.items); else defaults.push(section); }
        return defaults;
      });
      setOpenCategories(new Set()); setOpenItems(new Set());
    } catch (reason) { if (request === templateRequest.current) setError(reason instanceof Error ? reason.message : "Unable to load template"); }
  };

  useEffect(() => { void loadTemplate(null, false, false); }, []);

  const cancelItem = (itemId: string) => { setDraftItems((current) => { const next = { ...current }; delete next[itemId]; return next; }); setOpenItems((current) => { const next = new Set(current); next.delete(itemId); return next; }); };
  const toggleItem = (item: Item) => {
    if (openItems.has(item.id)) { setOpenItems((current) => { const next = new Set(current); next.delete(item.id); return next; }); return; }
    if (draftItems[item.id]) { setOpenItems((current) => new Set(current).add(item.id)); return; }
    const draft = cloneItem(item);
    if (!draft.measurements.some((row) => row.kind === "ADDITION")) draft.measurements.push(blankMeasurement(draft, "ADDITION"));
    setDraftItems((current) => ({ ...current, [item.id]: draft }));
    setOpenItems((current) => new Set(current).add(item.id));
  };
  const toggleCategory = (section: Section) => {
    const closing = openCategories.has(section.code);
    setOpenCategories((current) => { const next = new Set(current); closing ? next.delete(section.code) : next.add(section.code); return next; });
    if (closing) { const itemIds = new Set(section.items.map((item) => item.id)); setOpenItems((current) => new Set([...current].filter((id) => !itemIds.has(id)))); }
  };
  const deleteCategory = (section: Section, displayCode: string) => {
    if (!window.confirm(`Remove ${displayCode}. ${section.name} and all its work items from this BOQ?`)) return;
    const itemIds = new Set(section.items.map((item) => item.id));
    setSections((current) => current.filter((entry) => entry.code !== section.code));
    setDraftItems((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !itemIds.has(id))));
    setOpenItems((current) => new Set([...current].filter((id) => !itemIds.has(id))));
    setAdvancedRates((current) => new Set([...current].filter((id) => !itemIds.has(id))));
    setOpenCategories((current) => { const next = new Set(current); next.delete(section.code); return next; });
  };
  const saveItem = (itemId: string) => {
    const draft = draftItems[itemId]; if (!draft) return;
    const displayCode = numberedSections.flatMap((section) => section.items).find((item) => item.id === itemId)?.displayCode;
    const measurementError = draft.measurements.map((row) => alternativeMeasurementError(draft, row)).find(Boolean);
    if (measurementError) { setError(`${displayCode} ${draft.name}: ${measurementError}`); return; }
    const result = totals(draft);
    if (result.invalid) { setError(`Resolve invalid or excessive deductions for ${displayCode} before saving`); return; }
    updateItem(itemId, () => cloneItem(draft)); setError(""); cancelItem(itemId);
  };
  const removeDraftRow = (itemId: string, rowId: string) => updateDraftItem(itemId, (item) => ({ ...item, measurements: item.measurements.filter((row) => row.id !== rowId && row.appliesToMeasurementId !== rowId) }));
  const deleteItem = (item: Item, displayCode: string) => {
    const hasData = totals(item).gross > 0 || item.ratePaise !== null || item.measurements.some((row) => row.label.trim() || Object.values(row.values).some((value) => value > 0));
    if (hasData && !window.confirm(`Remove ${displayCode} ${item.name} and its entered data from this BOQ?`)) return;
    setSections((current) => current.map((section) => ({ ...section, items: section.items.filter((entry) => entry.id !== item.id) })));
    cancelItem(item.id);
  };
  const moveCategory = (source: string, target: string) => setSections((current) => moveRow(current, (section) => section.code, source, target));
  const moveItem = (sectionCode: string, source: string, target: string) => setSections((current) => current.map((section) => section.code === sectionCode
    ? { ...section, items: moveRow(section.items, (item) => item.id, source, target) }
    : section));
  const numberedSections = useMemo(() => numberSections(sections), [sections]);
  const measuredItems = (numbered: ReturnType<typeof numberSections>) => numbered.flatMap((section) => section.items.map((item) => ({ section, item, totals: totals(item) }))).filter((entry) => entry.totals.gross > 0);
  const used = measuredItems(numberedSections);
  const categoryTotals = useMemo(() => new Map(sections.map((section) => [section.code, section.items.reduce((sum, item) => sum + (item.ratePaise === null ? 0 : Math.round(totals(item).net * item.ratePaise)), 0)])), [sections]);
  const subtotal = [...categoryTotals.values()].reduce((sum, value) => sum + value, 0), adjustmentAmounts = calculateBoqEstimateAdjustments(subtotal, adjustments), grandTotal = adjustmentAmounts.grandTotalPaise;
  const adjustmentAmountByKey: Record<keyof Adjustments, number> = { overheadPercent: adjustmentAmounts.overheadPaise, contractorProfitPercent: adjustmentAmounts.contractorProfitPaise, contingencyPercent: adjustmentAmounts.contingencyPaise, discountPercent: -adjustmentAmounts.discountPaise, gstPercent: adjustmentAmounts.gstPaise };

  const resetCalculator = async (keepPreview = false) => {
    setClientId(""); setProjectType(null); setEstimateId(undefined); setReferenceNumber(""); setStatus("DRAFT");
    setAdjustments(blankAdjustments()); setSections([]); setDraftItems({}); setOpenCategories(new Set()); setOpenItems(new Set()); setAdvancedRates(new Set());
    setCustom(blankCustomItem()); setAddOpen(false); setInternalOpen(false); setError(""); setNotice("");
    if (!keepPreview) { setReportOpen(false); setPreviewEstimate(null); }
    await loadTemplate(null, false, false);
  };

  const save = async (finalize: boolean, source = currentPreview()) => {
    if (savePending.current) return;
    if (source.sections === sections && Object.keys(draftItems).length) return setError("Save or cancel each open work item before saving the BOQ");
    if (!source.clientId || (!source.projectTypeId && !source.projectType)) return setError("Select a client and project type first");
    const measured = source.sections === sections ? used : measuredItems(numberSections(source.sections));
    if (!measured.length) return setError("Enter at least one measurement");
    const invalid = measured.filter((entry) => entry.totals.invalid || entry.totals.net <= 0);
    if (invalid.length) return setError(`Resolve invalid deductions in: ${invalid.map((entry) => entry.item.displayCode).join(", ")}`);
    const missingRates = measured.filter((entry) => entry.item.ratePaise === null);
    if (finalize && missingRates.length) return setError(`Enter rates for active items: ${missingRates.map((entry) => entry.item.displayCode).join(", ")}`);
    savePending.current = true;
    setBusy(true);
    setError("");
    try {
      const savedBoq = await api<any>("/boq", { method: "POST", body: JSON.stringify({
        id: source.id,
        clientId: source.clientId,
        ...(source.projectTypeId ? { projectTypeId: source.projectTypeId } : { projectType: source.projectType }),
        estimateDate: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
        status: finalize ? "FINALIZED" : "DRAFT",
        adjustments: source.adjustments,
        sections: source.sections.map((section) => ({ code: section.code, name: section.name, items: section.items.map((item) => ({ ...item, measurements: item.measurements.filter((row) => row.measurementMethod || rowQuantity(item, row) > 0) })) })),
      }) });
      await loadSaved();
      if (finalize) {
        setDocumentPreview(null);
        setPreviewEstimate(previewFromResponse(savedBoq));
        setReportOpen(true);
      }
      await resetCalculator(finalize);
      setTab("list");
      if (!finalize) setNotice(`Draft ${savedBoq.referenceNumber} saved`);
    } catch (reason) { setError(reason instanceof ApiClientError ? reason.message : "Unable to save BOQ"); }
    finally { savePending.current = false; setBusy(false); }
  };
  const hydrate = (data: any) => {
    const loaded: Section[] = data.sections.map((section: any) => ({ code: section.code, name: section.name, items: section.items.map((item: any) => ({ ...item, variableUnits: item.formulaType === "CUSTOM" ? Object.fromEntries(item.measurementFields.map((field: string) => [field, item.variableUnits?.[field] ?? defaultBoqVariableUnit(field)])) : (item.variableUnits ?? {}), allowsDeductions: item.unit !== "LS", materialRatePaise: item.materialRatePaise ?? null, labourRatePaise: item.labourRatePaise ?? null, measurements: item.measurements.map((row: any) => ({ ...row, id: row.id ?? crypto.randomUUID(), appliesToMeasurementId: row.appliesToMeasurementId ?? null, calculationMode: row.calculationMode ?? "FORMULA" })) })) }));
    templateRequest.current += 1;
    setEstimateId(data.id); setReferenceNumber(data.referenceNumber); setClientId(data.clientId); setProjectType({ id: data.projectTypeId ?? "", name: data.projectType }); setStatus("DRAFT"); setAdjustments({ ...blankAdjustments(), ...data.adjustments }); setSections(loaded);
    setLibrarySections((current) => { const next = current.map((section) => ({ ...section, items: [...section.items] })); for (const section of loaded) for (const item of section.items.filter((entry) => entry.isCustom)) { const target = next.find((entry) => entry.code === section.code); if (target && !target.items.some((entry) => entry.code === item.code && entry.name === item.name)) target.items.push({ ...cloneItem(item), measurements: [] }); else if (!target) next.push({ code: section.code, name: section.name, items: [{ ...cloneItem(item), measurements: [] }] }); } return next; });
    setDraftItems({}); setOpenCategories(new Set()); setOpenItems(new Set()); setAdvancedRates(new Set()); setError(""); window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const openEstimate = async (id: string, duplicate = false) => { setBusy(true); try { const data: any = await api(`/boq/${id}`); if (duplicate) { data.id = undefined; data.referenceNumber = ""; data.status = "DRAFT"; } hydrate(data); setTab("create"); setNotice(duplicate ? "Editable duplicate prepared" : `${data.referenceNumber} opened`); } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to open BOQ"); } finally { setBusy(false); } };
  const previewFromResponse = (data: any): PreviewEstimate => ({ id: data.id, clientId: data.clientId, projectTypeId: data.projectTypeId, referenceNumber: data.referenceNumber, clientName: data.clientName, clientEmail: data.clientEmail, clientContactNumber: data.clientContactNumber, clientAddress: data.clientAddress, siteAddress: data.siteAddress, projectType: data.projectType, status: data.status, estimateDate: data.estimateDate, subtotalPaise: data.subtotalPaise, grandTotalPaise: data.grandTotalPaise, adjustments: { ...blankAdjustments(), ...data.adjustments }, sections: data.sections.map((section: any) => ({ code: section.code, name: section.name, items: section.items.map((item: any) => ({ ...item, ratePaise: item.ratePaise ?? null, measurements: item.measurements.map((row: any) => ({ ...row, appliesToMeasurementId: row.appliesToMeasurementId ?? null, calculationMode: row.calculationMode ?? "FORMULA" })) })) })) });
  const currentPreview = (): PreviewEstimate => { const client = clients.find((entry) => entry.id === clientId); return { id: estimateId, clientId, projectTypeId: projectType?.id, referenceNumber: referenceNumber || "DRAFT PREVIEW", clientName: client?.fullName ?? "Client not selected", clientEmail: client?.email, clientContactNumber: client?.contactNumber, clientAddress: client?.address, projectType: projectType?.name ?? "", status, estimateDate: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }), subtotalPaise: subtotal, grandTotalPaise: grandTotal, adjustments, sections }; };
  const previewCurrent = () => { if (Object.keys(draftItems).length) return setError("Save or cancel each open work item before previewing"); setError(""); setPreviewEstimate(currentPreview()); setReportOpen(true); };
  const viewSaved = async (id: string) => { setBusy(true); setError(""); try { setPreviewEstimate(previewFromResponse(await api(`/boq/${id}`))); setReportOpen(true); } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to open BOQ preview"); } finally { setBusy(false); } };
  const deleteSaved = async (entry: SavedEstimate) => { if (!window.confirm(`Delete draft ${entry.referenceNumber}?`)) return; setBusy(true); try { await api(`/boq/${entry.id}`, { method: "DELETE" }); if (estimateId === entry.id) { setEstimateId(undefined); setReferenceNumber(""); } await loadSaved(); setNotice(`${entry.referenceNumber} deleted`); } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to delete draft"); } finally { setBusy(false); } };

  const addCustom = async () => {
    const categoryName = custom.category === "+ Custom Category" ? custom.newCategory.trim() : custom.category.trim();
    const sourceSections = [...sections, ...librarySections].filter((section) => section.name === categoryName);
    const sourceSection = sourceSections[0];
    const sourceItem = sourceSections.flatMap((section) => section.items).find((item) => `${item.code} · ${item.name}` === custom.workItem);
    const creatingCustomItem = custom.workItem === "+ Custom Item";
    if (!categoryName || (custom.category !== "+ Custom Category" && !sourceSection) || (!sourceItem && !creatingCustomItem)) return setError("Select a category and work item from the library");
    const formula = BOQ_FORMULA_LIBRARY.find((entry) => entry.id === custom.formulaId) ?? defaultFormula;
    if (creatingCustomItem && !custom.name.trim()) return setError("Item name is required");
    const expression = formula.id === "custom" ? custom.expression.trim() : formula.expression;
    const fields = formula.id === "custom" ? extractBoqFormulaVariables(expression ?? "") : formula.fields;
    const variableUnits = formula.formulaType === "CUSTOM" ? (formula.id === "custom" ? Object.fromEntries(fields.map((field) => [field, custom.variableUnits[field] ?? defaultBoqVariableUnit(field)])) : formula.variableUnits) : {};
    if (creatingCustomItem && formula.formulaType === "CUSTOM") { try { validateBoqCustomFormula(expression ?? "", variableUnits, custom.unit); } catch (reason) { return setError(reason instanceof Error ? reason.message : "Invalid custom formula"); } }
    const existingSection = sections.find((section) => section.name === categoryName);
    const categoryCode = existingSection?.code ?? sourceSection?.code ?? `X${Math.max(0, ...[...sections, ...librarySections].map((section) => /^X(\d+)$/.exec(section.code)?.[1]).filter(Boolean).map(Number)) + 1}`;
    const usedCodes = new Set(existingSection?.items.map((item) => item.code) ?? []);
    const sourceCode = sourceItem?.code;
    const nextNumber = Math.max(0, ...[...usedCodes].map((code) => Number(code.split(".").pop())).filter(Number.isFinite)) + 1;
    const item: Item = sourceItem ? { ...cloneItem(sourceItem), id: crypto.randomUUID(), code: sourceCode && !usedCodes.has(sourceCode) ? sourceCode : `${categoryCode}.${nextNumber}`, measurements: [], ratePaise: null, materialRatePaise: null, labourRatePaise: null }
      : { id: crypto.randomUUID(), code: `${categoryCode}.${nextNumber}`, name: custom.name.trim(), description: custom.description.trim(), unit: custom.unit, formulaType: formula.formulaType, formulaExpression: expression, measurementFields: fields, variableUnits, allowsDeductions: custom.unit !== "LS", isCustom: true, measurements: [], ratePaise: null, materialRatePaise: null, labourRatePaise: null };
    if (!sourceItem) { try { await api("/boq/library", { method: "POST", body: JSON.stringify({ categoryCode, categoryName, itemCode: item.code, name: item.name, description: item.description, unit: item.unit, formulaType: item.formulaType, formulaExpression: item.formulaExpression, measurementFields: item.measurementFields, variableUnits: item.variableUnits ?? {} }) }); } catch (reason) { return setError(reason instanceof Error ? reason.message : "Unable to save the custom item to the library"); } }
    const draft = cloneItem(item); draft.measurements = [blankMeasurement(draft, "ADDITION")];
    setSections((current) => current.some((section) => section.code === categoryCode) ? current.map((section) => section.code === categoryCode ? { ...section, items: [...section.items, item] } : section) : [...current, { code: categoryCode, name: categoryName, items: [item] }]);
    if (item.isCustom) setLibrarySections((current) => { const next = current.map((section) => ({ ...section, items: [...section.items] })); const target = next.find((section) => section.code === categoryCode); const libraryItem = { ...cloneItem(item), measurements: [] }; if (target) { if (!target.items.some((entry) => entry.name === item.name && entry.formulaExpression === item.formulaExpression)) target.items.push(libraryItem); } else next.push({ code: categoryCode, name: categoryName, items: [libraryItem] }); return next; });
    setDraftItems((current) => ({ ...current, [item.id]: draft })); setOpenCategories((current) => new Set(current).add(categoryCode)); setOpenItems((current) => new Set(current).add(item.id)); setCustom(blankCustomItem()); setError(""); setAddOpen(false);
  };

  const reportData = () => used.flatMap(({ section, item, totals: itemTotal }) => [...item.measurements.filter((row) => rowQuantity(item, row) > 0).map((row) => ({ section: `${section.displayCode}. ${section.name}`, item: `${item.displayCode} ${item.name}`, description: item.description, location: row.label, detail: `${row.kind === "DEDUCTION" ? "Deduction: " : ""}${(row.measurementMethod ? measurementDetails(item, row) : Object.entries(row.values).map(([key, value]) => `${LABELS[key] ?? key}=${value}`).join(", "))}`, formula: measurementMethodLabel(item, row), unit: item.unit, gross: row.kind === "ADDITION" ? rowQuantity(item, row) : "", deduction: row.kind === "DEDUCTION" ? rowQuantity(item, row) : "", net: itemTotal.net, rate: "", amount: "" })), { section: `${section.displayCode}. ${section.name}`, item: `${item.displayCode} ${item.name}`, description: item.description, location: "BOQ Abstract", detail: "", formula: "", unit: item.unit, gross: itemTotal.gross, deduction: itemTotal.deduction || "", net: itemTotal.net, rate: item.ratePaise === null ? "MISSING" : item.ratePaise / 100, amount: item.ratePaise === null ? "" : itemTotal.net * item.ratePaise / 100 }]);
  const exportOptions = () => ({ companyName: branding.companyName, detailedRows: true, reportTitle: `Detailed Measurement Sheet & BOQ Abstract — ${referenceNumber}`, dateRangeText: new Date().toLocaleDateString("en-IN"), projectName: projectType?.name ?? "", summaryRows: [{ label: "Client", value: clients.find((client) => client.id === clientId)?.fullName ?? "" }, { label: `Overhead (${adjustments.overheadPercent ?? 0}%)`, value: money(adjustmentAmounts.overheadPaise) }, { label: `Contractor Profit (${adjustments.contractorProfitPercent ?? 0}%)`, value: money(adjustmentAmounts.contractorProfitPaise) }, { label: `Contingency (${adjustments.contingencyPercent ?? 0}%)`, value: money(adjustmentAmounts.contingencyPaise) }, { label: `Discount (${adjustments.discountPercent ?? 0}%)`, value: `−${money(adjustmentAmounts.discountPaise)}` }, { label: `GST (${adjustments.gstPercent ?? 0}%)`, value: money(adjustmentAmounts.gstPaise) }, { label: "Grand Total", value: money(grandTotal) }], filename: referenceNumber || "BOQ", data: reportData(), columns: [{ header: "Category", key: "section" }, { header: "Item", key: "item" }, { header: "Description", key: "description" }, { header: "Location", key: "location" }, { header: "Measurement", key: "detail" }, { header: "Formula", key: "formula" }, { header: "Unit", key: "unit" }, { header: "Gross", key: "gross" }, { header: "Deduction", key: "deduction" }, { header: "Net", key: "net" }, { header: "Rate", key: "rate" }, { header: "Amount", key: "amount" }] });
  const clientExportOptions = (source: PreviewEstimate) => {
    const pricing = clientPricing(source);
    return { companyName: branding.companyName, detailedRows: true, reportTitle: `Bill of Quantities — ${source.referenceNumber}`, dateRangeText: new Date(source.estimateDate).toLocaleDateString("en-IN"), projectName: source.projectType, summaryRows: [{ label: "Client", value: source.clientName }, { label: "Status", value: source.status }, { label: "BOQ Subtotal", value: money(pricing.pricedSubtotalPaise) }, ...(pricing.contingencyPaise ? [{ label: `Contingency (${source.adjustments.contingencyPercent ?? 0}%)`, value: money(pricing.contingencyPaise) }] : []), ...(pricing.discountPaise ? [{ label: `Discount (${source.adjustments.discountPercent ?? 0}%)`, value: `−${money(pricing.discountPaise)}` }] : []), ...(pricing.gstPaise ? [{ label: `GST (${source.adjustments.gstPercent ?? 0}%)`, value: money(pricing.gstPaise) }] : []), { label: "Amount in words", value: amountInWords(pricing.grandTotalPaise) }, { label: "Grand Total", value: money(pricing.grandTotalPaise) }], filename: source.referenceNumber || "BOQ-Preview", data: numberSections(source.sections).flatMap((section) => section.items.filter((item) => totals(item).gross > 0).map((item) => ({ category: `${section.displayCode}. ${section.name}`, item: item.displayCode, description: `${item.name}. ${item.description}`, unit: item.unit, quantity: totals(item).net, rate: item.ratePaise === null ? "RATE REQUIRED" : Math.round(item.ratePaise * pricing.itemPriceFactor) / 100, amount: item.ratePaise === null ? "INCOMPLETE" : Math.round(totals(item).net * item.ratePaise * pricing.itemPriceFactor) / 100 }))), columns: [{ header: "Category", key: "category" }, { header: "Item", key: "item" }, { header: "Description / Specification", key: "description" }, { header: "Unit", key: "unit" }, { header: "Quantity", key: "quantity" }, { header: "Rate", key: "rate" }, { header: "Amount", key: "amount" }] };
  };
  const downloadSaved = async (id: string) => {
    setBusy(true);
    try {
      const source = previewFromResponse(await api(`/boq/${id}`));
      const { pdf } = await createBoqPdf(clientDocumentData(source, branding, companyDetails));
      pdf.save(`${source.referenceNumber || "BOQ"}.pdf`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Unable to download BOQ"); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    if (!reportOpen || !previewEstimate) return;
    let cancelled = false;
    let url = "";
    setDocumentPreview(null);
    setPdfError("");
    void createBoqPdf(clientDocumentData(previewEstimate, branding, companyDetails)).then(({ pdf, markup }) => {
      if (cancelled) return;
      url = URL.createObjectURL(pdf.output("blob"));
      setDocumentPreview({ pdfUrl: url, markup });
    }).catch(() => { if (!cancelled) setPdfError("Unable to prepare the BOQ document"); });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [reportOpen, previewEstimate, branding, companyDetails]);

  const printBoq = () => {
    try {
      const frame = pdfFrame.current?.contentWindow;
      if (!frame) return;
      frame.focus();
      frame.print();
    } catch {
      if (documentPreview) window.open(documentPreview.pdfUrl, "_blank", "noopener");
    }
  };

  const downloadPreview = () => {
    if (!documentPreview) return;
    const link = document.createElement("a");
    link.href = documentPreview.pdfUrl;
    link.download = `${activePreview.referenceNumber || "BOQ"}.pdf`;
    link.click();
  };

  const closePreview = () => { setReportOpen(false); setDocumentPreview(null); };
  const backToEditor = () => {
    if (tab === "list" && previewEstimate) {
      hydrate(previewEstimate);
      setTab("create");
    }
    closePreview();
  };
  const activePreview = previewEstimate ?? currentPreview();
  return <>
    <main className={`space-y-3 print:hidden ${tab === "create" ? "pb-[calc(11rem+env(safe-area-inset-bottom))] sm:pb-[calc(6.5rem+env(safe-area-inset-bottom))]" : "pb-6"}`}><header className="flex items-end justify-between"><div><h1 className="text-xl font-bold text-slate-900">BOQ</h1><p className="text-xs text-slate-500">Construction measurement and cost estimate</p></div>{tab === "create" && <Button onClick={() => { setCustom(blankCustomItem()); setError(""); setAddOpen(true); }} disabled={status === "FINALIZED"}><Plus size={15} />Add Item</Button>}</header>
      <div className="flex gap-1 border-b border-slate-200"><button className={`px-4 py-2 text-sm font-semibold ${tab === "create" ? "border-b-2 border-blue-600 text-blue-700" : "text-slate-500"}`} onClick={() => setTab("create")}>Create BOQ</button><button className={`px-4 py-2 text-sm font-semibold ${tab === "list" ? "border-b-2 border-blue-600 text-blue-700" : "text-slate-500"}`} onClick={() => setTab("list")}>BOQ List</button></div>
      {error && <ErrorNotice message={error} />}{notice && <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{notice}</p>}
      {tab === "create" ? <>
        <div className="grid gap-2 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-2"><label className="text-xs font-semibold">Client<select className="field mt-1" value={clientId} onChange={(event) => setClientId(event.target.value)} disabled={status === "FINALIZED"}><option value="">Select client</option>{clients.map((client) => <option key={client.id} value={client.id}>{client.fullName} ({client.clientCode})</option>)}</select></label><label className="text-xs font-semibold">Project Type<select className="field mt-1" value={projectType?.id ?? ""} onChange={(event) => void loadTemplate(projectTypes.find((type) => type.id === event.target.value) ?? null)} disabled={status === "FINALIZED"}>
          <option value="">{projectType && !projectType.id ? projectType.name : "Select Project Type"}</option>
          {projectType?.id && !projectTypes.some(({ id }) => id === projectType.id) && <option value={projectType.id} disabled>{projectType.name}</option>}
          {projectTypes.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select></label></div>
        {numberedSections.map((section, sectionIndex) => <section key={section.code} data-boq-sort="category" data-boq-sort-id={section.code} className="overflow-hidden rounded-xl border border-slate-200 bg-white"><div className="flex w-full items-center gap-2 bg-slate-50 px-3 py-2.5"><BoqDragHandle name={section.name} disabled={busy || status === "FINALIZED"} onMove={(target) => moveCategory(section.code, target)} /><button className="rounded p-0.5" onClick={() => toggleCategory(section)} aria-label={`${openCategories.has(section.code) ? "Collapse" : "Expand"} ${section.name}`}>{openCategories.has(section.code) ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</button><strong className="flex-1 text-sm">{section.displayCode}. {section.name}</strong><span className="text-xs font-semibold">{money(categoryTotals.get(section.code) ?? 0)}</span><button className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600" onClick={() => deleteCategory(section, section.displayCode)} disabled={status === "FINALIZED"} aria-label={`Delete ${section.name}`}><Trash2 size={14} /></button></div>{openCategories.has(section.code) && <div className="divide-y divide-slate-100">{section.items.map((committedItem, itemIndex) => { const item = draftItems[committedItem.id] ?? committedItem; return <ItemRow key={committedItem.id} item={item} committedItem={committedItem} reorderDisabled={busy || status === "FINALIZED"} onMove={(target: string) => moveItem(section.code, committedItem.id, target)} open={openItems.has(committedItem.id)} finalized={status === "FINALIZED"} advanced={advancedRates.has(committedItem.id)} onToggle={() => toggleItem(sections[sectionIndex]!.items[itemIndex]!)} onDelete={() => deleteItem(committedItem, committedItem.displayCode)} onSave={() => saveItem(committedItem.id)} onCancel={() => cancelItem(committedItem.id)} onUpdate={(updater: (item: Item) => Item) => updateDraftItem(committedItem.id, updater)} onRowUpdate={(id: string, updater: (row: Measurement) => Measurement) => updateDraftItem(committedItem.id, (current) => ({ ...current, measurements: current.measurements.map((row) => row.id === id ? updater(row) : row) }))} onRemove={(id: string) => removeDraftRow(committedItem.id, id)} onAdd={() => updateDraftItem(committedItem.id, (current) => ({ ...current, measurements: [...current.measurements, blankMeasurement(current, "ADDITION")] }))} onDeduct={(measurementId: string | null) => updateDraftItem(committedItem.id, (current) => { const deduction = blankMeasurement(current, "DEDUCTION"); deduction.appliesToMeasurementId = measurementId; return { ...current, measurements: [...current.measurements, deduction] }; })} onAdvanced={() => setAdvancedRates((current) => { const next = new Set(current); next.has(committedItem.id) ? next.delete(committedItem.id) : next.add(committedItem.id); return next; })} onUnit={(unit: string) => { updateDraftItem(committedItem.id, (current) => ({ ...current, unit, ratePaise: null, materialRatePaise: null, labourRatePaise: null })); if (item.ratePaise !== null) setNotice(`Rate cleared for ${committedItem.displayCode}; reconfirm for ${unit}`); }} />; })}</div>}</section>)}
        <details className="rounded-xl border border-slate-200 bg-white p-3"><summary className="cursor-pointer text-sm font-semibold">Estimate Adjustments</summary><div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">{ADJUSTMENT_FIELDS.map(({ key, label }) => <label key={key} className="text-xs font-medium text-slate-700">{label} (%)<Input className="mt-1" type="number" min="0" max="100" step="0.01" value={adjustments[key] ?? 0} onChange={(event) => setAdjustments((current) => ({ ...current, [key]: event.target.value === "" ? 0 : Number(event.target.value) }))} /><span className={`mt-1 block text-[10px] ${adjustmentAmountByKey[key] < 0 ? "text-rose-600" : "text-slate-500"}`}>{adjustmentAmountByKey[key] < 0 ? "−" : "+"}{money(Math.abs(adjustmentAmountByKey[key]))}</span></label>)}</div><div className="mt-3 flex justify-between border-t border-slate-100 pt-2 text-xs"><span className="text-slate-500">Adjusted grand total</span><strong>{money(grandTotal)}</strong></div></details>
      </> : <BoqList entries={saved} busy={busy} onView={(id: string) => void viewSaved(id)} onEdit={(id: string) => void openEstimate(id)} onDuplicate={(id: string) => void openEstimate(id, true)} onDownload={(id: string) => void downloadSaved(id)} onDelete={(entry: SavedEstimate) => void deleteSaved(entry)} />}
    </main>
    {tab === "create" && <footer className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 px-3 pt-[18px] pb-[calc(18px+env(safe-area-inset-bottom))] shadow-[0_-4px_18px_rgba(15,23,42,0.08)] backdrop-blur print:hidden"><div className="mx-auto flex max-w-7xl flex-wrap items-center gap-2"><div className="mr-auto min-w-28"><span className="block text-[10px] font-medium uppercase tracking-wide text-slate-500">Grand Total</span><strong className="text-base text-slate-900">{money(grandTotal)}</strong></div><div className="ml-auto flex flex-wrap items-center justify-end gap-2"><Button className="h-9 px-3 text-xs sm:px-4 sm:text-sm" variant="secondary" onClick={() => void save(false)} disabled={busy || status === "FINALIZED"}><Save size={14} />Save Draft</Button><Button className="h-9 px-3 text-xs sm:px-4 sm:text-sm" variant="secondary" onClick={previewCurrent} disabled={busy}><Eye size={14} />Preview</Button><Button className="h-9 px-3 text-xs sm:px-4 sm:text-sm" onClick={() => void save(true)} disabled={busy || status === "FINALIZED"}><FileDown size={14} />Generate BOQ</Button></div></div></footer>}
    <AddBoqItemDialog open={addOpen} form={custom} sections={sections} librarySections={librarySections} onChange={setCustom} onClose={() => setAddOpen(false)} onAdd={addCustom} />
    <Dialog open={reportOpen} title={`BOQ Preview · ${activePreview.referenceNumber}`} onClose={closePreview} className="w-[min(68rem,calc(100%-1rem))] print:hidden" contentClassName="p-3 sm:p-4">
      {error && <div className="mb-3"><ErrorNotice message={error} /></div>}
      <div className="mb-3 flex flex-wrap gap-2">
        {activePreview.status === "FINALIZED" ? <>
        <Button variant="secondary" onClick={printBoq} disabled={!documentPreview}><Printer size={14} />Print</Button>
        <Button variant="secondary" onClick={downloadPreview} disabled={!documentPreview}><FileDown size={14} />PDF Download</Button>
        <Button variant="secondary" onClick={() => void exportToExcel(clientExportOptions(activePreview)).catch(() => setPdfError("Could not export this workbook. Try again."))}><FileSpreadsheet size={14} />Excel Export</Button>
        <Button variant="ghost" onClick={() => setInternalOpen(true)}>Internal measurement sheet</Button>
        </> : <>
          <Button variant="secondary" onClick={backToEditor} disabled={busy}>Back to BOQ Editor</Button>
          <Button variant="secondary" onClick={() => void save(false, activePreview)} disabled={busy}><Save size={14} />Save Draft</Button>
          <Button onClick={() => void save(true, activePreview)} disabled={busy}><FileDown size={14} />Generate BOQ</Button>
        </>}
      </div>
      {reportOpen && (pdfError ? <ErrorNotice message={pdfError} /> : documentPreview
        ? <iframe ref={pdfFrame} className="h-[65vh] w-full border border-slate-200 bg-white" srcDoc={documentPreview.markup} title="Printable BOQ document" />
        : <p role="status" className="py-8 text-center text-sm text-slate-500">Preparing BOQ document…</p>)}
    </Dialog>
    <Dialog open={internalOpen} title={`Internal Measurement Sheet · ${activePreview.referenceNumber}`} onClose={() => setInternalOpen(false)} className="w-[min(74rem,calc(100%-2rem))]"><ReportPreview sections={activePreview.sections} categoryTotals={new Map(activePreview.sections.map((section) => [section.code, section.items.reduce((sum, item) => sum + (item.ratePaise === null ? 0 : Math.round(totals(item).net * item.ratePaise)), 0)]))} grandTotal={activePreview.grandTotalPaise} /></Dialog>
  </>;
}

function BoqList({ entries, busy, onView, onEdit, onDuplicate, onDownload, onDelete }: any) {
  if (!entries.length) return <div className="rounded-xl border border-dashed border-slate-300 bg-white px-4 py-12 text-center text-sm text-slate-500">No saved BOQs yet. Save a draft from Create BOQ to begin.</div>;
  return <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white"><table className="min-w-[980px] w-full text-left text-xs"><thead className="bg-slate-50 text-slate-600"><tr>{["Reference", "Client", "Project Type", "Date", "Estimated Amount", "Status", "Actions"].map((heading) => <th key={heading} className="px-3 py-2.5 font-semibold">{heading}</th>)}</tr></thead><tbody className="divide-y divide-slate-100">{entries.map((entry: SavedEstimate) => <tr key={entry.id} className="text-slate-700"><td className="px-3 py-3 font-semibold text-slate-900">{entry.referenceNumber}</td><td className="px-3 py-3">{entry.clientName}</td><td className="px-3 py-3">{entry.projectType}</td><td className="px-3 py-3">{new Date(entry.estimateDate).toLocaleDateString("en-IN")}</td><td className="px-3 py-3 font-semibold">{money(entry.grandTotalPaise)}</td><td className="px-3 py-3"><span className={`rounded-full px-2 py-1 text-[10px] font-semibold ${entry.status === "FINALIZED" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>{entry.status === "FINALIZED" ? "Generated" : "Draft"}</span></td><td className="px-3 py-3"><div className="flex items-center gap-1"><Button className="h-8 px-2 text-xs" variant="ghost" onClick={() => onView(entry.id)} disabled={busy}><Eye size={13} />View</Button><Button className="h-8 px-2 text-xs" variant="ghost" onClick={() => onEdit(entry.id)} disabled={busy}><Pencil size={13} />Edit</Button><Button className="h-8 px-2 text-xs" variant="ghost" onClick={() => onDuplicate(entry.id)} disabled={busy}><Copy size={13} />Duplicate</Button><Button className="h-8 px-2 text-xs" variant="ghost" onClick={() => onDownload(entry.id)} disabled={busy}><FileDown size={13} />Download</Button>{entry.status !== "FINALIZED" && <button className="rounded-md p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600" onClick={() => onDelete(entry)} disabled={busy} aria-label={`Delete ${entry.referenceNumber}`}><Trash2 size={14} /></button>}</div></td></tr>)}</tbody></table></div>;
}

const formulaDisplay = (formula: BoqFormulaDefinition) => formula.expression ?? ({ COUNT_L: "number × length", COUNT_LW: "number × length × width", COUNT_LWH: "number × length × width × depth", COUNT_LH: "number × length × height", WALL_VOLUME: "number × length × height × thickness", WALL_AREA: "number × length × height × faces", CIRCULAR_VOLUME: "number × pi × radius² × height", REINFORCEMENT: "number × cutting length × diameter² ÷ 162", QUANTITY_WEIGHT: "quantity × weight", DIRECT_WEIGHT: "weight", NUMBER: "number", MANUAL: "entered quantity", LUMP_SUM: "1 lump sum", CUSTOM: "custom formula" } as Record<BoqFormulaType, string>)[formula.formulaType];
const FORMULA_VARIABLE_BUTTONS = ["number", "length", "width", "height", "depth", "thickness", "radius", "diameter", "area", "volume", "weight", "density", "faces", "angle"];
const FORMULA_OPERATOR_BUTTONS = [{ label: "+", value: " + " }, { label: "−", value: " - " }, { label: "×", value: " * " }, { label: "÷", value: " / " }, { label: "(", value: "(" }, { label: ")", value: ")" }, { label: "Power", value: "^" }, { label: "%", value: "%" }, { label: "√", value: "sqrt()", caretBack: 1 }, { label: "π", value: "pi" }];

type PopupDropdownOption = { value: string; label: string; group?: string; special?: boolean };
function PopupDropdown({ value, placeholder, options, disabled, onChange }: { value: string; placeholder: string; options: PopupDropdownOption[]; disabled?: boolean; onChange: (value: string) => void }) {
  const triggerRef = useRef<HTMLButtonElement>(null), menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false), [position, setPosition] = useState({ left: 0, top: 0, width: 0, above: false, maxHeight: 250 });
  const selected = options.find((option) => option.value === value);
  const updatePosition = () => { const trigger = triggerRef.current, dialog = trigger?.closest("dialog"); if (!trigger || !dialog) return; const rect = trigger.getBoundingClientRect(), dialogRect = dialog.getBoundingClientRect(), spaceBelow = window.innerHeight - rect.bottom, spaceAbove = rect.top, above = spaceBelow < 270 && spaceAbove > spaceBelow; setPosition({ left: rect.left - dialogRect.left, top: (above ? rect.top : rect.bottom) - dialogRect.top, width: rect.width, above, maxHeight: Math.max(80, Math.min(250, (above ? spaceAbove : spaceBelow) - 12)) }); };
  useEffect(() => { if (!open) return; updatePosition(); const closeOutside = (event: MouseEvent) => { if (!triggerRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) setOpen(false); }; const closeEscape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); }; window.addEventListener("resize", updatePosition); window.addEventListener("scroll", updatePosition, true); document.addEventListener("mousedown", closeOutside); document.addEventListener("keydown", closeEscape); return () => { window.removeEventListener("resize", updatePosition); window.removeEventListener("scroll", updatePosition, true); document.removeEventListener("mousedown", closeOutside); document.removeEventListener("keydown", closeEscape); }; }, [open]);
  const groups = [...new Set(options.map((option) => option.group).filter(Boolean))];
  const renderOption = (option: PopupDropdownOption) => <button type="button" key={option.value} role="option" aria-selected={option.value === value} className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors ${option.special ? "border-t border-slate-100 font-semibold text-[#345CF4] hover:bg-[#345CF4]/10" : option.value === value ? "bg-[#345CF4]/10 font-semibold text-[#345CF4]" : "text-slate-700 hover:bg-[#F5F7FB] hover:text-[#17243B]"}`} onClick={() => { onChange(option.value); setOpen(false); }}><span className="truncate">{option.label}</span>{option.value === value && <Check size={14} className="shrink-0" />}</button>;
  const dialog = triggerRef.current?.closest("dialog");
  return <><button ref={triggerRef} type="button" disabled={disabled} className={`flex h-10 w-full items-center justify-between gap-2 rounded-xl border bg-white px-3 text-left text-xs transition-all focus:outline-none focus:ring-2 focus:ring-[#345CF4]/20 ${open ? "border-[#345CF4] ring-2 ring-[#345CF4]/20" : "border-[#E5EAF2] hover:border-slate-300"} ${disabled ? "cursor-not-allowed bg-slate-50 opacity-60" : ""}`} onClick={() => { if (!disabled) { updatePosition(); setOpen((current) => !current); } }} aria-haspopup="listbox" aria-expanded={open}><span className={`truncate ${selected ? "font-medium text-[#17243B]" : "text-[#8F9CAE]"}`}>{selected?.label ?? placeholder}</span><ChevronDown size={16} className={`shrink-0 text-[#8F9CAE] transition-transform ${open ? "rotate-180 text-[#345CF4]" : ""}`} /></button>{open && dialog && createPortal(<div ref={menuRef} role="listbox" className="absolute z-[100] overflow-y-auto rounded-xl border border-[#E5EAF2] bg-white py-1 shadow-xl" style={{ left: position.left, top: position.top + (position.above ? -6 : 6), width: position.width, maxHeight: position.maxHeight, transform: position.above ? "translateY(-100%)" : undefined }}>{groups.length ? <>{groups.map((group) => <div key={group}><p className="sticky top-0 bg-slate-50 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-400">{group}</p>{options.filter((option) => option.group === group).map(renderOption)}</div>)}{options.filter((option) => !option.group).map(renderOption)}</> : options.map(renderOption)}</div>, dialog)}</>;
}

function AddBoqItemDialog({ open, form, sections, librarySections, onChange, onClose, onAdd }: { open: boolean; form: AddItemForm; sections: Section[]; librarySections: Section[]; onChange: (value: AddItemForm | ((current: AddItemForm) => AddItemForm)) => void; onClose: () => void; onAdd: () => void }) {
  const formulaRef = useRef<HTMLTextAreaElement>(null);
  const categories = [...librarySections, ...sections].filter((section, index, all) => all.findIndex((entry) => entry.name === section.name) === index);
  const creatingCategory = form.category === "+ Custom Category";
  const categoryName = creatingCategory ? form.newCategory.trim() : form.category;
  const categoryValid = creatingCategory ? Boolean(categoryName) : categories.some((section) => section.name === form.category);
  const categorySources = [...librarySections, ...sections].filter((section) => section.name === categoryName);
  const workItems = categorySources.flatMap((section) => section.items).filter((item, index, all) => all.findIndex((entry) => entry.code === item.code && entry.name === item.name) === index);
  const selectedItem = workItems.find((item) => `${item.code} · ${item.name}` === form.workItem);
  const creatingCustom = form.workItem === "+ Custom Item";
  const formula = BOQ_FORMULA_LIBRARY.find((entry) => entry.id === form.formulaId) ?? defaultFormula;
  const customUnits = formula.id === "custom" ? ["m", "ft", "m²", "ft²", "m³", "ft³", "kg", "t", "No.", "Point", "LS"] : formula.units;
  const numberedSections = numberSections(sections);
  const categoryOptions: PopupDropdownOption[] = [...categories.map((section) => {
    const displayCode = numberedSections.find((entry) => entry.name === section.name)?.displayCode;
    return { value: section.name, label: displayCode ? `${displayCode}. ${section.name}` : section.name };
  }), { value: "+ Custom Category", label: "+ Custom Category", special: true }];
  const numberedItems = numberedSections.find((section) => section.name === categoryName)?.items;
  const workItemOptions: PopupDropdownOption[] = [...workItems.map((item) => {
    const displayCode = numberedItems?.find((entry) => entry.code === item.code && entry.name === item.name)?.displayCode;
    return { value: `${item.code} · ${item.name}`, label: displayCode ? `${displayCode} · ${item.name}` : item.name };
  }), { value: "+ Custom Item", label: "+ Custom Item", special: true }];
  const methodOptions: PopupDropdownOption[] = [...BOQ_FORMULA_LIBRARY.filter((entry) => entry.id !== "custom").map((entry) => ({ value: entry.id, label: entry.label, group: entry.group })), { value: "custom", label: "+ Custom Formula", special: true }];
  const billingUnitOptions: PopupDropdownOption[] = customUnits.map((unit) => ({ value: unit, label: unit }));
  const setFormula = (definition: BoqFormulaDefinition) => onChange((current) => ({
    ...current,
    formulaId: definition.id,
    unit: definition.units[0]!,
    expression: definition.id === "custom" ? "" : definition.expression ?? "",
    variableUnits: definition.id === "custom" ? {} : { ...definition.variableUnits },
  }));
  const updateExpression = (expression: string) => onChange((current) => ({ ...current, expression, variableUnits: Object.fromEntries(extractBoqFormulaVariables(expression).map((field) => [field, current.variableUnits[field] ?? defaultBoqVariableUnit(field)])) }));
  const insertFormulaText = (text: string, caretBack = 0) => { const field = formulaRef.current; const start = field?.selectionStart ?? form.expression.length, end = field?.selectionEnd ?? start; updateExpression(`${form.expression.slice(0, start)}${text}${form.expression.slice(end)}`); const next = start + text.length - caretBack; requestAnimationFrame(() => { formulaRef.current?.focus(); formulaRef.current?.setSelectionRange(next, next); }); };
  const backspaceFormula = () => { const field = formulaRef.current; const start = field?.selectionStart ?? form.expression.length, end = field?.selectionEnd ?? start; const from = start === end ? Math.max(0, start - 1) : start; updateExpression(`${form.expression.slice(0, from)}${form.expression.slice(end)}`); requestAnimationFrame(() => { formulaRef.current?.focus(); formulaRef.current?.setSelectionRange(from, from); }); };
  let formulaPreview = "";
  let formulaValid = formula.id !== "custom";
  if (!formulaValid && form.expression.trim()) {
    try {
      if (form.expression.trim().length > 240) throw new Error("Formula must be 240 characters or fewer");
      if (extractBoqFormulaVariables(form.expression).length > 20) throw new Error("Formula can use up to 20 measurement variables");
      formulaPreview = `Sample result: ${validateBoqCustomFormula(form.expression, form.variableUnits, form.unit)} ${form.unit}`;
      formulaValid = true;
    } catch (reason) {
      formulaPreview = reason instanceof Error ? reason.message : "Invalid formula";
    }
  }
  const canAdd = categoryValid && (creatingCustom ? Boolean(form.name.trim() && form.unit && formulaValid) : Boolean(selectedItem));
  return <Dialog open={open} title="Add BOQ Item" onClose={onClose} className="w-[min(46rem,calc(100%-1rem))] overflow-visible">
    <div className="max-h-[75vh] space-y-3 overflow-y-auto pr-1">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-xs font-semibold text-slate-700">Category<PopupDropdown value={form.category} placeholder="Select category" options={categoryOptions} onChange={(category) => onChange((current) => ({ ...current, category, newCategory: "", workItem: category === "+ Custom Category" ? "+ Custom Item" : "" }))} /></label>
        {creatingCategory
          ? <label className="block text-xs font-semibold text-slate-700">Category Name<Input className="mt-1 h-10" placeholder="e.g. Solar Works" maxLength={160} value={form.newCategory} onChange={(event) => onChange((current) => ({ ...current, newCategory: event.target.value }))} /></label>
          : <label className="space-y-1 text-xs font-semibold text-slate-700">Work Item<PopupDropdown value={form.workItem} placeholder={categoryName ? "Select work item" : "Select category first"} options={workItemOptions} disabled={!categoryName} onChange={(workItem) => onChange((current) => ({ ...current, workItem }))} /></label>}
      </div>
      {selectedItem && <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs"><strong>{selectedItem.name}</strong><p className="mt-1 text-slate-600">{selectedItem.description || "No description"}</p><p className="mt-1 text-slate-500"><span className="font-medium text-slate-700">Formula:</span> {selectedItem.formulaExpression ?? formulaDisplay(BOQ_FORMULA_LIBRARY.find((entry) => entry.formulaType === selectedItem.formulaType) ?? defaultFormula)} · <span className="font-medium text-slate-700">Billing unit:</span> {selectedItem.unit}</p></div>}
      {creatingCustom && <>
        <label className="block text-xs font-semibold text-slate-700">Work Item Name<Input className="mt-1 h-10" placeholder="Work item name" maxLength={180} value={form.name} onChange={(event) => onChange((current) => ({ ...current, name: event.target.value }))} /></label>
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-1">
            <label className="block space-y-1 text-xs font-semibold text-slate-700">Formula<PopupDropdown value={form.formulaId} placeholder="Select formula" options={methodOptions} onChange={(formulaId) => setFormula(BOQ_FORMULA_LIBRARY.find((entry) => entry.id === formulaId) ?? defaultFormula)} /></label>
            {formula.id !== "custom" && <p className="rounded-md bg-slate-50 px-2.5 py-1.5 font-mono text-xs leading-relaxed text-slate-700 [overflow-wrap:anywhere]" aria-live="polite">
              {formula.formulaType === "LUMP_SUM" ? "quantity (defaults to 1)" : formulaDisplay(formula).replaceAll("*", "×").replaceAll("/", "÷").replace(/\bpi\b/g, "π")}
            </p>}
          </div>
          <label className="space-y-1 text-xs font-semibold text-slate-700">Billing Unit<PopupDropdown value={form.unit} placeholder="Select billing unit" options={billingUnitOptions} onChange={(unit) => onChange((current) => ({ ...current, unit }))} /></label>
        </div>
        {formula.id === "custom" && <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50/50 p-3"><div className="flex items-center justify-between"><strong className="text-xs text-slate-700">Formula</strong><div className="flex gap-2"><button type="button" className="text-[11px] font-medium text-slate-500 hover:text-slate-800" onClick={backspaceFormula}>Backspace</button><button type="button" className="text-[11px] font-medium text-slate-500 hover:text-rose-600" onClick={() => { updateExpression(""); requestAnimationFrame(() => formulaRef.current?.focus()); }}>Clear</button></div></div>
          <textarea ref={formulaRef} className="field min-h-16 py-2 font-mono text-xs placeholder:text-slate-400" placeholder="e.g. number * length * width" maxLength={240} value={form.expression} onChange={(event) => updateExpression(event.target.value)} />
          <div className="space-y-1.5"><div className="flex flex-wrap gap-1">{FORMULA_VARIABLE_BUTTONS.map((variable) => <button type="button" key={variable} className="rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] text-slate-600 hover:border-blue-300 hover:text-blue-700" onClick={() => insertFormulaText(variable)}>{LABELS[variable] ?? variable}</button>)}</div><div className="flex flex-wrap gap-1">{FORMULA_OPERATOR_BUTTONS.map((operator) => <button type="button" key={operator.label} className="min-w-7 rounded-md border border-slate-200 bg-white px-2 py-1 text-[10px] font-semibold text-slate-600 hover:border-blue-300 hover:text-blue-700" onClick={() => insertFormulaText(operator.value, operator.caretBack ?? 0)}>{operator.label}</button>)}</div></div>
          {formulaPreview && <p className={`text-xs ${formulaValid ? "text-emerald-700" : "text-rose-600"}`}>{formulaPreview}</p>}
        </div>}
      </>}
      <div className="flex justify-end gap-2 border-t border-slate-100 pt-3"><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={onAdd} disabled={!canAdd}>Add Item</Button></div>
    </div>
  </Dialog>;
}

function ItemRow({ item, committedItem, reorderDisabled, onMove, open, finalized, advanced, onToggle, onDelete, onSave, onCancel, onUpdate, onRowUpdate, onRemove, onAdd, onDeduct, onAdvanced, onUnit }: any) {
  const total = totals(item), amount = item.ratePaise === null ? null : Math.round(total.net * item.ratePaise);
  const additions = item.measurements.filter((row: Measurement) => row.kind === "ADDITION"), deductions = item.measurements.filter((row: Measurement) => row.kind === "DEDUCTION"), overallDeductions = deductions.filter((row: Measurement) => !row.appliesToMeasurementId);
  return <div data-boq-sort="item" data-boq-sort-id={committedItem.id}>
    <div className="flex items-center gap-2 px-2 py-1"><BoqDragHandle name={committedItem.name} disabled={reorderDisabled} onMove={onMove} /><button className="rounded p-0.5" onClick={onToggle} aria-label={`${open ? "Collapse" : "Expand"} ${committedItem.name}`}>{open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</button><strong className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-800">{committedItem.displayCode} {committedItem.name}</strong><span className="w-20 text-right text-[11px] text-slate-600 sm:w-24 sm:text-xs">{total.net ? `${total.net} ${item.unit}` : "—"}</span><span className="w-20 text-right text-[11px] font-semibold text-slate-700 sm:w-24 sm:text-xs">{amount === null ? (total.net ? "Rate missing" : "Unused") : money(amount)}</span><button className="rounded-md p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600" onClick={onDelete} disabled={finalized} aria-label={`Delete ${committedItem.name}`}><Trash2 size={14} /></button></div>
    {open && <div className="bg-slate-50/70 px-3 pb-3 pt-2"><p className="mb-2 text-xs leading-5 text-slate-600">{item.description}</p><div className="space-y-2">{additions.map((row: Measurement, index: number) => <div key={row.id} className="space-y-1"><MeasurementRow item={item} row={row} index={index} additions={additions} finalized={finalized} onUpdate={(updater: any) => onRowUpdate(row.id, updater)} onRemove={() => onRemove(row.id)} onDeduct={() => onDeduct(row.id)} />{deductions.filter((entry: Measurement) => entry.appliesToMeasurementId === row.id).map((entry: Measurement, deductionIndex: number) => <MeasurementRow key={entry.id} item={item} row={entry} index={deductionIndex} additions={additions} finalized={finalized} onUpdate={(updater: any) => onRowUpdate(entry.id, updater)} onRemove={() => onRemove(entry.id)} />)}</div>)}{overallDeductions.map((row: Measurement, index: number) => <MeasurementRow key={row.id} item={item} row={row} index={index} additions={additions} finalized={finalized} onUpdate={(updater: any) => onRowUpdate(row.id, updater)} onRemove={() => onRemove(row.id)} />)}</div>
      {!finalized && <div className="mt-2 flex flex-wrap gap-2"><Button className="h-8 px-3 text-xs" variant="secondary" onClick={onAdd}><Plus size={13} />Add Measurement</Button>{item.unit !== "LS" && item.formulaType !== "LUMP_SUM" && <Button className="h-8 px-3 text-xs" variant="secondary" onClick={() => onDeduct(null)}>− Add Overall Deduction</Button>}</div>}{total.overlap && <p className="mt-2 text-xs text-amber-700">Check potentially overlapping deductions for the same scope.</p>}{total.invalid && <p className="mt-2 text-xs font-semibold text-rose-700">A deduction is duplicated or exceeds its applicable quantity.</p>}
      <div className="mt-3 grid gap-2 rounded-lg bg-white p-3 ring-1 ring-slate-200 sm:grid-cols-4"><div className="text-xs">{deductions.length > 0 && <><span className="block">Gross: {total.gross} {item.unit}</span><span className="block text-rose-600">Deductions: {total.deduction} {item.unit}</span></>}<strong>Net: {total.net} {item.unit}</strong></div><label className="text-xs">Billing unit<select className="field mt-1" value={item.unit} onChange={(event) => onUnit(event.target.value)} disabled={finalized}>{(item.formulaType === "CUSTOM" || item.formulaType === "MANUAL" ? [item.unit, "m³", "ft³", "m²", "ft²", "m", "ft", "kg", "t", "No.", "LS"] : compatibleBoqBillingUnits(item.formulaType)).filter((value: string, index: number, array: string[]) => array.indexOf(value) === index).map((unit: string) => <option key={unit}>{unit}</option>)}</select></label><label className="text-xs">Unit rate (₹/{item.unit})<Input className="mt-1" type="number" min="0" step="0.01" value={item.ratePaise === null ? "" : item.ratePaise / 100} onChange={(event) => onUpdate((current: Item) => ({ ...current, ratePaise: event.target.value === "" ? null : Math.round(Number(event.target.value) * 100) }))} disabled={finalized} /></label><div className="text-right text-xs">Amount<strong className="block text-sm">{amount === null ? "Rate missing" : money(amount)}</strong><button className="text-blue-600" onClick={onAdvanced}>Advanced rates</button></div></div>
      {advanced && <div className="mt-2 grid gap-2 rounded-lg bg-white p-3 ring-1 ring-slate-200 sm:grid-cols-2">{(["materialRatePaise", "labourRatePaise"] as const).map((key) => <label key={key} className="text-xs">{key === "materialRatePaise" ? "Material" : "Labour"} rate (₹/{item.unit})<Input className="mt-1" type="number" min="0" step="0.01" value={item[key] == null ? "" : item[key]! / 100} onChange={(event) => onUpdate((current: Item) => { const value = event.target.value === "" ? null : Math.round(Number(event.target.value) * 100); const updated = { ...current, [key]: value }; const bothEmpty = updated.materialRatePaise == null && updated.labourRatePaise == null; return { ...updated, ratePaise: bothEmpty ? null : (updated.materialRatePaise ?? 0) + (updated.labourRatePaise ?? 0) }; })} /></label>)}</div>}
      {!finalized && <div className="mt-3 flex justify-end gap-2"><Button className="h-8 px-3 text-xs" variant="ghost" onClick={onCancel}><X size={14} />Cancel</Button><Button className="h-8 px-3 text-xs" onClick={onSave}><Check size={14} />Save</Button></div>}
    </div>}
  </div>;
}

function MeasurementRow({ item, row, index, additions, finalized, onUpdate, onRemove, onDeduct }: {
  item: Item;
  row: Measurement;
  index: number;
  additions: Measurement[];
  finalized: boolean;
  onUpdate: (updater: (current: Measurement) => Measurement) => void;
  onRemove: () => void;
  onDeduct?: () => void;
}) {
  const deduction = row.kind === "DEDUCTION";
  const directDeduction = deduction && row.calculationMode === "DIRECT";
  const methods = directDeduction ? undefined : getBoqMeasurementMethods(item);
  const alternative = methods?.alternatives.find(({ id }) => id === row.measurementMethod);
  const fields = directDeduction ? ["quantity"] : alternative?.fields.map(({ key }) => key) ?? item.measurementFields;
  const inputUnits: InputUnit[] = item.formulaType === "DIRECT_WEIGHT" ? ["kg", "t"] : ["m", "ft", "in", "cm", "mm"];
  const usesFixedCustomUnits = item.formulaType === "CUSTOM" && Object.keys(item.variableUnits ?? {}).length > 0;
  const measurementError = alternativeMeasurementError(item, row);
  const fieldKind = (key: string) => alternative?.fields.find((field) => field.key === key)?.kind ?? (LENGTH_FIELDS.has(key) ? "length" : "count");
  const hasLengths = fields.some((key) => fieldKind(key) === "length");
  const hasArea = fields.some((key) => fieldKind(key) === "area");

  const changeMethod = (measurementMethod: string) => {
    const next = methods?.alternatives.find(({ id }) => id === measurementMethod);
    const nextFields = next?.fields.map(({ key }) => key) ?? item.measurementFields;
    onUpdate((current) => ({
      ...current,
      measurementMethod: next?.id,
      values: Object.fromEntries(Object.entries(current.values).filter(([key]) => nextFields.includes(key.replace(/Inches$/, "")))),
    }));
  };
  const setValue = (key: string, value: string) => onUpdate((current) => {
    const values = { ...current.values };
    if (alternative && value === "") delete values[key];
    else values[key] = value === "" ? 0 : Number(value);
    return { ...current, values };
  });
  return <div className={`rounded-md px-2 py-2 ${deduction ? "bg-rose-50/70" : "bg-white ring-1 ring-slate-100"}`}>
    <div className="mb-2 flex flex-wrap items-center gap-2"><span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{deduction ? (row.appliesToMeasurementId ? "Measurement deduction" : "Overall deduction") : "Measurement"} {index + 1}</span><Input className="h-8 min-w-40 flex-1 text-xs" placeholder={deduction ? "Deduction description" : "Location or description"} value={row.label} onChange={(event) => onUpdate((current: Measurement) => ({ ...current, label: event.target.value }))} disabled={finalized} />{!deduction && !finalized && item.unit !== "LS" && item.formulaType !== "LUMP_SUM" && <Button className="h-7 px-2 text-[11px]" variant="ghost" onClick={onDeduct}>− Add Deduction</Button>}<button className="rounded p-1 text-slate-400 hover:text-rose-600" onClick={onRemove} disabled={finalized} aria-label="Remove measurement"><Trash2 size={14} /></button></div>
    {deduction && <div className="mb-2 grid gap-2 sm:grid-cols-2"><select className="field h-8 text-xs" value={row.appliesToMeasurementId ?? ""} onChange={(event) => onUpdate((current: Measurement) => ({ ...current, appliesToMeasurementId: event.target.value || null }))} disabled={finalized}><option value="">Entire work item</option>{additions.map((addition: Measurement, i: number) => <option key={addition.id} value={addition.id}>{addition.label || `Measurement ${i + 1}`}</option>)}</select><select className="field h-8 text-xs" value={row.calculationMode} onChange={(event) => { const calculationMode = event.target.value === "DIRECT" ? "DIRECT" : "FORMULA"; onUpdate((current) => ({ ...current, calculationMode, measurementMethod: undefined, values: {} })); }} disabled={finalized}><option value="FORMULA">Relevant dimensions</option><option value="DIRECT">Direct deduction quantity</option></select></div>}
    {methods && <label className="mb-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
      Measurement Method
      <select className="field h-8 w-auto text-xs" value={row.measurementMethod ?? ""} onChange={(event) => changeMethod(event.target.value)} disabled={finalized}>
        <option value="">{methods.defaultLabel}</option>
        {methods.alternatives.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>}
    <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {fields.map((key) => {
        const field = alternative?.fields.find((entry) => entry.key === key);
        const fixedUnit = field?.kind === "area" ? `${row.lengthUnit}²` : item.variableUnits?.[key];
        return <div key={key}>
          <label className="text-[10px] text-slate-600">{field?.label ?? LABELS[key] ?? key}{fixedUnit ? ` (${fixedUnit})` : ""}
            <Input className="mt-1 h-8 text-xs" type="number" min="0" step="any" value={row.values[key] ?? (field?.kind === "count" ? 1 : "")} onChange={(event) => setValue(key, event.target.value)} disabled={finalized} />
          </label>
          {!usesFixedCustomUnits && row.lengthUnit === "ft" && fieldKind(key) === "length" && <label className="text-[9px] text-slate-500">Additional inches
            <Input className="h-7 text-xs" type="number" min="0" max="11.999" step="0.125" value={row.values[`${key}Inches`] ?? ""} onChange={(event) => setValue(`${key}Inches`, event.target.value)} disabled={finalized} />
          </label>}
        </div>;
      })}
      {!usesFixedCustomUnits && (hasLengths || hasArea || item.formulaType === "DIRECT_WEIGHT") && <select aria-label="Measurement unit" className="field h-8 self-end text-xs" value={row.lengthUnit} onChange={(event) => onUpdate((current) => ({ ...current, lengthUnit: event.target.value as InputUnit }))} disabled={finalized}>
        {inputUnits.map((unit) => <option key={unit} value={unit}>{hasArea && !hasLengths ? `${unit}²` : unit === "ft" ? "Feet + inches" : unit}</option>)}
      </select>}
      <strong className="self-end pb-2 text-right text-xs">{measurementError ? "—" : `${rowQuantity(item, row)} ${item.unit}`}</strong>
    </div>
    {alternative?.id === "quadrilateral" && <p className="mt-1 text-[10px] text-slate-500">Label the corners in order and measure diagonal AC inside the shape.</p>}
    {alternative?.id === "varying_depth" && <p className="mt-1 text-[10px] text-slate-500">Measure all four corners of one rectangular section.</p>}
    {measurementError && <p className="mt-1 text-xs text-rose-700">{measurementError}</p>}
  </div>;
}

function ReportPreview({ sections, categoryTotals, grandTotal }: any) {
  return <div className="space-y-4"><h3 className="font-bold">Detailed Measurement Sheet</h3>{numberSections(sections).map((section) => section.items.some((item) => totals(item).gross > 0) && <div key={section.code}><p className="bg-slate-100 p-1 text-xs font-bold">{section.displayCode}. {section.name}</p>{section.items.filter((item) => totals(item).gross > 0).map((item) => <div key={item.id} className="border-b p-2 text-xs"><strong>{item.displayCode} {item.name}</strong><p className="text-slate-500">{item.description}</p>{item.measurements.filter((row) => rowQuantity(item, row) > 0).map((row) => <p key={row.id}>{row.kind === "DEDUCTION" ? "Less: " : ""}{row.label || "Unspecified location"} — {measurementDetails(item, row) || "Direct entry"} — {measurementMethodLabel(item, row)} = {rowQuantity(item, row)} {item.unit}</p>)}{item.measurements.some((row) => row.kind === "DEDUCTION" && rowQuantity(item, row) > 0) && <p className="font-semibold">Gross {totals(item).gross} − deductions {totals(item).deduction} = net {totals(item).net} {item.unit}</p>}</div>)}</div>)}<h3 className="font-bold">BOQ Abstract / Cost Estimate</h3>{numberSections(sections).map((section) => section.items.some((item) => totals(item).gross > 0) && <div key={section.code}><p className="bg-slate-100 p-1 text-xs font-bold">{section.displayCode}. {section.name}</p>{section.items.filter((item) => totals(item).gross > 0).map((item) => <div key={item.id} className="grid grid-cols-[1fr_auto_auto_auto] gap-3 border-b p-2 text-xs"><span>{item.displayCode} {item.name}<small className="block text-slate-500">{item.description}</small></span><span>{totals(item).net} {item.unit}</span><span>{item.ratePaise === null ? "Rate missing" : `${money(item.ratePaise)}/${item.unit}`}</span><strong>{item.ratePaise === null ? "—" : money(Math.round(totals(item).net * item.ratePaise))}</strong></div>)}<p className="text-right text-xs font-bold">Subtotal: {money(categoryTotals.get(section.code) ?? 0)}</p></div>)}<p className="text-right font-bold">Grand Total: {money(grandTotal)}</p></div>;
}

function Report({ branding, client, projectType, reference, sections, categoryTotals, grandTotal }: any) {
  return <div className="text-black"><header className="mb-4 border-b-2 border-black text-center"><h1 className="text-xl font-bold">{branding.companyName}</h1><p>{branding.companySubtitle}</p><h2 className="font-bold">BILL OF QUANTITIES</h2><p className="text-xs">Reference: {reference} · Date: {new Date().toLocaleDateString("en-IN")} · Project: {projectType}</p><p className="text-xs">Client: {client?.fullName} · {client?.email} · {client?.contactNumber}</p></header><ReportPreview sections={sections} categoryTotals={categoryTotals} grandTotal={grandTotal} /></div>;
}
