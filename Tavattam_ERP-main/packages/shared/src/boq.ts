export type BoqFormulaType =
  | "COUNT_LWH"
  | "COUNT_LW"
  | "COUNT_L"
  | "COUNT_LH"
  | "QUANTITY_WEIGHT"
  | "REINFORCEMENT"
  | "WALL_VOLUME"
  | "WALL_AREA"
  | "CIRCULAR_VOLUME"
  | "DIRECT_WEIGHT"
  | "NUMBER"
  | "LUMP_SUM"
  | "MANUAL"
  | "CUSTOM";

export interface BoqMeasurementValues {
  number?: number;
  length?: number;
  width?: number;
  height?: number;
  depth?: number;
  thickness?: number;
  quantity?: number;
  weight?: number;
  diameter?: number;
  cuttingLength?: number;
  faces?: number;
  radius?: number;
  [key: string]: number | undefined;
}

export type BoqEstimateAdjustments = {
  overheadPercent: number | null;
  contractorProfitPercent: number | null;
  contingencyPercent: number | null;
  discountPercent: number | null;
  gstPercent: number | null;
};

export function calculateBoqEstimateAdjustments(subtotalPaise: number, adjustments: BoqEstimateAdjustments) {
  const amount = (percent: number | null) => Math.round(subtotalPaise * Math.max(0, percent ?? 0) / 100);
  const overheadPaise = amount(adjustments.overheadPercent);
  const contractorProfitPaise = amount(adjustments.contractorProfitPercent);
  const contingencyPaise = amount(adjustments.contingencyPercent);
  const beforeDiscountPaise = subtotalPaise + overheadPaise + contractorProfitPaise + contingencyPaise;
  const discountPaise = Math.round(beforeDiscountPaise * Math.max(0, adjustments.discountPercent ?? 0) / 100);
  const taxablePaise = Math.max(0, beforeDiscountPaise - discountPaise);
  const gstPaise = Math.round(taxablePaise * Math.max(0, adjustments.gstPercent ?? 0) / 100);
  return { subtotalPaise, overheadPaise, contractorProfitPaise, contingencyPaise, beforeDiscountPaise, discountPaise, taxablePaise, gstPaise, grandTotalPaise: taxablePaise + gstPaise };
}

type Dimension = { length: number; weight: number };
type ParsedValue = { value: number; dimension: Dimension };
const DIMENSIONLESS: Dimension = { length: 0, weight: 0 };
const sameDimension = (a: Dimension, b: Dimension) => Math.abs(a.length - b.length) < 0.00001 && Math.abs(a.weight - b.weight) < 0.00001;
const combineDimension = (a: Dimension, b: Dimension, factor: 1 | -1): Dimension => ({ length: a.length + factor * b.length, weight: a.weight + factor * b.weight });

function unitDimension(unit: string): Dimension {
  if (["m", "ft", "in", "cm", "mm"].includes(unit)) return { length: 1, weight: 0 };
  if (["m²", "ft²"].includes(unit)) return { length: 2, weight: 0 };
  if (["m³", "ft³"].includes(unit)) return { length: 3, weight: 0 };
  if (["kg", "t"].includes(unit)) return { length: 0, weight: 1 };
  if (["kg/m³", "t/m³"].includes(unit)) return { length: -3, weight: 1 };
  return DIMENSIONLESS;
}

