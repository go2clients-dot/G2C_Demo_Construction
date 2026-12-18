import { describe, expect, it } from "vitest";
import { FOOT, areaUnits, concreteMaterials, earthwork, flooring, formwork, landGeometry, masonry, netSurface, optimizeSteelCuts, paintProducts, plaster, slabSteel, solidVolume, stairs, steelPurchase, steelWeight, stirrups, type LandShape } from "./construction-calculators";
import { constructionCalculators, displayedMeasure, readForm, type Values } from "./construction-calculator-fields";

const rectangle = { kind: "rectangle", length: 2, width: 3, depth: 0.5 } as const;
const mortar = { mix: [1, 4] as [number, number], dryFactor: 1.33, cementDensity: 1440, bagWeight: 50, rates: {} };

it("converts feet and inches, keeps base values through a unit switch, and rejects invalid inputs", () => {
  const form = { fields: [{ key: "length", label: "Length", kind: "length" as const }] };
  const value = { value: "5", inches: "6", units: "imperial" as const };
  expect(readForm(form, { length: value }, {}).number("length")).toBeCloseTo(1.6764, 12);
  expect(displayedMeasure(form.fields[0]!, value, "metric").value).toBe("1.6764");
  expect(readForm(form, { length: { ...value, inches: "11.5" } }, {}).number("length")).toBeCloseTo(1.8161, 12);
  expect(() => readForm(form, { length: { ...value, inches: "12" } }, {}).number("length")).toThrow(/inches/);
  expect(() => readForm(form, { length: { ...value, value: "-5" } }, {}).number("length")).toThrow(/zero or greater/);
});

it("calculates rectangular, circular, tapered and direct concrete and all three mix modes", () => {
  const input = { shape: rectangle, count: 2, waste: 0, parts: [1, 2, 4] as [number, number, number], design: [350, 700, 1100] as [number, number, number], densities: [1440, 1600, 1500] as [number, number, number], bagWeight: 50, dryFactor: 1.54, waterCement: 0.5, rates: { cement: 400 } };
  const nominal = concreteMaterials({ ...input, mix: "nominal" });
  expect(nominal).toMatchObject({ volume: 6, cementBags: 39, cost: 15600 });
  expect(nominal.cementKg).toBeCloseTo(1900.8, 8);
  expect(nominal.water).toBeCloseTo(950.4, 8);
  expect(concreteMaterials({ ...input, mix: "design" })).toMatchObject({ cementKg: 2100, cementBags: 42, water: 1050 });
  const ready = concreteMaterials({ ...input, mix: "ready", waste: 5, readyRate: 1000 });
  expect(ready.orderVolume).toBeCloseTo(6.3);
  expect(ready.cost).toBeCloseTo(6300);
  expect(ready).not.toHaveProperty("cementBags");
  expect(solidVolume({ kind: "circle", diameter: 2, depth: 3 }, 1)).toBeCloseTo(3 * Math.PI);
  expect(solidVolume({ kind: "tapered", length: 6, width: 3, topLength: 2, topWidth: 3, depth: 1 }, 1)).toBe(12);
  expect(solidVolume({ kind: "tapered", length: 4, width: 3, topLength: 0, topWidth: 0, depth: 1.5 }, 1)).toBe(6);
  expect(solidVolume({ kind: "direct", volume: 4 }, 2)).toBe(8);
  expect(() => concreteMaterials({ ...input, mix: "nominal", bagWeight: 0 })).toThrow(/bag weight/);
});

