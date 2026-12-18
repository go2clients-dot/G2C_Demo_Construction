import {
  FOOT, INCH, allowance, areaUnits, concreteMaterials, costAt, earthwork, flooring, formwork,
  landGeometry, masonry, netSurface, optimizeSteelCuts, paintProducts, plaster, slabSteel,
  stairs, steelPurchase, steelWeight, stirrups, totalCost, type AreaUnit, type LandShape,
} from "./construction-calculators";

export type Units = "metric" | "imperial";
type Dimension = "length" | "short" | "area" | "volume";
export type Measure = { value: string; inches?: string; units: Units };
export type Values = Record<string, string | Measure>;
export type Field = {
  key: string; label: string; kind: Dimension | "number" | "select" | "text";
  defaultValue?: number | string; optional?: boolean; advanced?: boolean; signed?: boolean;
  options?: [string, string][]; hint?: string;
};
export type FieldGroup = { key: string; label: string; add: string; fields: Field[]; minimum?: number; note?: string };
export type Form = { fields: Field[]; groups?: FieldGroup[] };
export type ResultUnit = "m" | "mm" | "m²" | "m³" | "kg" | "t" | "L" | "°" | "INR";
export type ResultRow = { label: string; value: number | string; unit?: ResultUnit };
export type ResultGroup = { title: string; rows: ResultRow[] };
export type Results = { groups: ResultGroup[]; formula: string; notes: string[] };
type Reader = { number: (key: string) => number; optional: (key: string) => number | undefined; text: (key: string) => string; rows: (key: string) => Reader[] };
export type Calculator = { id: string; title: string; description: string; form: (values: Values) => Form; calculate: (r: Reader) => Results };

const unitFactor = (kind: Field["kind"], units: Units) => kind === "short" ? (units === "metric" ? 0.001 : INCH)
  : units === "metric" ? 1 : kind === "area" ? FOOT ** 2 : kind === "volume" ? FOOT ** 3 : FOOT;
export const isMeasure = (field: Field) => ["length", "short", "area", "volume"].includes(field.kind);
export const fieldUnit = (kind: Field["kind"], units: Units) => ({ length: units === "metric" ? "m" : "ft", short: units === "metric" ? "mm" : "in", area: units === "metric" ? "m²" : "ft²", volume: units === "metric" ? "m³" : "ft³" })[kind as Dimension];

function inputNumber(value: string, label: string) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || Math.abs(parsed) > 1e9) throw new Error(`Enter a valid ${label.toLowerCase()}.`);
  return parsed;
}
function measureValue(value: Measure, field: Field) {
  const main = value.value.trim() ? inputNumber(value.value, field.label) : 0;
  if (!field.signed && main < 0) throw new Error(`${field.label} must be zero or greater.`);
  if (field.kind !== "length" || value.units !== "imperial") return main * unitFactor(field.kind, value.units);
  const inches = value.inches?.trim() ? inputNumber(value.inches, `${field.label} in inches`) : 0;
  if (inches < 0 || inches >= 12) throw new Error(`${field.label}: inches must be between 0 and less than 12.`);
  return main * FOOT + inches * INCH;
}
export function displayedMeasure(field: Field, stored: Values[string] | undefined, units: Units): Measure {
  const value = typeof stored === "object" ? stored : undefined;
  if (value?.units === units) return value;
  let base = typeof field.defaultValue === "number" ? field.defaultValue : undefined;
  if (value) {
    if (!value.value.trim() && !value.inches?.trim()) return { value: "", units };
    try { base = measureValue(value, field); } catch { return { value: value.value, units }; }
  }
  if (base === undefined) return { value: "", units };
  const shown = base / unitFactor(field.kind, units);
  if (field.kind === "length" && units === "imperial") {
    const feet = Math.floor(shown + 1e-10);
    const inches = +((shown - feet) * 12).toFixed(8);
    return inches >= 12 ? { value: String(feet + 1), inches: "0", units } : { value: String(feet), inches: String(Math.max(0, inches)), units };
  }
  return { value: String(+shown.toFixed(8)), units };
}
export function readForm(form: Form, values: Values, groups: Record<string, Values[]>): Reader {
  const fieldFor = (key: string) => form.fields.find((field) => field.key === key);
  const optional = (key: string) => {
    const field = fieldFor(key);
    if (!field) return undefined;
    const stored = values[key];
    if (typeof stored === "object") return !stored.value.trim() && !stored.inches?.trim() ? undefined : measureValue(stored, field);
    const raw = stored ?? field.defaultValue;
    if (raw === undefined || raw === "") return undefined;
    const value = inputNumber(String(raw), field.label);
    if (!field.signed && value < 0) throw new Error(`${field.label} must be zero or greater.`);
    return value;
  };
  return {
    optional,
    number: (key) => { const value = optional(key); if (value === undefined) throw new Error(`Enter ${fieldFor(key)?.label.toLowerCase() ?? key}.`); return value; },
    text: (key) => String(values[key] ?? fieldFor(key)?.defaultValue ?? ""),
    rows: (key) => {
      const group = form.groups?.find((candidate) => candidate.key === key);
      if (!group) return [];
      return (groups[key] ?? Array.from({ length: group.minimum ?? 0 }, () => ({}))).map((row) => readForm({ fields: group.fields }, row, {}));
    },
  };
}