function parseSafeArithmetic(expression: string, variables: Record<string, number>, dimensions: Record<string, Dimension> = {}): ParsedValue {
  const compact = expression.replace(/\s+/g, "");
  if (!compact || compact.length > 240) throw new Error("Invalid custom formula");
  const tokens = compact.match(/[A-Za-z_][A-Za-z0-9_]*|(?:\d+\.?\d*|\.\d+)|[()+\-*/^%]/g);
  if (!tokens || tokens.join("") !== compact) throw new Error("Formula contains unsupported characters");
  let index = 0;
  const peek = () => tokens[index];
  const take = () => tokens[index++];
  const expressionParser = (): ParsedValue => {
    let left = termParser();
    while (peek() === "+" || peek() === "-") {
      const operator = take(); const right = termParser();
      if (!sameDimension(left.dimension, right.dimension)) throw new Error("Addition and subtraction require matching measurement dimensions");
      left = { value: operator === "+" ? left.value + right.value : left.value - right.value, dimension: left.dimension };
    }
    return left;
  };
  const termParser = (): ParsedValue => {
    let left = powerParser();
    while (peek() === "*" || peek() === "/") {
      const operator = take(); const right = powerParser();
      if (operator === "/" && right.value === 0) throw new Error("Formula cannot divide by zero");
      left = { value: operator === "*" ? left.value * right.value : left.value / right.value, dimension: combineDimension(left.dimension, right.dimension, operator === "*" ? 1 : -1) };
    }
    return left;
  };
  const powerParser = (): ParsedValue => {
    let left = unaryParser();
    if (peek() === "^") {
      take(); const exponent = powerParser();
      if (!sameDimension(exponent.dimension, DIMENSIONLESS)) throw new Error("Formula powers must be dimensionless");
      left = { value: left.value ** exponent.value, dimension: { length: left.dimension.length * exponent.value, weight: left.dimension.weight * exponent.value } };
    }
    return left;
  };
  const unaryParser = (): ParsedValue => {
    if (peek() === "+" || peek() === "-") { const operator = take(); const result = unaryParser(); return { ...result, value: operator === "-" ? -result.value : result.value }; }
    let result = primaryParser();
    while (peek() === "%") { take(); result = { ...result, value: result.value / 100 }; }
    return result;
  };
  const primaryParser = (): ParsedValue => {
    const token = take();
    if (!token) throw new Error("Incomplete custom formula");
    if (/^(?:\d+\.?\d*|\.\d+)$/.test(token)) return { value: Number(token), dimension: DIMENSIONLESS };
    if (token === "(") { const result = expressionParser(); if (take() !== ")") throw new Error("Unbalanced formula parentheses"); return result; }
    if (/^[A-Za-z_]/.test(token)) {
      const key = token.toLowerCase();
      if (key === "pi") return { value: Math.PI, dimension: DIMENSIONLESS };
      if (["sqrt", "sin", "cos", "tan"].includes(key) && peek() === "(") {
        take(); const argument = expressionParser(); if (take() !== ")") throw new Error("Unbalanced function parentheses");
        if (["sin", "cos", "tan"].includes(key) && !sameDimension(argument.dimension, DIMENSIONLESS)) throw new Error("Trigonometric functions require an angle or dimensionless value");
        if (key === "sqrt" && argument.value < 0) throw new Error("Square root requires a non-negative value");
        return key === "sqrt" ? { value: Math.sqrt(argument.value), dimension: { length: argument.dimension.length / 2, weight: argument.dimension.weight / 2 } }
          : { value: Math[key as "sin" | "cos" | "tan"](argument.value * Math.PI / 180), dimension: DIMENSIONLESS };
      }
      if (!(token in variables)) throw new Error(`Unknown formula variable: ${token}`);
      return { value: Number(variables[token] ?? 0), dimension: dimensions[token] ?? DIMENSIONLESS };
    }
    throw new Error("Invalid custom formula");
  };
  const result = expressionParser();
  if (index !== tokens.length || !Number.isFinite(result.value)) throw new Error("Invalid custom formula result");
  return result;
}

/** Evaluates arithmetic through a restricted parser. It never executes JavaScript. */
export function evaluateSafeArithmetic(expression: string, variables: Record<string, number>): number {
  return parseSafeArithmetic(expression, variables).value;
}

export function extractBoqFormulaVariables(expression: string): string[] {
  const reserved = new Set(["pi", "sqrt", "sin", "cos", "tan"]);
  return [...new Set(expression.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [])].filter((name) => !reserved.has(name.toLowerCase()));
}

