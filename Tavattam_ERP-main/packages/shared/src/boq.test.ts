import { describe, expect, it } from "vitest";
import { BOQ_FORMULA_LIBRARY, calculateBoqAlternativeQuantity, calculateBoqEstimateAdjustments, calculateBoqMeasurement, calculateBoqQuantityInBillingUnit, compatibleBoqBillingUnits, convertBoqBaseQuantity, convertLengthToMetres, evaluateSafeArithmetic, extractBoqFormulaVariables, getBoqMeasurementMethods, validateBoqCustomFormula, type BoqFormulaType } from "./boq";

describe("BOQ calculations", () => {
  it("converts supported length units accurately", () => {
    expect(convertLengthToMetres(10, "ft")).toBeCloseTo(3.048);
    expect(convertLengthToMetres(12, "in")).toBeCloseTo(0.3048);
    expect(convertLengthToMetres(1000, "mm")).toBe(1);
    expect(convertLengthToMetres(100, "cm")).toBe(1);
  });

  it("uses item-specific dimensional formulas", () => {
    expect(calculateBoqMeasurement("COUNT_LWH", { number: 2, length: 4, width: 3, height: 0.2 }, "m")).toBe(4.8);
    expect(calculateBoqMeasurement("COUNT_LH", { number: 2, length: 10, height: 8 }, "ft")).toBeCloseTo(14.8645, 4);
  });

  it("calculates reinforcement from actual diameter, count and cutting length", () => {
    expect(calculateBoqMeasurement("REINFORCEMENT", { diameter: 12, quantity: 10, cuttingLength: 6 }, "m")).toBeCloseTo(53.3333, 4);
  });

  it("supports wall, circular, combined feet-and-inches and billing-unit conversions", () => {
    expect(calculateBoqMeasurement("WALL_VOLUME", { number: 1, length: 4, height: 3, thickness: 0.2 }, "m")).toBe(2.4);
    expect(calculateBoqMeasurement("WALL_AREA", { number: 1, length: 4, height: 3, faces: 2 }, "m")).toBe(24);
    expect(calculateBoqMeasurement("CIRCULAR_VOLUME", { number: 1, radius: 0.5, height: 2 }, "m")).toBeCloseTo(Math.PI * 0.5, 4);
    expect(calculateBoqMeasurement("COUNT_L", { number: 1, length: 5, lengthInches: 6 }, "ft")).toBeCloseTo(1.6764, 4);
    expect(convertBoqBaseQuantity(1, "ft³")).toBeCloseTo(35.3147, 4);
    expect(convertBoqBaseQuantity(1000, "t")).toBe(1);
    expect(compatibleBoqBillingUnits("WALL_AREA")).toEqual(["m²", "ft²"]);
    expect(calculateBoqQuantityInBillingUnit("MANUAL", { quantity: 25 }, "m", "ft²")).toBe(25);
  });

  it("evaluates safe custom arithmetic and rejects executable syntax", () => {
    expect(evaluateSafeArithmetic("length * width + waste", { length: 4, width: 3, waste: 1.5 })).toBe(13.5);
    expect(evaluateSafeArithmetic("sqrt(length^2 + height^2)", { length: 3, height: 4 })).toBe(5);
    expect(evaluateSafeArithmetic("2 * pi * radius", { radius: 2 })).toBeCloseTo(4 * Math.PI);
    expect(evaluateSafeArithmetic("100 + 10%", {})).toBe(100.1);
    expect(() => evaluateSafeArithmetic("globalThis.alert(1)", {})).toThrow();
  });

  it("validates custom formula dimensions and extracts generated inputs", () => {
    expect(extractBoqFormulaVariables("number * pi * (outerRadius^2 - innerRadius^2)")).toEqual(["number", "outerRadius", "innerRadius"]);
    expect(validateBoqCustomFormula("number * length * width", { number: "No.", length: "m", width: "m" }, "m²")).toBe(8);
    expect(() => validateBoqCustomFormula("length + area", { length: "m", area: "m²" }, "m²")).toThrow(/matching measurement dimensions/);
    expect(() => validateBoqCustomFormula("length * width", { length: "m", width: "m" }, "m³")).toThrow(/billing unit/);
  });

  it("provides every grouped construction formula method", () => {
    expect(new Set(BOQ_FORMULA_LIBRARY.map((entry) => entry.group))).toEqual(new Set(["Length & Perimeter", "Area & Surface Area", "Volume", "Weight", "Other"]));
    expect(BOQ_FORMULA_LIBRARY).toHaveLength(23);
    for (const entry of BOQ_FORMULA_LIBRARY.filter((item) => item.formulaType === "CUSTOM")) expect(() => validateBoqCustomFormula(entry.expression!, entry.variableUnits, entry.units[0]!)).not.toThrow();
  });

  it("sequences estimate adjustments before discount and GST", () => {
    expect(calculateBoqEstimateAdjustments(100_000, { overheadPercent: 10, contractorProfitPercent: 5, contingencyPercent: 2, discountPercent: 10, gstPercent: 18 })).toEqual({
      subtotalPaise: 100_000, overheadPaise: 10_000, contractorProfitPaise: 5_000, contingencyPaise: 2_000, beforeDiscountPaise: 117_000,
      discountPaise: 11_700, taxablePaise: 105_300, gstPaise: 18_954, grandTotalPaise: 124_254,
    });
  });
});