const choice = (key: string, label: string, options: [string, string][], defaultValue = options[0]![0]): Field => ({ key, label, kind: "select", options, defaultValue });
const field = (key: string, label: string, kind: Field["kind"] = "number", defaultValue?: number, extra: Partial<Field> = {}): Field => ({ key, label, kind, defaultValue, ...extra });
const l = (key: string, label: string, value?: number, extra?: Partial<Field>) => field(key, label, "length", value, extra);
const mm = (key: string, label: string, value?: number, extra?: Partial<Field>) => field(key, label, "short", value, extra);
const a = (key: string, label: string, extra?: Partial<Field>) => field(key, label, "area", undefined, extra);
const v = (key: string, label: string, value?: number, extra?: Partial<Field>) => field(key, label, "volume", value, extra);
const n = (key: string, label: string, value?: number, extra?: Partial<Field>) => field(key, label, "number", value, extra);
const advanced = { advanced: true };
const optional = { optional: true };
const rate = (key: string, label: string) => n(key, label, undefined, { ...optional, ...advanced });
const waste = () => n("waste", "Wastage (%)", 0, advanced);
const get = (values: Values, key: string, fallback: string) => typeof values[key] === "string" ? values[key] : fallback;
const row = (label: string, value: number | string, unit?: ResultUnit): ResultRow => ({ label, value, unit });
const exact = (...rows: ResultRow[]): ResultGroup => ({ title: "Calculated requirements", rows });
const order = (...rows: ResultRow[]): ResultGroup => ({ title: "Purchase quantities", rows });
const price = (cost?: number): ResultGroup[] => cost === undefined ? [] : [{ title: "Estimated cost", rows: [row("Total for rates entered", cost, "INR")] }];
const result = (formula: string, groups: ResultGroup[], ...notes: string[]): Results => ({ formula, groups: groups.filter(({ rows }) => rows.length), notes });
const cementSettings = () => [n("cementDensity", "Cement density (kg/m³)", 1440, advanced), n("bag", "Cement bag weight (kg)", 50, advanced)];
const mortarFields = (sandPart: number) => [n("cementPart", "Cement proportion", 1), n("sandPart", "Sand proportion", sandPart), ...cementSettings(), n("dry", "Mortar dry-volume factor", 1.33, advanced), rate("cementRate", "Cement rate (₹/bag)"), rate("sandRate", "Sand rate (₹/m³)")];
const mortar = (r: Reader) => ({ mix: [r.number("cementPart"), r.number("sandPart")] as [number, number], dryFactor: r.number("dry"), cementDensity: r.number("cementDensity"), bagWeight: r.number("bag"), rates: { cement: r.optional("cementRate"), sand: r.optional("sandRate") } });
const mortarExact = (q: { cementKg: number; sandVolume: number }) => [row("Cement", q.cementKg, "kg"), row("Sand", q.sandVolume, "m³")];
const openings: FieldGroup = { key: "openings", label: "Opening deductions", add: "Add opening", fields: [l("width", "Opening width"), l("height", "Opening height"), n("count", "Identical openings", 1)] };
const surfaceMode = () => choice("surface", "Measurement", [["dimensions", "Dimensions"], ["area", "Direct area"]]);
const surfaceFields = (values: Values, widthLabel = "Width or height") => get(values, "surface", "dimensions") === "area" ? [a("area", "Area per surface")] : [l("length", "Length"), l("width", widthLabel)];
const surfaceArea = (r: Reader) => r.text("surface") === "area" ? r.number("area") : r.number("length") * r.number("width");
const surfaceNet = (r: Reader, faces: number, area = surfaceArea(r)) => netSurface(area, faces, r.rows("openings").map((o) => ({ width: o.number("width"), height: o.number("height"), count: o.number("count") })));
const solidFields = (kind: string): Field[] => {
  if (kind === "direct") return [v("volume", "Volume per member")];
  if (kind === "circle") return [l("diameter", "Diameter"), l("depth", "Axial length or height")];
  if (kind === "tapered") return [l("length", "Bottom length"), l("width", "Bottom width"), l("topLength", "Top length"), l("topWidth", "Top width"), l("depth", "Perpendicular height or depth")];
  if (kind === "varying") return [l("length", "Length"), l("width", "Width"), ...[1, 2, 3, 4].map((corner) => l(`depth${corner}`, `Corner ${corner} depth`))];
  return [l("length", "Length"), l("width", "Width"), l("depth", "Depth or height")];
};
function solid(r: Reader): Parameters<typeof concreteMaterials>[0]["shape"] {
  const kind = r.text("shape");
  if (kind === "direct") return { kind, volume: r.number("volume") };
  if (kind === "circle") return { kind, diameter: r.number("diameter"), depth: r.number("depth") };
  const footprint = { length: r.number("length"), width: r.number("width") };
  if (kind === "tapered") return { ...footprint, kind, depth: r.number("depth"), topLength: r.number("topLength"), topWidth: r.number("topWidth") };
  if (kind === "varying") return { ...footprint, kind, depths: [r.number("depth1"), r.number("depth2"), r.number("depth3"), r.number("depth4")] };
  return { ...footprint, kind: "rectangle", depth: r.number("depth") };
}
const solidFormula = { rectangle: "Volume = length × width × depth × count", circle: "Volume = π × (diameter ÷ 2)² × axial length × count", tapered: "Volume = height × (bottom area + 4 × middle area + top area) ÷ 6 × count", varying: "Volume = plan area × mean of four corner depths × count", direct: "Volume = entered volume × count" };
const solidNote = "Tapered dimensions assume aligned rectangular sections with straight, linear changes. Varying depth uses the four corners of one rectangular patch; split at grade breaks.";