export function defaultBoqVariableUnit(name: string): string {
  if (["length", "width", "height", "depth", "thickness", "cuttingLength", "radius", "innerRadius", "outerRadius", "topLength", "topWidth"].includes(name)) return "m";
  if (name === "diameter") return "mm";
  if (name === "area" || name === "area2") return "m²";
  if (name === "volume") return "m³";
  if (name === "weight") return "kg";
  if (name === "density") return "kg/m³";
  if (name === "angle") return "deg";
  return "No.";
}

export function validateBoqCustomFormula(expression: string, variableUnits: Record<string, string>, billingUnit: string): number {
  const names = extractBoqFormulaVariables(expression);
  if (!names.length) throw new Error("Formula must contain at least one measurement variable");
  const missing = names.filter((name) => !variableUnits[name]);
  if (missing.length) throw new Error(`Select measurement units for: ${missing.join(", ")}`);
  const sample = Object.fromEntries(names.map((name) => [name, 2]));
  const dimensions = Object.fromEntries(names.map((name) => [name, unitDimension(variableUnits[name]!)]));
  const result = parseSafeArithmetic(expression, sample, dimensions);
  if (!sameDimension(result.dimension, unitDimension(billingUnit))) throw new Error("Formula result is not dimensionally compatible with the billing unit");
  if (!Number.isFinite(result.value) || result.value < 0) throw new Error("Formula sample result must be a finite, non-negative quantity");
  return Math.round(result.value * 10000) / 10000;
}