describe("steel modes", () => {
  it("calculates weight and buys by pieces obtainable per bar", () => {
    expect(steelWeight(12, 6, 10).weight).toBeCloseTo(53.333333333);
    const q = steelPurchase(12, 7, 4, 12, 0, 60);
    expect(q).toMatchObject({ piecesPerBar: 1, bars: 4, unused: 20 });
    expect(q.purchaseWeight).toBeCloseTo(42.666666667);
    expect(() => steelPurchase(12, 13, 4, 12)).toThrow(/exceeds/);
  });
  it("counts spacing-zone boundaries once and supports all stirrup shapes", () => {
    const base = { diameterMm: 8, cover: 0.025, placement: 2, spacing: 0.25, members: 3, hookLength: 0, bendAdjustment: 0, stock: 12, waste: 0 };
    const q = stirrups({ ...base, shape: { kind: "rectangle", width: 0.4, depth: 0.6 }, hookLength: 0.16, bendAdjustment: -0.028, zones: [{ length: 1, spacing: 0.25 }, { length: 1, spacing: 0.25 }] });
    expect(q).toMatchObject({ perMember: 9, rings: 27, piecesPerBar: 6, bars: 5 });
    expect(q.cuttingLength).toBeCloseTo(1.9);
    expect(q.unused).toBeCloseTo(8.7);
    const shapes: [Parameters<typeof stirrups>[0]["shape"], number][] = [
      [{ kind: "square", side: 0.4 }, 1.368], [{ kind: "circle", diameter: 0.6 }, 0.542 * Math.PI],
      [{ kind: "triangle", sides: [3, 4, 5] }, 11.652], [{ kind: "diamond", width: 0.4, depth: 0.6 }, 2 * Math.hypot(0.4, 0.6) - 0.029 * (4 * (0.4 ** 2 + 0.6 ** 2) / (0.4 * 0.6))],
      [{ kind: "u", width: 0.4, depth: 0.6 }, 1.426],
    ];
    for (const [shape, length] of shapes) expect(stirrups({ ...base, shape }).cuttingLength).toBeCloseTo(length, 9);
    expect(() => stirrups({ ...base, shape: { kind: "square", side: 0.01 } })).toThrow(/cover/);
    expect(() => stirrups({ ...base, shape: { kind: "square", side: 0.4 }, zones: [{ length: 1, spacing: 0.25 }] })).toThrow(/add up/);
  });
  it("calculates slab cutting lengths, counts and stock separately for each direction", () => {
    const q = slabSteel({ length: 4, width: 3, cover: 0.025, mainDiameter: 12, otherDiameter: 10, mainSpacing: 0.15, otherSpacing: 0.2, mainAllowance: 0.4, otherAllowance: 0.3, stock: 12, waste: 0 });
    expect(q.main).toMatchObject({ pieces: 21, bars: 11 });
    expect(q.main.length).toBeCloseTo(4.35);
    expect(q.distribution).toMatchObject({ pieces: 21, bars: 7 });
    expect(q.distribution.length).toBeCloseTo(3.25);
  });
  it("creates feasible cutting patterns without mixing diameter or grade", () => {
    const q = optimizeSteelCuts([
      { diameter: 12, specification: "Fe500", length: 7, quantity: 2 }, { diameter: 12, specification: "Fe500", length: 5, quantity: 2 },
      { diameter: 12, specification: "Fe550", length: 3, quantity: 2 }, { diameter: 10, specification: "Fe500", length: 2, quantity: 1 },
    ], 12, 0.3);
    expect(q).toHaveLength(3);
    expect(q[0]).toMatchObject({ bars: 2, utilized: 24, reusable: 0, patterns: [{ cuts: [7, 5], remaining: 0, count: 2 }] });
    expect(q[1]).toMatchObject({ bars: 1, reusable: 6 });
    expect(q[2]).toMatchObject({ diameter: 10, reusable: 10 });
    expect(() => optimizeSteelCuts([{ diameter: 12, specification: "", length: 2, quantity: 1 }], 12, 0.3)).toThrow(/grade/);
  });
});