const concrete: Calculator = {
  id: "concrete", title: "Concrete Material Calculator", description: "Estimate concrete volume and materials for nominal, design or ready mixes.",
  form(values) {
    const mix = get(values, "mix", "nominal");
    return { fields: [choice("shape", "Member shape", [["rectangle", "Rectangular"], ["circle", "Circular"], ["tapered", "Tapered rectangular"], ["direct", "Direct volume"]]),
      ...solidFields(get(values, "shape", "rectangle")), n("count", "Identical members", 1), choice("mix", "Mix type", [["nominal", "Nominal mix ratio"], ["design", "Approved design mix"], ["ready", "Ready-mix concrete"]]),
      ...(mix === "ready" ? [rate("readyRate", "Ready-mix rate (₹/m³)")] : [
        ...(mix === "design" ? [n("cementDesign", "Approved cement (kg/m³)"), n("sandDesign", "Approved sand (kg/m³)"), n("aggregateDesign", "Approved aggregate (kg/m³)")]
          : [n("cementPart", "Cement proportion", 1), n("sandPart", "Sand proportion", 2), n("aggregatePart", "Aggregate proportion", 4), n("dry", "Concrete dry-volume factor", 1.54, advanced)]),
        ...cementSettings(), n("sandDensity", "Sand density (kg/m³)", 1600, advanced), n("aggregateDensity", "Aggregate density (kg/m³)", 1500, advanced),
        n("waterCement", "Water-cement mass ratio", undefined, { ...optional, ...advanced, hint: "Use the approved mix ratio when available." }),
        rate("cementRate", "Cement rate (₹/bag)"), rate("sandRate", "Sand rate (₹/m³)"), rate("aggregateRate", "Aggregate rate (₹/m³)"),
      ]), waste()] };
  },
  calculate(r) {
    const shape = solid(r);
    const mix = r.text("mix") as "nominal" | "design" | "ready";
    const q = concreteMaterials({ shape, count: r.number("count"), waste: r.number("waste"), mix,
      parts: mix === "nominal" ? [r.number("cementPart"), r.number("sandPart"), r.number("aggregatePart")] : [0, 0, 0],
      design: mix === "design" ? [r.number("cementDesign"), r.number("sandDesign"), r.number("aggregateDesign")] : [0, 0, 0],
      densities: mix === "ready" ? [0, 0, 0] : [r.number("cementDensity"), r.number("sandDensity"), r.number("aggregateDensity")],
      bagWeight: mix === "ready" ? 0 : r.number("bag"), dryFactor: mix === "nominal" ? r.number("dry") : 1, waterCement: r.optional("waterCement"),
      rates: { cement: r.optional("cementRate"), sand: r.optional("sandRate"), aggregate: r.optional("aggregateRate") }, readyRate: r.optional("readyRate") });
    const quantities = q.cementKg === undefined ? [] : [row("Cement", q.cementKg, "kg"), row("Sand volume", q.sandVolume!, "m³"), row("Sand mass", q.sandKg!, "kg"), row("Aggregate volume", q.aggregateVolume!, "m³"), row("Aggregate mass", q.aggregateKg!, "kg"), ...(q.water === undefined ? [] : [row("Water", q.water, "L")])];
    return result(`${solidFormula[shape.kind]}. ${mix === "nominal" ? "Dry mix = order volume × dry-volume factor, divided by the mix proportions." : mix === "design" ? "Materials = approved kg per m³ × order volume." : "Order = concrete volume plus wastage."}`,
      [exact(row("Concrete volume", q.volume, "m³"), ...quantities), order(row("Concrete volume with allowance", q.orderVolume, "m³"), ...(q.cementBags === undefined ? [] : [row("Full cement bags", q.cementBags)])), ...price(q.cost)],
      ...(shape.kind === "tapered" ? [solidNote] : []), ...(mix === "nominal" ? ["Nominal mix and densities are estimating inputs. Use approved mix data for site batching."] : []), mix === "ready" ? "Ready-mix constituents are supplied by the producer." : "The listed constituent quantities include the entered wastage allowance.");
  },
};