export type BoqFormulaDefinition = { id: string; group: string; label: string; explanation: string; formulaType: BoqFormulaType; expression: string | null; fields: string[]; variableUnits: Record<string, string>; units: string[] };
const definition = (id: string, group: string, label: string, explanation: string, formulaType: BoqFormulaType, expression: string | null, fields: string[], variableUnits: Record<string, string>, units: string[]): BoqFormulaDefinition => ({ id, group, label, explanation, formulaType, expression, fields, variableUnits, units });
export const BOQ_FORMULA_LIBRARY: BoqFormulaDefinition[] = [
  definition("running_length", "Length & Perimeter", "Running length", "Pipes, conduits, skirting and linear works.", "COUNT_L", null, ["number", "length"], { number: "No.", length: "m" }, ["m", "ft"]),
  definition("rectangular_perimeter", "Length & Perimeter", "Rectangular perimeter", "Boundary walls, frames and room perimeters.", "CUSTOM", "number * 2 * (length + width)", ["number", "length", "width"], { number: "No.", length: "m", width: "m" }, ["m", "ft"]),
  definition("circular_circumference", "Length & Perimeter", "Circular circumference", "Circular edges, tanks and rings.", "CUSTOM", "number * 2 * pi * radius", ["number", "radius"], { number: "No.", radius: "m" }, ["m", "ft"]),
  definition("rectangular_area", "Area & Surface Area", "Rectangular area", "Floors, slabs, tiling and waterproofing.", "COUNT_LW", null, ["number", "length", "width"], { number: "No.", length: "m", width: "m" }, ["m²", "ft²"]),
  definition("wall_area", "Area & Surface Area", "Wall area", "Plastering, painting and wall finishes including faces.", "WALL_AREA", null, ["number", "length", "height", "faces"], { number: "No.", length: "m", height: "m", faces: "No." }, ["m²", "ft²"]),
  definition("circular_area", "Area & Surface Area", "Circular area", "Circular slabs, pits and bases.", "CUSTOM", "number * pi * radius^2", ["number", "radius"], { number: "No.", radius: "m" }, ["m²", "ft²"]),
  definition("triangular_area", "Area & Surface Area", "Triangular area", "Gables, triangular panels and pitched surfaces.", "CUSTOM", "number * width * height / 2", ["number", "width", "height"], { number: "No.", width: "m", height: "m" }, ["m²", "ft²"]),
  definition("trapezoidal_area", "Area & Surface Area", "Trapezoidal area", "Trapezoidal panels, drains and elevations.", "CUSTOM", "number * (length + width) * height / 2", ["number", "length", "width", "height"], { number: "No.", length: "m", width: "m", height: "m" }, ["m²", "ft²"]),
  definition("cylindrical_surface", "Area & Surface Area", "Cylindrical surface area", "Total surface of circular columns, pipes and tanks.", "CUSTOM", "number * 2 * pi * radius * (radius + height)", ["number", "radius", "height"], { number: "No.", radius: "m", height: "m" }, ["m²", "ft²"]),
  definition("rectangular_volume", "Volume", "Rectangular volume", "Concrete, excavation and rectangular solids.", "COUNT_LWH", null, ["number", "length", "width", "depth"], { number: "No.", length: "m", width: "m", depth: "m" }, ["m³", "ft³"]),
  definition("wall_volume", "Volume", "Wall volume", "Brickwork, blockwork and wall concrete.", "WALL_VOLUME", null, ["number", "length", "height", "thickness"], { number: "No.", length: "m", height: "m", thickness: "m" }, ["m³", "ft³"]),
  definition("circular_volume", "Volume", "Circular volume", "Circular columns, piles and tanks.", "CIRCULAR_VOLUME", null, ["number", "radius", "height"], { number: "No.", radius: "m", height: "m" }, ["m³", "ft³"]),
  definition("hollow_cylinder", "Volume", "Hollow cylinder volume", "Pipes, annular foundations and hollow tanks.", "CUSTOM", "number * pi * (outerRadius^2 - innerRadius^2) * height", ["number", "outerRadius", "innerRadius", "height"], { number: "No.", outerRadius: "m", innerRadius: "m", height: "m" }, ["m³", "ft³"]),
  definition("trapezoidal_prism", "Volume", "Trapezoidal prism volume", "Drains, channels and trapezoidal footings.", "CUSTOM", "number * (length + width) * height * depth / 2", ["number", "length", "width", "height", "depth"], { number: "No.", length: "m", width: "m", height: "m", depth: "m" }, ["m³", "ft³"]),
  definition("average_section", "Volume", "Average section volume", "Earthwork between two measured cross-sections.", "CUSTOM", "number * (area + area2) * length / 2", ["number", "area", "area2", "length"], { number: "No.", area: "m²", area2: "m²", length: "m" }, ["m³", "ft³"]),
  definition("tapered_footing", "Volume", "Tapered footing volume", "Frustum-shaped isolated and pedestal footings.", "CUSTOM", "number * height * (length * width + topLength * topWidth + sqrt(length * width * topLength * topWidth)) / 3", ["number", "length", "width", "topLength", "topWidth", "height"], { number: "No.", length: "m", width: "m", topLength: "m", topWidth: "m", height: "m" }, ["m³", "ft³"]),
  definition("reinforcement", "Weight", "Steel reinforcement weight", "Reinforcement bars using d²/162 kg per metre.", "REINFORCEMENT", null, ["number", "cuttingLength", "diameter"], { number: "No.", cuttingLength: "m", diameter: "mm" }, ["kg", "t"]),
  definition("volume_density", "Weight", "Volume × Density", "Concrete, masonry, soil or material weight from volume and density.", "CUSTOM", "number * volume * density", ["number", "volume", "density"], { number: "No.", volume: "m³", density: "kg/m³" }, ["kg", "t"]),
  definition("direct_weight", "Weight", "Direct weight", "Measured or supplier-certified weight.", "DIRECT_WEIGHT", null, ["weight"], { weight: "kg" }, ["kg", "t"]),
  definition("number", "Other", "Number of units", "Doors, fixtures, equipment and countable work.", "NUMBER", null, ["number"], { number: "No." }, ["No.", "Point"]),
  definition("manual", "Other", "Manual quantity", "A verified quantity entered directly.", "MANUAL", null, ["quantity"], { quantity: "No." }, ["No.", "Point", "m", "m²", "m³", "kg"]),
  definition("lump_sum", "Other", "Lump sum", "One complete scope priced as a single amount.", "LUMP_SUM", null, ["quantity"], { quantity: "LS" }, ["LS"]),
  definition("custom", "Other", "Custom formula", "Build a validated formula for a specialised construction measurement.", "CUSTOM", "number * length * width", ["number", "length", "width"], { number: "No.", length: "m", width: "m" }, ["m²", "ft²"]),
];