it("estimates masonry with openings, mortar and adhesive and plaster for identical faces", () => {
  const area = netSurface(12, 1, [{ width: 1, height: 2, count: 1 }]);
  expect(area).toBe(10);
  const base = { area, thickness: 0.1, unitLength: 0.19, unitHeight: 0.09, unitWidth: 0.1, joint: 0.01, waste: 5 };
  const blocks = masonry({ ...base, bedding: { kind: "mortar", mortar } });
  expect(blocks.exactUnits).toBeCloseTo(500);
  expect(blocks.units).toBe(525);
  expect(blocks.wetMortar).toBeCloseTo(0.15225);
  expect(masonry({ ...base, bedding: { kind: "adhesive", kgPerArea: 3, packageKg: 25 } })).toMatchObject({ adhesive: 31.5, packs: 2 });
  const q = plaster(netSurface(12, 2, [{ width: 1, height: 2, count: 1 }]), 0.015, 10, mortar);
  expect(q.wet).toBeCloseTo(0.3);
  expect(q.cementBags).toBe(3);
  expect(() => netSurface(2, 1, [{ width: 1, height: 2, count: 1 }])).toThrow(/smaller/);
});

it("rounds tile boxes, adhesive and grout purchases and supports label area packaging", () => {
  const base = { area: 10, tileLength: 0.5, tileWidth: 0.5, waste: 10 };
  expect(flooring({ ...base, box: { tiles: 6 }, adhesive: { areaPerBag: 5 }, grout: { width: 0.004, depth: 0.005, density: 1600, packageKg: 1 } })).toMatchObject({ requiredTiles: 40, netTiles: 44, tiles: 48, boxes: 8, adhesiveBags: 3, groutBags: 2 });
  expect(flooring({ ...base, box: { area: 1.5 } })).toMatchObject({ boxes: 8, tiles: 48 });
  expect(() => flooring({ ...base, box: { area: 0.1 } })).toThrow(/box coverage/i);
});

it("uses product-specific paint coverage, coats, package sizes and rates", () => {
  const products = paintProducts(24, 10, [{ name: "Putty", coats: 0, coverage: 0, packageSize: 0 }, { name: "Primer", coats: 1, coverage: 5, packageSize: 5 }, { name: "Paint", coats: 2, coverage: 10, packageSize: 4, rate: 500 }]);
  expect(products).toHaveLength(2);
  expect(products[1]).toMatchObject({ quantity: 4.8, packs: 2, purchase: 8, cost: 1000 });
  expect(() => paintProducts(24, 0, [{ name: "Paint", coats: 1, coverage: 0, packageSize: 4 }])).toThrow(/coverage/);
});

it("distinguishes in-situ, loose and compacted earthwork and rounds haulage", () => {
  const q = earthwork({ shape: { kind: "varying", length: 5, width: 4, depths: [0, 1, 2, 3] }, count: 2, structurePerPit: 5, bulking: 1.2, loosePerCompacted: 1.1, waste: 0, vehicleCapacity: 10, rate: 500, haul: "excavation" });
  expect(q).toMatchObject({ excavation: 60, looseExcavation: 72, backfill: 50, loads: 8, cost: 4000 });
  expect(q.looseBackfill).toBeCloseTo(55);
  expect(() => earthwork({ shape: rectangle, count: 2, structurePerPit: 4, bulking: 1, loosePerCompacted: 1, waste: 0, haul: "backfill" })).toThrow(/structures/);
});

it("calculates straight, L-shaped and dog-legged staircase flights and concrete", () => {
  const input = { rise: 3, preferredRiser: 0.18, run: 2.8, otherRun: 2.8, width: 1.2, waist: 0.15, waste: 0 };
  const straight = stairs({ ...input, run: 4.8, layout: "straight" });
  expect(straight).toMatchObject({ count: 17, treads: 16, tread: 0.3, landing: 0 });
  expect(straight.waistVolume).toBeCloseTo(Math.hypot(4.8, 3) * 1.2 * 0.15);
  for (const layout of ["l", "dogleg"] as const) {
    const q = stairs({ ...input, layout, landing: { length: 1.2, width: 1.2, thickness: 0.15 } });
    expect(q).toMatchObject({ count: 17, treads: 15, flights: [{ risers: 8 }, { risers: 9 }] });
    expect(q.landing).toBeCloseTo(0.216);
  }
});