const brickSizes = { red: [0.19, 0.09, 0.09], flyash: [0.23, 0.075, 0.11], aac: [0.6, 0.2, 0.1], concrete: [0.39, 0.19, 0.19] } as const;
const brick: Calculator = {
  id: "brick", title: "Brick & Block Calculator", description: "Measure masonry and estimate units, mortar or adhesive.",
  form(values) {
    const type = get(values, "unitType", "red");
    const dimensions = type === "custom" ? undefined : brickSizes[type as keyof typeof brickSizes];
    return { fields: [l("length", "Wall length"), l("height", "Wall height"), mm("thickness", "Wall thickness"),
      choice("unitType", "Brick or block type", [["red", "Red brick"], ["flyash", "Fly ash brick"], ["aac", "AAC block"], ["concrete", "Concrete block"], ["custom", "Custom size"]]),
      mm("unitLength", "Unit length", dimensions?.[0]), mm("unitHeight", "Unit height", dimensions?.[1]), mm("unitWidth", "Unit width", dimensions?.[2]),
      mm("joint", "Joint thickness", get(values, "bedding", "mortar") === "adhesive" ? 0.003 : 0.01),
      choice("bedding", "Bedding", [["mortar", "Cement-sand mortar"], ["adhesive", "Adhesive"]]),
      ...(get(values, "bedding", "mortar") === "mortar" ? mortarFields(6) : [n("adhesive", "Adhesive consumption (kg/m² wall)", undefined, { hint: "Enter the product's stated consumption." }), n("pack", "Adhesive bag weight (kg)", 25), rate("adhesiveRate", "Adhesive rate (₹/bag)")]),
      waste(), rate("unitRate", "Brick or block rate (₹/piece)")], groups: [openings] };
  },
  calculate(r) {
    const area = surfaceNet(r, 1, r.number("length") * r.number("height"));
    const q = masonry({ area, thickness: r.number("thickness"), unitLength: r.number("unitLength"), unitHeight: r.number("unitHeight"), unitWidth: r.number("unitWidth"), joint: r.number("joint"), waste: r.number("waste"), unitRate: r.optional("unitRate"),
      bedding: r.text("bedding") === "mortar" ? { kind: "mortar", mortar: mortar(r) } : { kind: "adhesive", kgPerArea: r.number("adhesive"), packageKg: r.number("pack"), rate: r.optional("adhesiveRate") } });
    return result("Net masonry volume = net wall area × thickness. Unit count uses the modular face area at the entered unit width.",
      [exact(row("Net wall area", area, "m²"), row("Net masonry volume", q.volume, "m³"), row("Calculated brick or block quantity", q.exactUnits), ...(q.mortar ? [row("Wet mortar with allowance", q.wetMortar!, "m³"), ...mortarExact(q.mortar)] : [row("Adhesive with allowance", q.adhesive!, "kg")])),
        order(row("Bricks or blocks to purchase", q.units), q.mortar ? row("Cement bags", q.mortar.cementBags) : row("Adhesive bags", q.packs!)), ...price(q.cost)],
      "Editable sizes are examples. Estimate assumes regular courses; verify bond, corners and special units separately.");
  },
};
const plastering: Calculator = {
  id: "plaster", title: "Plastering Calculator", description: "Estimate mortar, cement and sand for walls and ceilings.",
  form: (values) => ({ fields: [choice("finish", "Surface type", [["internal", "Internal"], ["external", "External"], ["ceiling", "Ceiling"]]), surfaceMode(), ...surfaceFields(values), n("faces", "Identical faces", 1),
    mm("thickness", "Plaster thickness", get(values, "finish", "internal") === "external" ? 0.02 : get(values, "finish", "internal") === "ceiling" ? 0.006 : 0.012), ...mortarFields(4), waste()], groups: [openings] }),
  calculate(r) {
    const area = surfaceNet(r, r.number("faces"));
    const q = plaster(area, r.number("thickness"), r.number("waste"), mortar(r));
    return result("Wet mortar = net area per face × face count × thickness. Dry materials use the entered factor and proportions.",
      [exact(row("Net plastering area", area, "m²"), row("Wet mortar", q.wet, "m³"), row("Wet mortar with allowance", q.orderWet, "m³"), ...mortarExact(q)), order(row("Full cement bags", q.cementBags)), ...price(q.cost)],
      "Opening deductions apply to every identical face. Use measured thickness and the specified mortar mix.");
  },
};
const tile: Calculator = {
  id: "tile", title: "Tile & Flooring Calculator", description: "Estimate covering, boxes, adhesive and grout for a measured area.",
  form(values) {
    const kind = get(values, "finish", "floor");
    const grout = get(values, "grout", "off") === "on";
    return { fields: [choice("finish", "Covering", [["floor", "Floor tiles"], ["wall", "Wall tiles"], ["skirting", "Skirting"], ["granite", "Granite"], ["marble", "Marble"]]), surfaceMode(), ...surfaceFields(values, kind === "skirting" ? "Skirting height" : "Width or height"),
      mm("tileLength", "Tile or piece length", 0.6), mm("tileWidth", "Tile or piece width", kind === "skirting" ? 0.1 : 0.6),
      choice("box", "Packaging basis", [["count", "Tiles per box"], ["coverage", "Box coverage"]]),
      ...(get(values, "box", "count") === "count" ? [n("tiles", "Tiles per box", 4)] : [a("boxArea", "Coverage per box")]), waste(),
      a("adhesiveArea", "Adhesive coverage per bag", { ...optional, ...advanced, hint: "Use the stated coverage for the selected product." }),
      { ...choice("grout", "Estimate grout", [["off", "No"], ["on", "Yes"]]), ...advanced },
      ...(grout ? [mm("joint", "Grout joint width", undefined, advanced), mm("jointDepth", "Grout joint depth", undefined, advanced), n("density", "Grout density (kg/m³)", 1600, advanced), n("pack", "Grout pack weight (kg)", 5, advanced), rate("groutRate", "Grout rate (₹/pack)")] : []),
      rate("boxRate", "Covering rate (₹/box)"), rate("adhesiveRate", "Adhesive rate (₹/bag)")] };
  },
  calculate(r) {
    const area = surfaceArea(r);
    const adhesive = r.optional("adhesiveArea");
    const q = flooring({ area, tileLength: r.number("tileLength"), tileWidth: r.number("tileWidth"), waste: r.number("waste"),
      box: r.text("box") === "count" ? { tiles: r.number("tiles") } : { area: r.number("boxArea") }, boxRate: r.optional("boxRate"),
      adhesive: adhesive === undefined ? undefined : { areaPerBag: adhesive, rate: r.optional("adhesiveRate") },
      grout: r.text("grout") === "on" ? { width: r.number("joint"), depth: r.number("jointDepth"), density: r.number("density"), packageKg: r.number("pack"), rate: r.optional("groutRate") } : undefined });
    return result("Tile count = coverage area ÷ face area per tile. Purchase is rounded up to full boxes after wastage.",
      [exact(row("Coverage area", area, "m²"), row("Unrounded tile requirement", q.requiredTiles), ...(q.groutKg === undefined ? [] : [row("Estimated grout", q.groutKg, "kg")])),
        order(row("Tiles needed with allowance", q.netTiles), row("Full boxes", q.boxes), row("Tiles supplied in boxes", q.tiles), ...(q.adhesiveBags === undefined ? [] : [row("Adhesive bags", q.adhesiveBags)]), ...(q.groutBags === undefined ? [] : [row("Grout packs", q.groutBags)])), ...price(q.cost)],
      "Allowance covers cutting and breakage. The grout estimate assumes rectangular tiles and uniform joints; check the product specification.");
  },
};