export function convertLengthToMetres(value: number, unit: string): number {
  if (!Number.isFinite(value)) return 0;
  switch (unit) {
    case "ft": return value * 0.3048;
    case "in": return value * 0.0254;
    case "mm": return value / 1000;
    case "cm": return value / 100;
    case "m": return value;
    default: throw new Error(`Unsupported measurement unit: ${unit}`);
  }
}

function lengthValue(values: BoqMeasurementValues, key: string, unit: string): number {
  const value = Math.max(0, Number(values[key] ?? 0));
  const inches = unit === "ft" ? Math.max(0, Number(values[`${key}Inches`] ?? 0)) : 0;
  return convertLengthToMetres(value + inches / 12, unit);
}

export function getBoqQuantityDimension(formulaType: BoqFormulaType): "VOLUME" | "AREA" | "LENGTH" | "WEIGHT" | "COUNT" | "LUMP_SUM" {
  if (["COUNT_LWH", "WALL_VOLUME", "CIRCULAR_VOLUME"].includes(formulaType)) return "VOLUME";
  if (["COUNT_LW", "COUNT_LH", "WALL_AREA"].includes(formulaType)) return "AREA";
  if (formulaType === "COUNT_L") return "LENGTH";
  if (["QUANTITY_WEIGHT", "REINFORCEMENT", "DIRECT_WEIGHT"].includes(formulaType)) return "WEIGHT";
  if (formulaType === "LUMP_SUM") return "LUMP_SUM";
  return "COUNT";
}

export function convertBoqBaseQuantity(value: number, billingUnit: string): number {
  const factors: Record<string, number> = {
    "m³": 1, "ft³": 35.3146667,
    "m²": 1, "ft²": 10.7639104,
    "m": 1, "ft": 3.2808399,
    "kg": 1, "t": 0.001,
    "No.": 1, "Point": 1, "LS": 1,
  };
  const factor = factors[billingUnit];
  if (factor === undefined) throw new Error(`Unsupported billing unit: ${billingUnit}`);
  return Math.round(value * factor * 10000) / 10000;
}

export function calculateBoqQuantityInBillingUnit(
  formulaType: BoqFormulaType,
  values: BoqMeasurementValues,
  inputUnit: string,
  billingUnit: string,
  customExpression?: string | null,
  customVariableUnits: Record<string, string> = {},
): number {
  const base = calculateBoqMeasurement(formulaType, values, inputUnit, customExpression, customVariableUnits);
  return formulaType === "MANUAL" || formulaType === "LUMP_SUM" ? base : convertBoqBaseQuantity(base, billingUnit);
}

export function compatibleBoqBillingUnits(formulaType: BoqFormulaType): string[] {
  const dimension = getBoqQuantityDimension(formulaType);
  if (dimension === "VOLUME") return ["m³", "ft³"];
  if (dimension === "AREA") return ["m²", "ft²"];
  if (dimension === "LENGTH") return ["m", "ft"];
  if (dimension === "WEIGHT") return ["kg", "t"];
  if (dimension === "LUMP_SUM") return ["LS"];
  return ["No.", "Point"];
}