it("calculates only selected formwork surfaces and estimates full sheets", () => {
  const input = { shape: "rectangular" as const, length: 6, width: 0.3, depth: 0.5, diameter: 0, count: 1, lengthFaces: 2, widthFaces: 0, horizontalFaces: 1, curvedFraction: 0, waste: 0 };
  const beam = formwork({ ...input, sheet: { length: 2.44, width: 1.22 } });
  expect(beam.area).toBeCloseTo(7.8);
  expect(beam.sheets).toBe(3);
  expect(formwork({ ...input, shape: "circular", diameter: 2, depth: 3, horizontalFaces: 0, curvedFraction: 1 }).area).toBeCloseTo(6 * Math.PI);
  expect(() => formwork({ ...input, lengthFaces: 0, horizontalFaces: 0 })).toThrow(/contact area/i);
});

it("covers all land geometries without assuming that four sides determine area", () => {
  const shapes: [LandShape, number, number | undefined][] = [
    [{ kind: "square", side: 4 }, 16, 16], [{ kind: "rectangle", length: 3, width: 4 }, 12, 14],
    [{ kind: "triangle", sides: [3, 4, 5] }, 6, 12], [{ kind: "trapezoid", a: 6, b: 4, height: 2, legs: [Math.sqrt(5),Math.sqrt(5)] }, 10, 10 + 2 * Math.sqrt(5)],
    [{ kind: "quad", sides: [4, 5, 6, 7], diagonal: 6 }, 26.97845752, 22], [{ kind: "circle", radius: 2 }, 4 * Math.PI, 4 * Math.PI],
    [{ kind: "direct", area: 2400 * FOOT ** 2 }, areaUnits.ground, undefined],
  ];
  for (const [shape, expected, perimeter] of shapes) {
    const q = landGeometry(shape);
    expect(q.area).toBeCloseTo(expected, 7);
    if (perimeter === undefined) expect(q.perimeter).toBeUndefined(); else expect(q.perimeter).toBeCloseTo(perimeter);
  }
  expect(landGeometry({ kind: "quad", sides: [4, 5, 6, 7], diagonal: 8 }).area).toBeCloseTo(28.51469665, 7);
  expect(() => landGeometry({ kind: "quad", sides: [4, 5, 6, 7], diagonal: 10 })).toThrow(/triangle/);
  expect(() => landGeometry({ kind: "trapezoid", a: 6, b: 4, height: 2, legs: [1, 1] })).toThrow(/inconsistent/);
});

it("wires all ten configured calculators to live results with the displayed defaults", () => {
  const m = (value: string) => ({ value, units: "metric" as const });
  const fixtures: Record<string, Values> = {
    concrete: { length: m("2"), width: m("3"), depth: m("0.5") }, steel: { diameter: m("12"), cut: m("6") },
    brick: { length: m("2"), height: m("2.5"), thickness: m("90") }, plaster: { length: m("2"), width: m("3") },
    tile: { length: m("2"), width: m("3") }, paint: { length: m("2"), width: m("3") }, earthwork: { length: m("2"), width: m("3"), depth: m("0.5") },
    staircase: { rise: m("3"), run: m("4.8"), width: m("1.2"), waist: m("150") }, formwork: { length: m("6"), width: m("0.3"), depth: m("0.5") }, land: { side: m("10") },
  };
  expect(constructionCalculators).toHaveLength(10);
  for (const calculator of constructionCalculators) {
    const values = fixtures[calculator.id]!;
    const result = calculator.calculate(readForm(calculator.form(values), values, {}));
    expect(result.formula, calculator.title).toBeTruthy();
    expect(result.groups[0]?.rows.some(({ value }) => typeof value === "number" && value > 0), calculator.title).toBe(true);
  }
});