const paintDefaults = [
  { key: "putty", label: "Putty", unit: "kg" as const, coats: 0, coverage: 2, pack: 20 },
  { key: "primer", label: "Primer", unit: "L" as const, coats: 1, coverage: 10, pack: 4 },
  { key: "paint", label: "Paint", unit: "L" as const, coats: 2, coverage: 10, pack: 4 },
];
const painting: Calculator = {
  id: "paint", title: "Painting Calculator", description: "Estimate putty, primer and paint by area, coats and product coverage.",
  form(values) {
    return { fields: [choice("finish", "Surface type", [["interior", "Interior"], ["exterior", "Exterior"], ["ceiling", "Ceiling"]]), surfaceMode(), ...surfaceFields(values), n("faces", "Identical surfaces", 1),
      ...paintDefaults.flatMap(({ key, label, unit, coats, coverage, pack }) => [n(`${key}Coats`, `${label} coats`, coats),
        ...(Number(get(values, `${key}Coats`, String(coats))) > 0 ? [n(`${key}Coverage`, `${label} coverage (m²/${unit}/coat)`, coverage, advanced), n(`${key}Pack`, `${label} package size (${unit})`, pack, advanced), rate(`${key}Rate`, `${label} rate (₹/pack)`)] : [])]), waste()], groups: [openings] };
  },
  calculate(r) {
    const area = surfaceNet(r, r.number("faces"));
    const products = paintProducts(area, r.number("waste"), paintDefaults.map(({ key, label }) => ({ name: label, coats: r.number(`${key}Coats`), coverage: r.optional(`${key}Coverage`) ?? 0, packageSize: r.optional(`${key}Pack`) ?? 0, rate: r.optional(`${key}Rate`) })));
    return result("Product quantity = net area × coats ÷ product coverage. Round up to the chosen package size.",
      [exact(row("Net painting area", area, "m²"), ...products.map((p) => row(p.name, p.quantity, p.name === "Putty" ? "kg" : "L"))),
        order(...products.flatMap((p) => [row(`${p.name} packs`, p.packs), row(`${p.name} purchased`, p.purchase, p.name === "Putty" ? "kg" : "L")])), ...price(totalCost(...products.map((p) => p.cost)))],
      "Coverage defaults are editable estimates. Check the product label, substrate and application method. Openings apply to each identical surface.");
  },
};