export function calculateBoqMeasurement(
  formulaType: BoqFormulaType,
  values: BoqMeasurementValues,
  lengthUnit = "m",
  customExpression?: string | null,
  customVariableUnits: Record<string, string> = {},
): number {
  const n = Math.max(0, values.number ?? 1);
  const l = lengthValue(values, "length", lengthUnit);
  const w = lengthValue(values, "width", lengthUnit);
  const h = lengthValue(values, values.height !== undefined ? "height" : values.depth !== undefined ? "depth" : "thickness", lengthUnit);
  let result = 0;
  if (formulaType === "COUNT_LWH") result = n * l * w * h;
  else if (formulaType === "COUNT_LW") result = n * l * w;
  else if (formulaType === "COUNT_L") result = n * l;
  else if (formulaType === "COUNT_LH") result = n * l * h;
  else if (formulaType === "QUANTITY_WEIGHT") result = Math.max(0, values.quantity ?? 0) * Math.max(0, values.weight ?? 0);
  else if (formulaType === "REINFORCEMENT") {
    const diameter = Math.max(0, values.diameter ?? 0);
    const cuttingLength = lengthValue(values, "cuttingLength", lengthUnit);
    result = Math.max(0, values.number ?? values.quantity ?? 0) * cuttingLength * (diameter * diameter / 162);
  } else if (formulaType === "WALL_VOLUME") {
    result = n * l * lengthValue(values, "height", lengthUnit) * lengthValue(values, "thickness", lengthUnit);
  } else if (formulaType === "WALL_AREA") {
    result = n * l * lengthValue(values, "height", lengthUnit) * Math.max(1, values.faces ?? 1);
  } else if (formulaType === "CIRCULAR_VOLUME") {
    const radius = lengthValue(values, "radius", lengthUnit);
    result = n * Math.PI * radius * radius * lengthValue(values, "height", lengthUnit);
  } else if (formulaType === "DIRECT_WEIGHT") {
    const weight = Math.max(0, values.weight ?? values.quantity ?? 0);
    result = lengthUnit === "t" ? weight * 1000 : weight;
  } else if (formulaType === "NUMBER" || formulaType === "LUMP_SUM") {
    result = Math.max(0, values.number ?? values.quantity ?? (formulaType === "LUMP_SUM" ? 1 : 0));
  } else if (formulaType === "MANUAL") result = Math.max(0, values.quantity ?? 0);
  else if (formulaType === "CUSTOM") {
    const converted: Record<string, number> = {};
    for (const [key, value] of Object.entries(values)) converted[key] = Math.max(0, Number(value ?? 0));
    for (const key of ["length", "width", "height", "depth", "thickness", "cuttingLength", "radius"]) {
      if (key in converted && !customVariableUnits[key]) converted[key] = convertLengthToMetres(converted[key]!, lengthUnit);
    }
    for (const [key, unit] of Object.entries(customVariableUnits)) {
      if (!(key in converted)) continue;
      const value = converted[key]!;
      if (["ft", "in", "cm", "mm"].includes(unit)) converted[key] = convertLengthToMetres(value, unit);
      else if (unit === "ft²") converted[key] = value / 10.7639104;
      else if (unit === "ft³") converted[key] = value / 35.3146667;
      else if (unit === "t" || unit === "t/m³") converted[key] = value * 1000;
    }
    result = evaluateSafeArithmetic(customExpression ?? "", converted);
  }
  if (!Number.isFinite(result) || result < 0) throw new Error("Calculated quantity is invalid");
  return Math.round(result * 10000) / 10000;
}

type BoqMeasurementItem = { name: string; formulaType: BoqFormulaType; isCustom?: boolean };
type AlternativeField = { key: string; label: string; kind: "count" | "length" | "area"; allowZero?: boolean };
const count: AlternativeField = { key: "number", label: "Number", kind: "count" };
const faces: AlternativeField = { key: "faces", label: "Faces", kind: "count" };
const dimension = (key: string, label: string, allowZero = false): AlternativeField => ({ key, label, kind: "length", allowZero });
const length = dimension("length", "Length");
const width = dimension("width", "Width");
const height = dimension("height", "Height");
const thickness = dimension("thickness", "Thickness");