describe("BOQ alternative measurement methods", () => {
  const floor = { name: "Floor Tiling", formulaType: "COUNT_LW", unit: "m²" } as const;
  const footing = { name: "RCC Footing", formulaType: "COUNT_LWH", unit: "m³" } as const;

  it("offers only applicable methods and retains existing defaults", () => {
    expect(getBoqMeasurementMethods(floor)?.defaultLabel).toBe("Rectangular");
    expect(getBoqMeasurementMethods(floor)?.alternatives.map(({ id }) => id)).toEqual(["quadrilateral", "triangle", "trapezoid", "direct_area"]);
    expect(getBoqMeasurementMethods(footing)?.alternatives.map(({ id }) => id)).toEqual(["stepped", "tapered"]);
    expect(getBoqMeasurementMethods({ ...floor, isCustom: true })).toBeUndefined();
    expect(getBoqMeasurementMethods({ name: "Doors", formulaType: "MANUAL" })).toBeUndefined();
  });

  it("computes four-sided areas from both triangles and rejects invalid diagonals", () => {
    const sides = { sideAB: 4, sideBC: 5, sideCD: 6, sideDA: 7 };
    expect(calculateBoqAlternativeQuantity(floor, "quadrilateral", { ...sides, diagonalAC: 6 }, "m")).toBe(26.9785);
    expect(calculateBoqAlternativeQuantity(floor, "quadrilateral", { ...sides, diagonalAC: 8 }, "m")).toBe(28.5147);
    expect(() => calculateBoqAlternativeQuantity(floor, "quadrilateral", { ...sides, diagonalAC: 10 }, "m")).toThrow(/valid triangle/);
  });

  it("calculates triangular, trapezoidal and direct areas in the billing unit", () => {
    expect(calculateBoqAlternativeQuantity({ ...floor, unit: "ft²" }, "triangle", { number: 2, width: 3, height: 4 }, "m")).toBe(129.1669);
    expect(calculateBoqAlternativeQuantity(floor, "trapezoid", { length: 3, width: 5, height: 2 }, "m")).toBe(8);
    expect(calculateBoqAlternativeQuantity(floor, "direct_area", { area: 100 }, "ft")).toBe(9.2903);
    const slab = { name: "Roof Slabs", formulaType: "COUNT_LWH", unit: "m³" } as const;
    expect(calculateBoqAlternativeQuantity(slab, "direct_area", { area: 10, thickness: 0.2 }, "m")).toBe(2);
    expect(() => calculateBoqAlternativeQuantity(slab, "direct_area", { area: 10 }, "m")).toThrow(/thickness/);
  });

  it("handles corner depths, two footing tiers, and non-proportional tapers", () => {
    const excavation = { name: "Earthwork Excavation", formulaType: "COUNT_LWH", unit: "m³" } as const;
    expect(calculateBoqAlternativeQuantity(excavation, "varying_depth", { length: 5, width: 4, depth1: 0, depth2: 1, depth3: 2, depth4: 3 }, "m")).toBe(30);
    expect(calculateBoqAlternativeQuantity(footing, "stepped", { length: 4, width: 3, depth: 0.5, topLength: 2, topWidth: 2, height: 0.5 }, "m")).toBe(8);
    expect(calculateBoqAlternativeQuantity(footing, "tapered", { length: 6, width: 3, topLength: 2, topWidth: 3, depth: 1 }, "m")).toBe(12);
    expect(calculateBoqAlternativeQuantity(footing, "tapered", { length: 4, width: 3, topLength: 2, topWidth: 2, depth: 1 }, "m")).toBe(7.6667);
  });

  it("handles varying wall heights and circular formwork without counting end faces", () => {
    const wall = (name: string, formulaType: BoqFormulaType, unit: string) => ({ name, formulaType, unit });
    const wallDimensions = { length: 5, startHeight: 1, endHeight: 3 };
    expect(calculateBoqAlternativeQuantity(wall("Internal Wall Plaster", "WALL_AREA", "m²"), "varying_height", { ...wallDimensions, faces: 2 }, "m")).toBe(20);
    expect(calculateBoqAlternativeQuantity(wall("External Wall Masonry", "WALL_VOLUME", "m³"), "varying_height", { ...wallDimensions, thickness: 0.2 }, "m")).toBe(2);
    expect(calculateBoqAlternativeQuantity(wall("Foundation Formwork", "COUNT_LH", "ft²"), "circular", { radius: 1, radiusInches: 6, height: 3 }, "ft")).toBe(28.2743);
    expect(() => calculateBoqAlternativeQuantity(floor, "stepped", {}, "m")).toThrow(/not available/);
  });
});