const earth: Calculator = {
  id: "earthwork", title: "Excavation & Earth Filling Calculator", description: "Measure cut, backfill and loose haulage quantities separately.",
  form(values) {
    return { fields: [choice("shape", "Measurement method", [["rectangle", "Uniform depth"], ["tapered", "Tapered pit or trench"], ["varying", "Varying corner depths"]]),
      ...solidFields(get(values, "shape", "rectangle")), n("count", "Identical pits or trenches", 1), v("structure", "Permanent structure volume per pit", 0),
      n("bulking", "Loose / in-situ volume factor", 1, advanced), n("compact", "Loose / compacted volume factor", 1, advanced), waste(),
      { ...choice("haul", "Haulage basis", [["excavation", "Loose excavation"], ["backfill", "Loose backfill supply"]]), ...advanced },
      v("vehicle", "Vehicle capacity (loose volume)", undefined, { ...optional, ...advanced }), rate("vehicleRate", "Transport rate (₹/load)")] };
  },
  calculate(r) {
    const shape = solid(r);
    const q = earthwork({ shape, count: r.number("count"), structurePerPit: r.number("structure"), bulking: r.number("bulking"), loosePerCompacted: r.number("compact"), waste: r.number("waste"), vehicleCapacity: r.optional("vehicle"), rate: r.optional("vehicleRate"), haul: r.text("haul") as "excavation" | "backfill" });
    return result(`${solidFormula[shape.kind]}. Compacted backfill = excavation less permanent structures. Loads = loose volume ÷ vehicle capacity, rounded up.`,
      [exact(row("Excavation in situ", q.excavation, "m³"), row("Loose excavation volume", q.looseExcavation, "m³"), row("Compacted fill for empty excavation", q.excavation, "m³"), row("Net compacted backfill", q.backfill, "m³"), row("Loose backfill supply with allowance", q.looseBackfill, "m³")),
        ...(q.loads === undefined ? [] : [order(row("Full vehicle loads", q.loads))]), ...price(q.cost)],
      "Enter project-specific bulking and compaction factors. A factor of 1 leaves the volume unchanged.", ...(shape.kind === "rectangle" ? [] : [solidNote]));
  },
};
const staircase: Calculator = {
  id: "staircase", title: "Staircase Calculator", description: "Estimate flight geometry and concrete for stairs and landings.",
  form(values) {
    const split = get(values, "layout", "straight") !== "straight";
    return { fields: [choice("layout", "Layout", [["straight", "Straight"], ["l", "L-shaped"], ["dogleg", "Dog-legged"]]), l("rise", "Floor-to-floor height"), mm("riser", "Preferred riser height", 0.17),
      l("run", split ? "Available run, first flight" : "Available horizontal run"), ...(split ? [l("secondRun", "Available run, second flight")] : []), l("width", "Stair width"), mm("waist", "Waist slab thickness"),
      ...(split ? [l("landingLength", "Intermediate landing length"), l("landingWidth", "Intermediate landing width"), mm("landingThickness", "Landing thickness", undefined, { ...optional, hint: "Defaults to the waist thickness." })] : []), waste(), rate("rate", "Concrete rate (₹/m³)")] };
  },
  calculate(r) {
    const layout = r.text("layout") as "straight" | "l" | "dogleg";
    const waist = r.number("waist");
    const q = stairs({ layout, rise: r.number("rise"), preferredRiser: r.number("riser"), run: r.number("run"), otherRun: layout === "straight" ? undefined : r.number("secondRun"), width: r.number("width"), waist,
      landing: layout === "straight" ? undefined : { length: r.number("landingLength"), width: r.number("landingWidth"), thickness: r.optional("landingThickness") ?? waist }, waste: r.number("waste"), rate: r.optional("rate") });
    return result("Riser height = total rise ÷ riser count. Waist volume = sloping flight length × width × waist thickness. Step volume uses triangular wedges.",
      [exact(row("Total risers", q.count), row("Total treads", q.treads), row("Actual riser height", q.riser * 1000, "mm"), row("Tread width", q.tread * 1000, "mm"), row("Nosing slope", q.slope, "°"),
        ...q.flights.flatMap((flight, i) => [row(`Flight ${i + 1} risers / treads`, `${flight.risers} / ${flight.treads}`), row(`Flight ${i + 1} sloping length`, flight.length, "m")]),
        row("Waist concrete", q.waistVolume, "m³"), row("Step concrete", q.stepsVolume, "m³"), row("Intermediate landing concrete", q.landing, "m³"), row("Total concrete", q.volume, "m³")), order(row("Concrete with allowance", q.order, "m³")), ...price(q.cost)],
      "Preliminary measurement only. Available runs exclude landings. Verify headroom, layout, limits and reinforcement with the approved drawings.");
  },
};
const contact = (key: string, label: string, amount: number) => choice(key, label, [["0", "None"], ["1", "One face"], ["2", "Both faces"]], String(amount));
const shuttering: Calculator = {
  id: "formwork", title: "Shuttering & Formwork Calculator", description: "Measure only the concrete contact faces and estimate sheets.",
  form(values) {
    const type = get(values, "member", "beam");
    const circular = type === "circular";
    const lengthFaces = type === "slab" ? 0 : 2;
    const widthFaces = type === "column" || type === "footing" ? 2 : 0;
    const hasSide = circular ? Number(get(values, "curved", "100")) !== 0 : Number(get(values, "lengthFaces", String(lengthFaces))) + Number(get(values, "widthFaces", String(widthFaces))) > 0;
    const sheet = get(values, "sheets", "off") === "on";
    return { fields: [choice("member", "Member", [["beam", "Beam"], ["column", "Rectangular column"], ["slab", "Slab"], ["footing", "Footing"], ["wall", "Wall"], ["circular", "Circular column"]]),
      ...(circular ? [l("diameter", "Diameter"), n("curved", "Curved contact (%)", 100)] : [l("length", "Length"), l("width", "Width or thickness"), contact("lengthFaces", "Long side contact", lengthFaces), contact("widthFaces", "End contact", widthFaces)]),
      ...(hasSide ? [l("depth", "Contact height or depth")] : []), contact("horizontal", circular ? "Circular end contact" : "Bottom and top contact", type === "beam" || type === "slab" ? 1 : 0), n("count", "Identical members", 1),
      { ...choice("sheets", "Estimate plywood sheets", [["off", "No"], ["on", "Yes"]]), ...advanced },
      ...(sheet ? [l("sheetLength", "Sheet length", 2.44, advanced), l("sheetWidth", "Sheet width", 1.22, advanced), waste(), rate("sheetRate", "Plywood rate (₹/sheet)")] : [])] };
  },
  calculate(r) {
    const circular = r.text("member") === "circular";
    const q = formwork({ shape: circular ? "circular" : "rectangular", length: r.optional("length") ?? 0, width: r.optional("width") ?? 0, depth: r.optional("depth") ?? 0, diameter: r.optional("diameter") ?? 0, count: r.number("count"),
      lengthFaces: Number(r.text("lengthFaces")), widthFaces: Number(r.text("widthFaces")), horizontalFaces: Number(r.text("horizontal")), curvedFraction: (r.optional("curved") ?? 0) / 100,
      sheet: r.text("sheets") === "on" ? { length: r.number("sheetLength"), width: r.number("sheetWidth"), rate: r.optional("sheetRate") } : undefined, waste: r.optional("waste") ?? 0 });
    return result("Contact area = sum of selected concrete faces × member count. Circular side area = circumference × height × contact fraction.",
      [exact(row("Formwork contact area", q.area, "m²"), ...(q.exactSheets === undefined ? [] : [row("Area-equivalent sheets with allowance", q.exactSheets)])), ...(q.sheets === undefined ? [] : [order(row("Estimated full sheets", q.sheets))]), ...price(q.cost)],
      "Beam defaults to the soffit and two long sides. Include formed ends or tops only if they contact formwork. Sheet counts are area estimates without a cutting layout.");
  },
};
const landShapes: [string, string][] = [["square", "Square"], ["rectangle", "Rectangular"], ["triangle", "Triangular"], ["trapezoid", "Trapezoidal"], ["quad", "Irregular four-sided"], ["circle", "Circular"], ["direct", "Direct area conversion"]];
const landAreaOptions: [string, string][] = [["m²", "Square metre"], ["ft²", "Square foot"], ["cent", "Cent"], ["ground", "Ground (Tamil Nadu)"], ["acre", "Acre"], ["hectare", "Hectare"]];
const land: Calculator = {
  id: "land", title: "Land & Area Calculator", description: "Measure plot area, perimeter and common land-unit conversions.",
  form(values) {
    const fields = [choice("shape", "Plot shape", landShapes)];
    switch (get(values, "shape", "square")) {
      case "square": fields.push(l("side", "Side length")); break;
      case "rectangle": fields.push(l("length", "Length"), l("width", "Width")); break;
      case "triangle": fields.push(...["AB","BC","CA"].map((side) => l(side, `Side ${side}`))); break;
      case "trapezoid": fields.push(l("base", "First parallel side"), l("otherBase", "Second parallel side"), l("height", "Perpendicular height"), l("left", "First non-parallel side", undefined, { ...advanced, ...optional }), l("right", "Second non-parallel side", undefined, { ...advanced, ...optional })); break;
      case "quad": fields.push(...["AB","BC","CD","DA"].map((side) => l(side, `Side ${side}`)), l("diagonal", "Internal diagonal AC", undefined, { hint: "Enter corners in boundary order. AC must lie inside the plot." })); break;
      case "circle": fields.push(l("radius", "Radius")); break;
      case "direct": fields.push(choice("areaUnit", "Entered area unit", landAreaOptions), n("area", "Area to convert")); break;
    }
    return { fields: [...fields, { ...choice("rateUnit", "Land rate basis", landAreaOptions), ...advanced }, rate("rate", "Land rate (₹ per selected area unit)")] };
  },
  calculate(r) {
    const kind = r.text("shape");
    let shape: LandShape;
    switch (kind) {
      case "square": shape = { kind, side: r.number("side") }; break;
      case "rectangle": shape = { kind, length: r.number("length"), width: r.number("width") }; break;
      case "triangle": shape = { kind, sides: [r.number("AB"),r.number("BC"),r.number("CA")] }; break;
      case "trapezoid": {
        const left = r.optional("left"), right = r.optional("right");
        shape = { kind, a: r.number("base"), b: r.number("otherBase"), height: r.number("height"), legs: left === undefined && right === undefined ? undefined : [r.number("left"),r.number("right")] };
        break;
      }
      case "quad": shape = { kind, sides: [r.number("AB"),r.number("BC"),r.number("CD"),r.number("DA")], diagonal: r.number("diagonal") }; break;
      case "circle": shape = { kind, radius: r.number("radius") }; break;
      default: shape = { kind: "direct", area: r.number("area") * areaUnits[r.text("areaUnit") as AreaUnit] };
    }
    const q = landGeometry(shape);
    const formula = { square: "Area = side²", rectangle: "Area = length × width", triangle: "Heron’s formula uses the three side lengths.", trapezoid: "Area = mean of parallel sides × perpendicular height", quad: "Area = sum of the two triangle areas calculated with Heron’s formula.", circle: "Area = π × radius²", direct: "Area = value × the selected unit’s conversion factor" }[shape.kind];
    const value = costAt(q.area / areaUnits[r.text("rateUnit") as AreaUnit], r.optional("rate"));
    return result(formula, [exact(row("Square metres", q.area), row("Square feet", q.area / areaUnits["ft²"]), row("Cents", q.area / areaUnits.cent), row("Grounds (Tamil Nadu)", q.area / areaUnits.ground), row("Acres", q.area / areaUnits.acre), row("Hectares", q.area / areaUnits.hectare), ...(q.perimeter === undefined ? [] : [row("Perimeter", q.perimeter, "m")])),
      ...(value === undefined ? [] : [{ title: "Estimated land value", rows: [row("Value", value, "INR")] }])],
      "Tamil Nadu convention: 1 ground = 2,400 sq. ft.", ...(q.perimeter === undefined ? ["Perimeter requires boundary dimensions."] : []));
  },
};