const alternativeMethods = {
  quadrilateral: { label: "Irregular Four-Sided", fields: [dimension("sideAB", "Side AB"), dimension("sideBC", "Side BC"), dimension("sideCD", "Side CD"), dimension("sideDA", "Side DA"), dimension("diagonalAC", "Internal diagonal AC")] },
  triangle: { label: "Triangular", fields: [dimension("width", "Base"), dimension("height", "Perpendicular height")] },
  trapezoid: { label: "Trapezoidal", fields: [dimension("length", "First parallel side"), dimension("width", "Second parallel side"), dimension("height", "Perpendicular height")] },
  direct_area: { label: "Direct Area", fields: [{ key: "area", label: "Measured area", kind: "area" }] },
  varying_depth: { label: "Varying Depth", fields: [length, width, ...[1, 2, 3, 4].map((corner) => dimension(`depth${corner}`, `Corner ${corner} depth`, true))] },
  stepped: { label: "Stepped", fields: [dimension("length", "Base length"), dimension("width", "Base width"), dimension("depth", "Base tier height"), dimension("topLength", "Upper tier length"), dimension("topWidth", "Upper tier width"), dimension("height", "Upper tier height")] },
  tapered: { label: "Tapered", fields: [dimension("length", "Bottom length"), dimension("width", "Bottom width"), dimension("topLength", "Top length", true), dimension("topWidth", "Top width", true), dimension("depth", "Total perpendicular height")] },
  varying_height: { label: "Varying Height", fields: [length, dimension("startHeight", "Start height", true), dimension("endHeight", "End height", true)] },
  circular: { label: "Circular", fields: [dimension("radius", "Radius"), height] },
} satisfies Record<string, { label: string; fields: AlternativeField[] }>;

const areaMethods = ["quadrilateral", "triangle", "trapezoid", "direct_area"] as const;
type MethodId = keyof typeof alternativeMethods;
type MethodGroup = { names: string[]; formulas: BoqFormulaType[]; defaultLabel: string; methods: readonly MethodId[] };
const methodGroups: MethodGroup[] = [
  { names: ["Site Clearing", "Setting Out", "Floor Tiling", "External Paving", "Terrace Waterproofing", "Toilet Waterproofing"], formulas: ["COUNT_LW"], defaultLabel: "Rectangular", methods: areaMethods },
  { names: ["Roof Slabs"], formulas: ["COUNT_LWH"], defaultLabel: "Rectangular", methods: areaMethods },
  { names: ["Earthwork Excavation", "Earth Filling and Compaction", "Backfilling Around Foundation"], formulas: ["COUNT_LWH"], defaultLabel: "Uniform Depth", methods: ["varying_depth"] },
  { names: ["RCC Footing"], formulas: ["COUNT_LWH"], defaultLabel: "Rectangular", methods: ["stepped", "tapered"] },
  { names: ["Foundation Masonry", "External Wall Masonry"], formulas: ["WALL_VOLUME", "COUNT_LWH"], defaultLabel: "Uniform Height", methods: ["varying_height"] },
  { names: ["Internal Partition Masonry", "Internal Wall Plaster", "External Wall Plaster", "Wall Tiling", "Internal Painting", "External Painting"], formulas: ["WALL_AREA", "COUNT_LH"], defaultLabel: "Uniform Height", methods: ["varying_height"] },
  { names: ["Foundation Formwork", "Column, Beam and Slab Formwork"], formulas: ["COUNT_LH", "COUNT_LW"], defaultLabel: "Rectangular", methods: ["circular"] },
];

export function getBoqMeasurementMethods(item: BoqMeasurementItem) {
  const group = item.isCustom ? undefined : methodGroups.find(({ names, formulas }) => names.includes(item.name) && formulas.includes(item.formulaType));
  if (!group) return undefined;
  return {
    defaultLabel: group.defaultLabel,
    alternatives: group.methods.map((id) => {
      const method = alternativeMethods[id];
      const fields: AlternativeField[] = [count, ...method.fields];
      if (item.name === "Roof Slabs" || (id === "varying_height" && getBoqQuantityDimension(item.formulaType) === "VOLUME")) fields.push(thickness);
      if (id === "varying_height" && item.formulaType === "WALL_AREA") fields.push(faces);
      return { id, label: method.label, fields };
    }),
  };
}

