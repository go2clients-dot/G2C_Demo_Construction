import { convertLengthToMetres } from "@tavattam/shared";

export const FOOT = convertLengthToMetres(1, "ft");
export const INCH = convertLengthToMetres(1, "in");
const tolerance = (value: number) => Number.EPSILON * Math.max(1, Math.abs(value)) * 8;
export const purchaseUnits = (quantity: number) => quantity === 0 ? 0 : Math.max(1, Math.ceil(quantity - tolerance(quantity)));

export function positive(value: number, label: string) {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be greater than zero.`);
  return value;
}
export function nonNegative(value: number, label: string) {
  if (!Number.isFinite(value) || value < 0) throw new Error(`${label} must be zero or greater.`);
  return value;
}
export function whole(value: number, label: string, minimum = 1) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`${label} must be a whole number of at least ${minimum}.`);
  return value;
}
export const allowance = (percent: number) => 1 + nonNegative(percent, "Wastage") / 100;
export const costAt = (quantity: number, rate?: number) => rate === undefined ? undefined : quantity * nonNegative(rate, "Rate");
export const totalCost = (...costs: (number | undefined)[]) => costs.some((cost) => cost !== undefined) ? costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0) : undefined;

export function triangleArea(a: number, b: number, c: number) {
  const [long, mid, short] = [positive(a, "Side"), positive(b, "Side"), positive(c, "Side")].sort((x, y) => y - x) as [number, number, number];
  if (short <= long - mid + tolerance(long)) throw new Error("These dimensions do not form a valid triangle.");
  return Math.sqrt((long + (mid + short)) * (short - (long - mid)) * (short + (long - mid)) * (long + (mid - short))) / 4;
}
export function taperedVolume(length: number, width: number, topLength: number, topWidth: number, height: number) {
  const base = positive(length, "Bottom length") * positive(width, "Bottom width");
  const top = nonNegative(topLength, "Top length") * nonNegative(topWidth, "Top width");
  const middle = (length + topLength) * (width + topWidth) / 4;
  return positive(height, "Perpendicular height") * (base + 4 * middle + top) / 6;
}

type Volume = { kind: "rectangle"; length: number; width: number; depth: number }
  | { kind: "circle"; diameter: number; depth: number }
  | { kind: "tapered"; length: number; width: number; topLength: number; topWidth: number; depth: number }
  | { kind: "varying"; length: number; width: number; depths: [number, number, number, number] }
  | { kind: "direct"; volume: number };
export function solidVolume(input: Volume, count: number) {
  const n = whole(count, "Number of members");
  switch (input.kind) {
    case "rectangle": return n * positive(input.length, "Length") * positive(input.width, "Width") * positive(input.depth, "Depth");
    case "circle": return n * Math.PI * (positive(input.diameter, "Diameter") / 2) ** 2 * positive(input.depth, "Depth");
    case "tapered": return n * taperedVolume(input.length, input.width, input.topLength, input.topWidth, input.depth);
    case "varying": return n * positive(input.length, "Length") * positive(input.width, "Width") * positive(input.depths.reduce((sum, depth) => sum + nonNegative(depth, "Corner depth"), 0) / 4, "Mean depth");
    case "direct": return n * positive(input.volume, "Volume per member");
  }
}

type BulkRates = { cement?: number; sand?: number; aggregate?: number };
const bulkCost = (cementBags: number, sandVolume: number, aggregateVolume: number, rates: BulkRates) =>
  totalCost(costAt(cementBags, rates.cement), costAt(sandVolume, rates.sand), costAt(aggregateVolume, rates.aggregate));

export function concreteMaterials(input: {
  shape: Volume; count: number; waste: number; mix: "nominal" | "design" | "ready";
  parts: [number, number, number]; design: [number, number, number]; densities: [number, number, number];
  bagWeight: number; dryFactor: number; waterCement?: number; rates: BulkRates; readyRate?: number;
}) {
  const volume = solidVolume(input.shape, input.count);
  const orderVolume = volume * allowance(input.waste);
  if (input.mix === "ready") return { volume, orderVolume, cost: costAt(orderVolume, input.readyRate) };
  const [cementDensity, sandDensity, aggregateDensity] = input.densities.map((v) => positive(v, "Material density")) as [number, number, number];
  const [cementKg, sandKg, aggregateKg] = input.mix === "design"
    ? input.design.map((value) => positive(value, "Design-mix quantity per m³") * orderVolume) as [number, number, number]
    : (() => {
        const parts = input.parts.map((part) => positive(part, "Mix proportion"));
        const dryVolumePerPart = orderVolume * positive(input.dryFactor, "Dry-volume factor") / parts.reduce((a, b) => a + b, 0);
        return parts.map((part, index) => part * dryVolumePerPart * input.densities[index]!) as [number, number, number];
      })();
  const cementBags = purchaseUnits(cementKg / positive(input.bagWeight, "Cement bag weight"));
  const sandVolume = sandKg / sandDensity;
  const aggregateVolume = aggregateKg / aggregateDensity;
  return { volume, orderVolume, cementKg, cementBags, cementVolume: cementKg / cementDensity, sandKg, sandVolume, aggregateKg, aggregateVolume,
    water: input.waterCement === undefined ? undefined : cementKg * positive(input.waterCement, "Water-cement ratio"),
    cost: bulkCost(cementBags, sandVolume, aggregateVolume, input.rates) };
}

export type Opening = { width: number; height: number; count: number };
export function netSurface(grossPerFace: number, faces: number, openings: Opening[]) {
  const gross = positive(grossPerFace, "Surface area");
  const deduction = openings.reduce((sum, opening) => sum + positive(opening.width, "Opening width") * positive(opening.height, "Opening height") * whole(opening.count, "Opening count"), 0);
  if (deduction >= gross - tolerance(gross)) throw new Error("Opening deductions must be smaller than the surface area.");
  return (gross - deduction) * whole(faces, "Number of faces");
}
export function mortarMaterials(wet: number, mix: [number, number], dryFactor: number, cementDensity: number, bagWeight: number, rates: BulkRates) {
  const [cement, sand] = mix.map((part) => positive(part, "Mortar proportion")) as [number, number];
  const volumePerPart = nonNegative(wet, "Mortar volume") * positive(dryFactor, "Dry-volume factor") / (cement + sand);
  const cementKg = volumePerPart * cement * positive(cementDensity, "Cement density");
  const cementBags = purchaseUnits(cementKg / positive(bagWeight, "Cement bag weight"));
  const sandVolume = volumePerPart * sand;
  return { cementKg, cementBags, sandVolume, cost: bulkCost(cementBags, sandVolume, 0, rates) };
}
type Mortar = { mix: [number, number]; dryFactor: number; cementDensity: number; bagWeight: number; rates: BulkRates };
export function masonry(input: { area: number; thickness: number; unitLength: number; unitHeight: number; unitWidth: number; joint: number; waste: number; unitRate?: number;
  bedding: { kind: "mortar"; mortar: Mortar } | { kind: "adhesive"; kgPerArea: number; packageKg: number; rate?: number } }) {
  const volume = positive(input.area, "Masonry area") * positive(input.thickness, "Wall thickness");
  const width = positive(input.unitWidth, "Unit width");
  const length = positive(input.unitLength, "Unit length");
  const height = positive(input.unitHeight, "Unit height");
  const joint = nonNegative(input.joint, "Joint thickness");
  if (width > input.thickness + tolerance(input.thickness)) throw new Error("Unit width cannot exceed the wall thickness for the selected orientation.");
  const exactUnits = volume / ((length + joint) * (height + joint) * width);
  const factor = allowance(input.waste);
  const units = purchaseUnits(exactUnits * factor);
  const unitCost = costAt(units, input.unitRate);
  if (input.bedding.kind === "adhesive") {
    const adhesive = input.area * positive(input.bedding.kgPerArea, "Adhesive consumption") * factor;
    const packs = purchaseUnits(adhesive / positive(input.bedding.packageKg, "Adhesive bag weight"));
    return { volume, exactUnits, units, adhesive, packs, cost: totalCost(unitCost, costAt(packs, input.bedding.rate)) };
  }
  const wetMortar = Math.max(0, volume - exactUnits * length * height * width) * factor;
  const m = input.bedding.mortar;
  const mortar = mortarMaterials(wetMortar, m.mix, m.dryFactor, m.cementDensity, m.bagWeight, m.rates);
  return { volume, exactUnits, units, wetMortar, mortar, cost: totalCost(unitCost, mortar.cost) };
}
export function plaster(area: number, thickness: number, waste: number, mortar: Mortar) {
  const wet = positive(area, "Plaster area") * positive(thickness, "Plaster thickness");
  const orderWet = wet * allowance(waste);
  return { wet, orderWet, ...mortarMaterials(orderWet, mortar.mix, mortar.dryFactor, mortar.cementDensity, mortar.bagWeight, mortar.rates) };
}

export function flooring(input: { area: number; tileLength: number; tileWidth: number; waste: number; box: { tiles: number } | { area: number }; boxRate?: number;
  adhesive?: { areaPerBag: number; rate?: number }; grout?: { width: number; depth: number; density: number; packageKg: number; rate?: number } }) {
  const area = positive(input.area, "Coverage area");
  const tileArea = positive(input.tileLength, "Tile length") * positive(input.tileWidth, "Tile width");
  const requiredTiles = area / tileArea;
  const purchaseArea = area * allowance(input.waste);
  const netTiles = purchaseUnits(purchaseArea / tileArea);
  let tilesPerBox: number;
  let boxes: number;
  if ("tiles" in input.box) {
    tilesPerBox = whole(input.box.tiles, "Tiles per box");
    boxes = purchaseUnits(netTiles / tilesPerBox);
  } else {
    const coverage = positive(input.box.area, "Box coverage");
    tilesPerBox = Math.round(coverage / tileArea);
    if (tilesPerBox < 1 || Math.abs(coverage - tilesPerBox * tileArea) > coverage * 0.02) throw new Error("Box coverage must agree with the tile dimensions. Enter tiles per box if the label uses a different measurement basis.");
    boxes = Math.max(purchaseUnits(netTiles / tilesPerBox), purchaseUnits(purchaseArea / coverage));
  }
  const adhesiveExact = input.adhesive ? purchaseArea / positive(input.adhesive.areaPerBag, "Adhesive coverage per bag") : undefined;
  const adhesiveBags = adhesiveExact === undefined ? undefined : purchaseUnits(adhesiveExact);
  let groutKg: number | undefined;
  let groutBags: number | undefined;
  if (input.grout) {
    const grout = input.grout;
    const joint = positive(grout.width, "Grout joint width");
    if (joint >= Math.min(input.tileLength, input.tileWidth)) throw new Error("Grout joint width must be smaller than the tile.");
    groutKg = purchaseArea * joint * positive(grout.depth, "Grout joint depth") * (1 / input.tileLength + 1 / input.tileWidth) * positive(grout.density, "Grout density");
    groutBags = purchaseUnits(groutKg / positive(grout.packageKg, "Grout pack weight"));
  }
  return { requiredTiles, netTiles, boxes, tiles: boxes * tilesPerBox, adhesiveExact, adhesiveBags, groutKg, groutBags,
    cost: totalCost(costAt(boxes, input.boxRate), costAt(adhesiveBags ?? 0, input.adhesive?.rate), costAt(groutBags ?? 0, input.grout?.rate)) };
}

export function paintProducts(area: number, waste: number, products: { name: string; coats: number; coverage: number; packageSize: number; rate?: number }[]) {
  const factor = allowance(waste);
  return products.flatMap((product) => {
    const coats = whole(product.coats, `${product.name} coats`, 0);
    if (coats === 0) return [];
    const quantity = positive(area, "Painting area") * coats / positive(product.coverage, `${product.name} coverage`);
    const order = quantity * factor;
    const packs = purchaseUnits(order / positive(product.packageSize, `${product.name} package size`));
    return [{ ...product, quantity, order, packs, purchase: packs * product.packageSize, cost: costAt(packs, product.rate) }];
  });
}

export function earthwork(input: { shape: Volume; count: number; structurePerPit: number; bulking: number; loosePerCompacted: number; waste: number; vehicleCapacity?: number; rate?: number; haul: "excavation" | "backfill" }) {
  const excavation = solidVolume(input.shape, input.count);
  const occupied = nonNegative(input.structurePerPit, "Permanent structure volume per pit") * input.count;
  if (occupied > excavation + tolerance(excavation)) throw new Error("Permanent structures cannot exceed excavated volume.");
  const backfill = Math.max(0, excavation - occupied);
  const looseExcavation = excavation * positive(input.bulking, "Loose / in-situ factor");
  const looseBackfill = backfill * positive(input.loosePerCompacted, "Loose / compacted factor") * allowance(input.waste);
  const vehicleVolume = input.haul === "excavation" ? looseExcavation : looseBackfill;
  const loads = input.vehicleCapacity === undefined ? undefined : purchaseUnits(vehicleVolume / positive(input.vehicleCapacity, "Vehicle capacity"));
  return { excavation, looseExcavation, backfill, looseBackfill, loads, cost: loads === undefined ? undefined : costAt(loads, input.rate) };
}

export function stairs(input: { layout: "straight" | "l" | "dogleg"; rise: number; preferredRiser: number; run: number; otherRun?: number;
  width: number; waist: number; landing?: { length: number; width: number; thickness: number }; waste: number; rate?: number }) {
  const count = purchaseUnits(positive(input.rise, "Floor-to-floor height") / positive(input.preferredRiser, "Preferred riser height"));
  const riser = input.rise / count;
  const riserCounts = input.layout === "straight" ? [count] : [Math.floor(count / 2), Math.ceil(count / 2)];
  if (riserCounts.some((risers) => risers < 2)) throw new Error("The layout needs at least two risers per flight.");
  const treadCounts = riserCounts.map((risers) => risers - 1);
  const tread = Math.min(...treadCounts.map((treads, index) => positive(index === 0 ? input.run : input.otherRun ?? input.run, "Available run") / treads));
  const slope = Math.atan(riser / tread) * 180 / Math.PI;
  const width = positive(input.width, "Staircase width");
  const waist = positive(input.waist, "Waist thickness");
  const flights = riserCounts.map((risers, index) => {
    const treads = treadCounts[index]!;
    const run = treads * tread;
    const length = Math.hypot(run, risers * riser);
    return { risers, treads, run, length, waist: length * width * waist, steps: treads * riser * tread * width / 2 };
  });
  if (input.layout !== "straight" && !input.landing) throw new Error("Enter dimensions for the intermediate landing.");
  const landing = input.landing ? positive(input.landing.length, "Landing length") * positive(input.landing.width, "Landing width") * positive(input.landing.thickness, "Landing thickness") : 0;
  const waistVolume = flights.reduce((sum, flight) => sum + flight.waist, 0);
  const stepsVolume = flights.reduce((sum, flight) => sum + flight.steps, 0);
  const volume = waistVolume + stepsVolume + landing;
  const order = volume * allowance(input.waste);
  return { count, treads: treadCounts.reduce((a, b) => a + b, 0), riser, tread, slope, flights, waistVolume, stepsVolume, landing, volume, order, cost: costAt(order, input.rate) };
}

export function formwork(input: { shape: "rectangular" | "circular"; length: number; width: number; depth: number; diameter: number; count: number;
  lengthFaces: number; widthFaces: number; horizontalFaces: number; curvedFraction: number; sheet?: { length: number; width: number; rate?: number }; waste: number }) {
  const faces = (value: number) => {
    if (whole(value, "Contact faces", 0) > 2) throw new Error("Each pair can have at most two contact faces.");
    return value;
  };
  let perMember: number;
  const horizontal = faces(input.horizontalFaces);
  if (input.shape === "circular") {
    const radius = positive(input.diameter, "Diameter") / 2;
    const fraction = nonNegative(input.curvedFraction, "Curved face coverage");
    if (fraction > 1) throw new Error("Curved face coverage cannot exceed 100%.");
    perMember = (fraction > 0 ? 2 * Math.PI * radius * positive(input.depth, "Height") * fraction : 0) + horizontal * Math.PI * radius ** 2;
  } else {
    const length = positive(input.length, "Length");
    const width = positive(input.width, "Width");
    const lengthFaces = faces(input.lengthFaces);
    const widthFaces = faces(input.widthFaces);
    const depth = lengthFaces || widthFaces ? positive(input.depth, "Height or depth") : 0;
    perMember = lengthFaces * length * depth + widthFaces * width * depth + horizontal * length * width;
  }
  const area = positive(perMember, "Contact area") * whole(input.count, "Number of members");
  const exactSheets = input.sheet ? area * allowance(input.waste) / (positive(input.sheet.length, "Sheet length") * positive(input.sheet.width, "Sheet width")) : undefined;
  const sheets = exactSheets === undefined ? undefined : purchaseUnits(exactSheets);
  return { area, exactSheets, sheets, cost: sheets === undefined ? undefined : costAt(sheets, input.sheet?.rate) };
}

export type LandShape = { kind: "square"; side: number } | { kind: "rectangle"; length: number; width: number }
  | { kind: "triangle"; sides: [number, number, number] } | { kind: "quad"; sides: [number, number, number, number]; diagonal: number }
  | { kind: "trapezoid"; a: number; b: number; height: number; legs?: [number, number] }
  | { kind: "circle"; radius: number } | { kind: "direct"; area: number };
export function landGeometry(shape: LandShape): { area: number; perimeter?: number } {
  switch (shape.kind) {
    case "square": return { area: positive(shape.side, "Side") ** 2, perimeter: 4 * shape.side };
    case "rectangle": return { area: positive(shape.length, "Length") * positive(shape.width, "Width"), perimeter: 2 * (shape.length + shape.width) };
    case "triangle": return { area: triangleArea(...shape.sides), perimeter: shape.sides.reduce((a, b) => a + b, 0) };
    case "quad": {
      const [a, b, c, d] = shape.sides;
      return { area: triangleArea(a, b, shape.diagonal) + triangleArea(c, d, shape.diagonal), perimeter: a + b + c + d };
    }
    case "trapezoid": {
      const delta = Math.abs(positive(shape.a, "First parallel side") - positive(shape.b, "Second parallel side"));
      const h = positive(shape.height, "Perpendicular height");
      const area = (shape.a + shape.b) * h / 2;
      if (!shape.legs) return { area };
      const [c, d] = shape.legs.map((leg) => positive(leg, "Non-parallel side")) as [number, number];
      // Compare the two supplied legs with the offsets of the parallel sides.
      const err = Math.max(c, d, h) * 1e-5;
      const x = delta === 0 ? 0 : (delta ** 2 + c ** 2 - d ** 2) / (2 * delta);
      const valid = delta === 0 ? Math.abs(c - d) <= err && c + err >= h
        : Math.abs(Math.hypot(x, h) - c) <= err && Math.abs(Math.hypot(delta - x, h) - d) <= err;
      if (!valid) throw new Error("Side lengths are inconsistent with the trapezoid bases and height.");
      return { area, perimeter: shape.a + shape.b + c + d };
    }
    case "circle": return { area: Math.PI * positive(shape.radius, "Radius") ** 2, perimeter: 2 * Math.PI * shape.radius };
    case "direct": return { area: positive(shape.area, "Area") };
  }
}
export const areaUnits = { "m²": 1, "ft²": FOOT ** 2, cent: 435.6 * FOOT ** 2, ground: 2400 * FOOT ** 2, acre: 43560 * FOOT ** 2, hectare: 10000 };
export type AreaUnit = keyof typeof areaUnits;

export function steelWeight(diameterMm: number, length: number, pieces: number) {
  const kgPerMetre = positive(diameterMm, "Bar diameter") ** 2 / 162;
  const totalLength = positive(length, "Cutting length") * whole(pieces, "Pieces");
  const weight = totalLength * kgPerMetre;
  return { kgPerMetre, perPiece: length * kgPerMetre, totalLength, weight, tonnes: weight / 1000 };
}
export function steelPurchase(diameterMm: number, cutLength: number, pieces: number, stock: number, waste = 0, rate?: number) {
  const required = steelWeight(diameterMm, cutLength, pieces);
  const stockLength = positive(stock, "Stock bar length");
  const piecesPerBar = Math.floor((stockLength + tolerance(stockLength)) / cutLength);
  if (!piecesPerBar) throw new Error("Cutting length exceeds the stock bar length.");
  const plannedPieces = purchaseUnits(pieces * allowance(waste));
  const bars = purchaseUnits(plannedPieces / piecesPerBar);
  const unused = Math.max(0, bars * stockLength - plannedPieces * cutLength);
  const purchaseWeight = bars * stockLength * required.kgPerMetre;
  return { ...required, plannedPieces, piecesPerBar, bars, unused, unusedWeight: unused * required.kgPerMetre, purchaseWeight, cost: costAt(purchaseWeight, rate) };
}

type RingShape = { kind: "rectangle" | "u"; width: number; depth: number }
  | { kind: "square"; side: number }
  | { kind: "circle"; diameter: number }
  | { kind: "triangle"; sides: [number, number, number] }
  | { kind: "diamond"; width: number; depth: number };
export function stirrups(input: { shape: RingShape; diameterMm: number; cover: number; placement: number; spacing?: number; zones?: { length: number; spacing: number }[];
  members: number; hookLength: number; bendAdjustment: number; stock: number; waste: number; rate?: number }) {
  const offset = nonNegative(input.cover, "Concrete cover") + positive(input.diameterMm, "Ring diameter") / 2000;
  const clear = (value: number, name: string) => positive(value - 2 * offset, `${name} after cover and bar diameter`);
  let loop: number;
  const shape = input.shape;
  switch (shape.kind) {
    case "rectangle": loop = 2 * (clear(shape.width, "Width") + clear(shape.depth, "Depth")); break;
    case "square": loop = 4 * clear(shape.side, "Side"); break;
    case "circle": loop = Math.PI * clear(shape.diameter, "Diameter"); break;
    case "u": loop = clear(shape.width, "Width") + 2 * clear(shape.depth, "Depth"); break;
    case "triangle": {
      const perimeter = shape.sides.reduce((a, b) => a + b, 0);
      const inradius = 2 * triangleArea(...shape.sides) / perimeter;
      loop = perimeter * positive(1 - offset / inradius, "Centreline scaling after cover");
      break;
    }
    case "diamond": {
      const w = positive(shape.width, "Diamond diagonal");
      const h = positive(shape.depth, "Diamond diagonal");
      const perimeter = 2 * Math.hypot(w, h);
      loop = perimeter * positive(1 - offset / (w * h / perimeter), "Centreline scaling after cover");
      break;
    }
  }
  const cuttingLength = positive(loop + nonNegative(input.hookLength, "Total hook extension") + input.bendAdjustment, "Ring cutting length");
  const placement = positive(input.placement, "Placement length");
  const zones = input.zones ?? [{ length: placement, spacing: input.spacing ?? 0 }];
  const sum = zones.reduce((value, zone) => value + positive(zone.length, "Zone length"), 0);
  if (Math.abs(sum - placement) > tolerance(placement) * 8) throw new Error("Zone lengths must add up to the placement length.");
  const perMember = 1 + zones.reduce((value, zone) => value + purchaseUnits(zone.length / positive(zone.spacing, "Ring spacing")), 0);
  const rings = perMember * whole(input.members, "Number of members");
  return { cuttingLength, perMember, rings, ...steelPurchase(input.diameterMm, cuttingLength, rings, input.stock, input.waste, input.rate) };
}

export function slabSteel(input: { length: number; width: number; cover: number; mainDiameter: number; otherDiameter: number; mainSpacing: number; otherSpacing: number;
  mainAllowance: number; otherAllowance: number; stock: number; waste: number; rate?: number }) {
  const cover = nonNegative(input.cover, "Concrete cover");
  const direction = (run: number, across: number, diameter: number, spacing: number, extra: number) => {
    const spread = positive(across - 2 * cover - positive(diameter, "Diameter") / 1000, "Bar centreline spread");
    const pieces = 1 + purchaseUnits(spread / positive(spacing, "Bar spacing"));
    const length = positive(run - 2 * cover, "Clear cut length") + nonNegative(extra, "Anchorage/lap allowance");
    return { pieces, length, ...steelPurchase(diameter, length, pieces, input.stock, input.waste, input.rate) };
  };
  const main = direction(input.length, input.width, input.mainDiameter, input.mainSpacing, input.mainAllowance);
  const distribution = direction(input.width, input.length, input.otherDiameter, input.otherSpacing, input.otherAllowance);
  return { main, distribution, weight: main.weight + distribution.weight, purchaseWeight: main.purchaseWeight + distribution.purchaseWeight,
    cost: totalCost(main.cost, distribution.cost) };
}

export function optimizeSteelCuts(cuts: { diameter: number; specification: string; length: number; quantity: number }[], stock: number, reusableMinimum: number, waste = 0, rate?: number) {
  const length = positive(stock, "Stock bar length");
  const threshold = nonNegative(reusableMinimum, "Reusable leftover threshold");
  if (!cuts.length) throw new Error("Add a cutting requirement first.");
  const groups = new Map<string, { diameter: number; specification: string; pieces: number[] }>();
  const factor = allowance(waste);
  let totalPieces = 0;
  for (const cut of cuts) {
    const diameter = positive(cut.diameter, "Diameter");
    const specification = cut.specification.trim();
    if (!specification) throw new Error("Enter a steel grade or specification for every cutting requirement.");
    const piece = positive(cut.length, "Cutting length");
    if (piece > length + tolerance(length)) throw new Error("A cutting length exceeds the stock bar length.");
    const count = purchaseUnits(whole(cut.quantity, "Cut quantity") * factor);
    totalPieces += count;
    if (totalPieces > 5000) throw new Error("Plan up to 5,000 cuts at a time. Divide larger orders into batches.");
    const key = JSON.stringify([diameter, specification.toLowerCase()]);
    const group = groups.get(key) ?? { diameter, specification, pieces: [] };
    group.pieces.push(...Array.from({ length: count }, () => piece));
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const bars: { cuts: number[]; remaining: number }[] = [];
    for (const piece of group.pieces.sort((a, b) => b - a)) {
      let bar = bars.find(({ remaining }) => remaining + tolerance(length) >= piece);
      if (!bar) { bar = { cuts: [], remaining: length }; bars.push(bar); }
      bar.cuts.push(piece);
      bar.remaining = Math.max(0, bar.remaining - piece);
    }
    const patterns = new Map<string, { cuts: number[]; remaining: number; count: number }>();
    for (const bar of bars) {
      const key = JSON.stringify(bar.cuts);
      const pattern = patterns.get(key) ?? { ...bar, count: 0 };
      pattern.count += 1;
      patterns.set(key, pattern);
    }
    const utilized = group.pieces.reduce((sum, piece) => sum + piece, 0);
    const reusable = bars.reduce((sum, bar) => sum + (bar.remaining >= threshold - tolerance(length) ? bar.remaining : 0), 0);
    const purchaseWeight = bars.length * length * group.diameter ** 2 / 162;
    return { diameter: group.diameter, specification: group.specification, bars: bars.length, utilized, reusable,
      scrap: Math.max(0, bars.length * length - utilized - reusable), purchaseWeight, cost: costAt(purchaseWeight, rate), patterns: [...patterns.values()] };
  });
}