const steelModes: [string, string][] = [["weight", "Steel Weight"], ["purchase", "Steel Purchase"], ["rings", "Rings / Stirrups"], ["slab", "Slab Reinforcement"], ["optimizer", "Steel Cutting Optimizer"]];
const stockFields = (withStock = true) => [...(withStock ? [l("stock", "Stock bar length", 12, advanced)] : []), waste(), rate("rate", "Steel rate (₹/kg)")];
const steelQuantities = (q: ReturnType<typeof steelWeight>) => [row("Weight per piece", q.perPiece, "kg"), row("Total cutting length", q.totalLength, "m"), row("Theoretical weight", q.weight, "kg"), row("Theoretical weight", q.tonnes, "t")];
const steelOrder = (q: ReturnType<typeof steelPurchase>) => [row("Planned cuts with allowance", q.plannedPieces), row("Pieces per stock bar", q.piecesPerBar), row("Full stock bars", q.bars), row("Purchase weight", q.purchaseWeight, "kg"), row("Leftover length", q.unused, "m"), row("Leftover weight", q.unusedWeight, "kg")];
const steelNotes = "Quantities only. Use bar grades, spacing, cover, anchorage and bends from approved structural drawings. Stock estimates exclude cutting kerf.";
const steel: Calculator = {
  id: "steel", title: "Steel & Reinforcement Calculator", description: "Estimate bar weight, cutting, stirrups, slab bars and stock orders.",
  form(values) {
    const mode = get(values, "mode", "weight");
    const fields = [choice("mode", "Calculation mode", steelModes)];
    const groups: FieldGroup[] = [];
    if (mode === "weight" || mode === "purchase") fields.push(mm("diameter", "Bar diameter"), l("cut", "Cutting length per piece"), n("pieces", "Pieces", 1), ...stockFields(mode === "purchase"));
    if (mode === "rings") {
      const shape = get(values, "ring", "rectangle");
      fields.push(choice("ring", "Ring shape", [["rectangle","Rectangular"], ["square","Square"], ["circle","Circular"], ["triangle","Triangular"], ["diamond","Diamond"], ["u","U-shaped"]]));
      if (shape === "circle") fields.push(l("ringDiameter", "Concrete diameter"));
      else if (shape === "square") fields.push(l("side", "Concrete side"));
      else if (shape === "triangle") fields.push(...[1, 2, 3].map((i) => l(`side${i}`, `Concrete side ${i}`)));
      else fields.push(l("width", shape === "diamond" ? "First concrete diagonal" : "Concrete width"), l("depth", shape === "diamond" ? "Second concrete diagonal" : "Concrete depth"));
      fields.push(mm("diameter", "Ring bar diameter"), mm("cover", "Concrete cover to outside of ring"), l("placement", "Placement length from first to last ring"), n("members", "Identical members", 1),
        choice("spacingMode", "Spacing", [["uniform","Uniform spacing"], ["zones","Different spacing zones"]]));
      if (get(values, "spacingMode", "uniform") === "zones") groups.push({ key: "zones", label: "Spacing zones", add: "Add spacing zone", minimum: 1, note: "List the zones in order. Their lengths must add up to the placement length.", fields: [l("length", "Zone length"), mm("spacing", "Maximum spacing")] });
      else fields.push(mm("spacing", "Maximum ring spacing"));
      fields.push(mm("hook", "Total hook extensions", 0, { ...advanced, hint: "Enter the total specified straight hook lengths per ring." }), mm("bend", "Net bend adjustment", 0, { ...advanced, signed: true, hint: "Apply the signed adjustment from the bar bending schedule." }), ...stockFields());
    }
    if (mode === "slab") fields.push(l("length", "Slab length along main bars"), l("width", "Slab width"), mm("cover", "Concrete cover"),
      mm("diameter", "Main bar diameter"), mm("spacing", "Main bar spacing"), mm("otherDiameter", "Distribution bar diameter"), mm("otherSpacing", "Distribution bar spacing"),
      l("mainExtra", "Total main anchorage / lap per bar", 0, advanced), l("otherExtra", "Total distribution anchorage / lap per bar", 0, advanced), ...stockFields());
    if (mode === "optimizer") {
      groups.push({ key: "cuts", label: "Cutting requirements", add: "Add cutting length", minimum: 1,
        fields: [mm("diameter", "Bar diameter"), field("specification", "Steel grade or specification", "text"), l("length", "Cutting length"), n("quantity", "Pieces", 1)] });
      fields.push(...stockFields(), l("reusable", "Minimum reusable leftover", 0.3, advanced));
    }
    return { fields, groups };
  },
  calculate(r) {
    const mode = r.text("mode");
    const wastePercent = r.number("waste");
    const unitRate = r.optional("rate");
    const diameter = () => r.number("diameter") * 1000;
    switch (mode) {
      case "weight": {
        const q = steelWeight(diameter(), r.number("cut"), r.number("pieces"));
        const planned = q.weight * allowance(wastePercent);
        return result("Theoretical kg per metre ≈ diameter in mm² ÷ 162. Multiply by total cutting length.",
          [exact(...steelQuantities(q)), order(row("Weight with allowance", planned, "kg")), ...price(costAt(planned, unitRate))], steelNotes);
      }
      case "purchase": {
        const q = steelPurchase(diameter(), r.number("cut"), r.number("pieces"), r.number("stock"), wastePercent, unitRate);
        return result("Pieces per bar = floor(stock length ÷ cut length). Bars = ceiling(planned pieces ÷ pieces per bar).",
          [exact(...steelQuantities(q)), order(...steelOrder(q)), ...price(q.cost)], steelNotes);
      }
      case "rings": {
        const kind = r.text("ring");
        let shape: Parameters<typeof stirrups>[0]["shape"];
        if (kind === "circle") shape = { kind, diameter: r.number("ringDiameter") };
        else if (kind === "square") shape = { kind, side: r.number("side") };
        else if (kind === "triangle") shape = { kind, sides: [r.number("side1"),r.number("side2"),r.number("side3")] };
        else shape = { kind: kind as "rectangle" | "diamond" | "u", width: r.number("width"), depth: r.number("depth") };
        const q = stirrups({ shape, diameterMm: diameter(), cover:r.number("cover"), placement:r.number("placement"), spacing:r.optional("spacing"),
          zones: r.text("spacingMode") === "zones" ? r.rows("zones").map((z) => ({ length:z.number("length"),spacing:z.number("spacing") })) : undefined,
          members:r.number("members"),hookLength:r.number("hook"),bendAdjustment:r.number("bend"),stock:r.number("stock"),waste:wastePercent,rate:unitRate });
        return result("Rings per member = 1 + sum of rounded-up spacing intervals. Cutting length = covered centreline perimeter + hooks + specified bend adjustment.",
          [exact(row("Rings per member",q.perMember),row("Total rings",q.rings),row("Cutting length per ring",q.cuttingLength,"m"),...steelQuantities(q)),order(...steelOrder(q)),...price(q.cost)],
          "Each shared zone boundary is counted once. U-shaped rings use three sides.", steelNotes);
      }
      case "slab": {
        const q = slabSteel({ length:r.number("length"),width:r.number("width"),cover:r.number("cover"),mainDiameter:diameter(),otherDiameter:r.number("otherDiameter")*1000,
          mainSpacing:r.number("spacing"),otherSpacing:r.number("otherSpacing"),mainAllowance:r.number("mainExtra"),otherAllowance:r.number("otherExtra"),stock:r.number("stock"),waste:wastePercent,rate:unitRate });
        const directions = [["Main", q.main], ["Distribution", q.distribution]] as const;
        return result("Bars = 1 + ceiling(centreline spread ÷ spacing). Cut length = clear run + specified anchorage or lap allowance.",
          [exact(...directions.flatMap(([name,x])=>[row(`${name} bars`,x.pieces),row(`${name} cutting length`,x.length,"m"),row(`${name} weight`,x.weight,"kg")]),row("Total theoretical weight",q.weight,"kg")),
            order(...directions.flatMap(([name,x])=>[row(`${name} full stock bars`,x.bars),row(`${name} leftover`,x.unused,"m")]),row("Total purchase weight",q.purchaseWeight,"kg")),...price(q.cost)],
          "One bar layer per direction. Stock is estimated separately by direction; combine compatible cuts in the optimizer to assess shared stock.", steelNotes);
      }
      default: {
        const groups=optimizeSteelCuts(r.rows("cuts").map(c=>({diameter:c.number("diameter")*1000,specification:c.text("specification"),length:c.number("length"),quantity:c.number("quantity")})),r.number("stock"),r.number("reusable"),wastePercent,unitRate);
        return result("First-fit decreasing groups compatible cuts, sorts longest first and fits each into the first available stock bar.",
          [order(row("Total full stock bars",groups.reduce((sum,g)=>sum+g.bars,0))),...groups.map(g=>({title:`${g.diameter.toFixed(2).replace(/\.?0+$/, "")} mm · ${g.specification}`,rows:[row("Stock bars",g.bars),row("Utilized length",g.utilized,"m"),row("Reusable leftover",g.reusable,"m"),row("Short offcuts",g.scrap,"m"),row("Purchase weight",g.purchaseWeight,"kg"),...g.patterns.map((p,index)=>row(`Pattern ${index+1} · ${p.count} bar${p.count===1?"":"s"}`,p.cuts.map(c=>`${+c.toFixed(5)} m`).join(" + ")+` · ${+p.remaining.toFixed(5)} m leftover`))]})), ...price(totalCost(...groups.map(g=>g.cost)))],
          "Practical cutting plan; minimum wastage is not guaranteed. Different diameters or specifications are kept separate. Pattern details are in metres.", steelNotes);
      }
    }
  },
};

export const constructionCalculators = [concrete, steel, brick, plastering, tile, painting, earth, staircase, shuttering, land];