const triangleArea = (a: number, b: number, c: number) => {
  const [longest, middle, shortest] = [a, b, c].sort((x, y) => y - x) as [number, number, number];
  if (shortest <= longest - middle) throw new Error("The internal diagonal must form a valid triangle with each pair of sides");
  return Math.sqrt((longest + (middle + shortest)) * (shortest - (longest - middle)) * (shortest + (longest - middle)) * (longest + (middle - shortest))) / 4;
};

const presetExpression = (id: string) => BOQ_FORMULA_LIBRARY.find((entry) => entry.id === id)!.expression!;
const triangularAreaExpression = presetExpression("triangular_area");
const trapezoidalAreaExpression = presetExpression("trapezoidal_area");
const circumferenceExpression = presetExpression("circular_circumference");

export function calculateBoqAlternativeQuantity(item: BoqMeasurementItem & { unit: string }, methodId: string, values: BoqMeasurementValues, lengthUnit: string) {
  const method = getBoqMeasurementMethods(item)?.alternatives.find(({ id }) => id === methodId);
  if (!method) throw new Error("Measurement method is not available for this work item");
  if (!compatibleBoqBillingUnits(item.formulaType).includes(item.unit)) throw new Error("Billing unit is not compatible with this work item");

  const dimensions: Record<string, number> = {};
  for (const { key, label, kind, allowZero } of method.fields) {
    const inches = kind === "length" && lengthUnit === "ft" ? values[`${key}Inches`] : undefined;
    const value = values[key] ?? (kind === "count" ? 1 : inches === undefined ? NaN : 0);
    if (!Number.isFinite(value) || value < 0 || (inches !== undefined && (!Number.isFinite(inches) || inches < 0 || inches >= 12))) throw new Error(`Enter a valid ${label.toLowerCase()}`);
    const base = kind === "length" ? lengthValue(values, key, lengthUnit) : kind === "area" ? value * convertLengthToMetres(1, lengthUnit) ** 2 : value;
    if (!allowZero && base === 0) throw new Error(`${label} must be greater than zero`);
    dimensions[key] = base;
  }

  const { number = 1, length: l = 0, width: w = 0, height: h = 0, depth = 0, thickness: t = 1, faces: faceCount = 1 } = dimensions;
  let quantity: number;
  switch (method.id) {
    case "quadrilateral": {
      const { sideAB = 0, sideBC = 0, sideCD = 0, sideDA = 0, diagonalAC = 0 } = dimensions;
      quantity = number * (triangleArea(sideAB, sideBC, diagonalAC) + triangleArea(sideCD, sideDA, diagonalAC)) * t;
      break;
    }
    case "triangle":
      quantity = evaluateSafeArithmetic(triangularAreaExpression, dimensions) * t;
      break;
    case "trapezoid":
      quantity = evaluateSafeArithmetic(trapezoidalAreaExpression, dimensions) * t;
      break;
    case "direct_area":
      quantity = number * dimensions.area! * t;
      break;
    case "varying_depth": {
      // The mean of the four corners integrates a bilinear depth over a rectangular plan.
      const meanDepth = (dimensions.depth1! + dimensions.depth2! + dimensions.depth3! + dimensions.depth4!) / 4;
      quantity = number * l * w * meanDepth;
      break;
    }
    case "stepped":
      quantity = number * (l * w * depth + dimensions.topLength! * dimensions.topWidth! * h);
      break;
    case "tapered": {
      // Aligned rectangles with linearly varying dimensions have a quadratic section area.
      const topLength = dimensions.topLength!, topWidth = dimensions.topWidth!;
      const middleArea = (l + topLength) * (w + topWidth) / 4;
      quantity = number * depth * (l * w + 4 * middleArea + topLength * topWidth) / 6;
      break;
    }
    case "varying_height":
      quantity = number * l * (dimensions.startHeight! + dimensions.endHeight!) / 2 * t * faceCount;
      break;
    case "circular":
      quantity = evaluateSafeArithmetic(circumferenceExpression, dimensions) * h;
      break;
  }
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("Calculated quantity must be greater than zero");
  return convertBoqBaseQuantity(quantity, item.unit);
}
