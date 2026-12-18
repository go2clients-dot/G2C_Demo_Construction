import { describe, expect, it } from "vitest";
import {
  calculateDateRange,
  calculateEmployeeSalary,
  DEFAULT_PAYROLL_SETTINGS,
  DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES,
  payrollOvertimePaymentRulesSchema,
  type EmployeePayrollConfigData,
  type PayrollAttendanceData,
  type PayrollOvertimePaymentRules,
  employeeStatusSchema,
  expenseCreateSchema,
  expenseTypeCreateSchema,
  expenseTypeStatusSchema,
  expenseTypeUpdateSchema,
  formatInr,
  mapEmployeeRoleToAssignmentRole,
  employeeLatePolicySchema,
  matchEmployeeLateCondition,
  passwordChangeSchema,
  projectAssignmentRoles,
  projectCreateSchema,
  projectTypeCreateSchema,
  projectTypeStatusSchema,
  projectUpdateSchema,
  rupeesToPaise,
  stageReorderSchema,
  stageTemplateStatusSchema,
  subStageTemplateInputSchema,
  subStageTemplateStatusSchema,
} from "./index";

describe("money conversion", () => {
  it("converts rupees to integer paise without floating-point arithmetic", () => {
    expect(rupeesToPaise("1234.05")).toBe(123405);
    expect(rupeesToPaise("0.9")).toBe(90);
    expect(formatInr(123405)).toContain("1,234.05");
  });

  it("rejects more than two fractional digits", () => {
    expect(() => rupeesToPaise("10.999")).toThrow("valid INR amount");
  });
});

describe("project creation validation", () => {
  const valid = {
    name: "Residence",
    description: "",
    projectType: "Residential",
    projectTypeId: "pt-residential-01",
    address: "Kochi, Kerala",
    siteLatitude: 9.9312,
    siteLongitude: 76.2673,
    siteInformation: "",
    clientRequirements: "",
    clientBudgetPaise: null,
    estimatedCostPaise: null,
    agreedValuePaise: 100_000,
    expectedStartDate: "2026-11-01",
    expectedCompletionDate: "2027-11-01",
    client: { fullName: "A Client", email: "client@example.com", contactNumber: "9999999999", temporaryPassword: "temporary-secret" },
    stageTemplateIds: ["11111111-1111-4111-8111-111111111111"],
    assignments: [{ employeeId: "22222222-2222-4222-8222-222222222222", role: "CIVIL_ENGINEER" as const }],
  };

  it("prevents duplicated stage snapshots and assignments", () => {
    expect(projectCreateSchema.safeParse({ ...valid, stageTemplateIds: [valid.stageTemplateIds[0], valid.stageTemplateIds[0]] }).success).toBe(false);
    expect(projectCreateSchema.safeParse({ ...valid, assignments: [valid.assignments[0], valid.assignments[0]] }).success).toBe(false);
  });

  it("accepts all valid employee assignment roles including EMPLOYEE and ACCOUNTS", () => {
    for (const role of projectAssignmentRoles) {
      const res = projectCreateSchema.safeParse({
        ...valid,
        assignments: [{ employeeId: "22222222-2222-4222-8222-222222222222", role }],
      });
      expect(res.success).toBe(true);
    }
  });

  it("maps employee roles correctly to assignment roles", () => {
    expect(mapEmployeeRoleToAssignmentRole("PROJECT_MANAGER")).toBe("PROJECT_MANAGER");
    expect(mapEmployeeRoleToAssignmentRole("SITE_ENGINEER")).toBe("SITE_ENGINEER");
    expect(mapEmployeeRoleToAssignmentRole("CIVIL_ENGINEER")).toBe("CIVIL_ENGINEER");
    expect(mapEmployeeRoleToAssignmentRole("SITE_SUPERVISOR")).toBe("SITE_SUPERVISOR");
    expect(mapEmployeeRoleToAssignmentRole("EMPLOYEE")).toBe("EMPLOYEE");
    expect(mapEmployeeRoleToAssignmentRole("ACCOUNTS")).toBe("ACCOUNTS");
    expect(mapEmployeeRoleToAssignmentRole("UNKNOWN_ROLE")).toBe("EMPLOYEE");
    expect(mapEmployeeRoleToAssignmentRole(null)).toBe("EMPLOYEE");
  });
});

describe("project update validation", () => {
  it("rejects empty update payloads", () => {
    expect(projectUpdateSchema.safeParse({}).success).toBe(false);
  });

  it("accepts valid partial updates", () => {
    const res = projectUpdateSchema.safeParse({
      name: "Updated Residence Name",
      agreedValuePaise: 250_000,
      status: "ACTIVE",
    });
    expect(res.success).toBe(true);
  });

  it("handles empty date strings by converting to null", () => {
    const res = projectUpdateSchema.safeParse({
      name: "Updated Name",
      expectedStartDate: "",
      expectedCompletionDate: "2026-12-31",
    });
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.expectedStartDate).toBeNull();
      expect(res.data.expectedCompletionDate).toBe("2026-12-31");
    }
  });

  it("validates client contact information if provided", () => {
    const resValid = projectUpdateSchema.safeParse({
      client: {
        fullName: "Updated Client",
        contactNumber: "9876543210",
      },
    });
    expect(resValid.success).toBe(true);

    const resInvalid = projectUpdateSchema.safeParse({
      client: {
        fullName: "A", // too short, min 2
      },
    });
    expect(resInvalid.success).toBe(false);
  });
});

describe("master record status validation", () => {
  it("accepts only supported employee lifecycle states", () => {
    expect(employeeStatusSchema.safeParse({ employmentStatus: "INACTIVE" }).success).toBe(true);
    expect(employeeStatusSchema.safeParse({ employmentStatus: "DELETED" }).success).toBe(false);
  });

  it("requires a boolean stage status", () => {
    expect(stageTemplateStatusSchema.safeParse({ isActive: false }).success).toBe(true);
    expect(stageTemplateStatusSchema.safeParse({ isActive: "false" }).success).toBe(false);
  });

  it("validates sub-stage template input and status", () => {
    expect(subStageTemplateInputSchema.safeParse({
      name: "Excavation",
      defaultOrder: 1,
    }).success).toBe(true);
    expect(subStageTemplateInputSchema.safeParse({
      name: "",
      defaultOrder: 1,
    }).success).toBe(false);
    expect(subStageTemplateStatusSchema.safeParse({ isActive: true }).success).toBe(true);
  });

  it("validates project type create schema and code constraints", () => {
    // Allows valid code
    expect(projectTypeCreateSchema.safeParse({
      name: "Residential Villa",
      code: "RES_VILLA",
      description: "Custom villas",
      stageTemplateIds: [],
    }).success).toBe(true);
    // Allows omitted/undefined code
    expect(projectTypeCreateSchema.safeParse({
      name: "Residential Villa",
      description: "Custom villas",
      stageTemplateIds: [],
    }).success).toBe(true);
    // Allows empty string code
    expect(projectTypeCreateSchema.safeParse({
      name: "Residential Villa",
      code: "",
    }).success).toBe(true);
    // Rejects too-short code
    expect(projectTypeCreateSchema.safeParse({
      name: "Invalid Code",
      code: "R",
    }).success).toBe(false);
    // Rejects invalid characters in code
    expect(projectTypeCreateSchema.safeParse({
      name: "Invalid Code",
      code: "RES VILLA!",
    }).success).toBe(false);
    expect(projectTypeStatusSchema.safeParse({ isActive: true }).success).toBe(true);
  });

  it("validates stage reorder schema", () => {
    const validUuid = "123e4567-e89b-12d3-a456-426614174000";
    expect(stageReorderSchema.safeParse({
      items: [{ id: validUuid, defaultOrder: 2 }],
    }).success).toBe(true);
    expect(stageReorderSchema.safeParse({
      items: [],
    }).success).toBe(false);
  });

  it("validates expense type create, update, and status schemas", () => {
    // Valid create
    expect(expenseTypeCreateSchema.safeParse({
      name: "Plumbing Supplies",
      code: "PLUMBING_SUPPLIES",
      description: "Pipes, fittings, valves",
      departmentIds: ["123e4567-e89b-12d3-a456-426614174000"],
    }).success).toBe(true);

    // Invalid code with spaces/symbols
    expect(expenseTypeCreateSchema.safeParse({
      name: "Plumbing",
      code: "PLUMBING & PIPES!",
      departmentIds: [],
    }).success).toBe(false);

    // Update requires at least one field
    expect(expenseTypeUpdateSchema.safeParse({}).success).toBe(false);
    expect(expenseTypeUpdateSchema.safeParse({ name: "Updated Name" }).success).toBe(true);

    // Status requires boolean
    expect(expenseTypeStatusSchema.safeParse({ isActive: false }).success).toBe(true);
    expect(expenseTypeStatusSchema.safeParse({ isActive: "true" }).success).toBe(false);
  });

  it("validates backward compatibility of expenseCreateSchema with both category and expenseTypeId", () => {
    const base = {
      projectStageId: null,
      description: "Site expense",
      amountPaise: 500000,
      paymentStatus: "UNPAID" as const,
      expenseDate: "2026-10-26",
      payeeName: "Vendor",
      reference: "REF-1",
      idempotencyKey: "123e4567-e89b-12d3-a456-426614174000",
    };

    // Works with category only (backward compatibility)
    expect(expenseCreateSchema.safeParse({ ...base, category: "MATERIAL" }).success).toBe(true);

    // Works with expenseTypeId only
    expect(expenseCreateSchema.safeParse({ ...base, expenseTypeId: "123e4567-e89b-12d3-a456-426614174000" }).success).toBe(true);

    // Works with both
    expect(expenseCreateSchema.safeParse({
      ...base,
      expenseTypeId: "123e4567-e89b-12d3-a456-426614174000",
      category: "MATERIAL",
    }).success).toBe(true);

    // Fails if neither is provided
    expect(expenseCreateSchema.safeParse(base).success).toBe(false);
  });
});

describe("passwordChangeSchema validation", () => {
  it("validates simplified password rules (minimum 8 characters, no mandatory complexity)", () => {
    // 1. Eight-letter password is accepted
    const resLetters = passwordChangeSchema.safeParse({
      currentPassword: "CurrentPassword123!",
      newPassword: "abcdefgh",
    });
    expect(resLetters.success).toBe(true);

    // 2. Eight-digit password is accepted
    const resDigits = passwordChangeSchema.safeParse({
      currentPassword: "CurrentPassword123!",
      newPassword: "12345678",
    });
    expect(resDigits.success).toBe(true);

    // 3. Only symbols password (8 chars) is accepted
    const resSymbols = passwordChangeSchema.safeParse({
      currentPassword: "CurrentPassword123!",
      newPassword: "!@#$%^&*",
    });
    expect(resSymbols.success).toBe(true);

    // 4. Mixed-character password is accepted
    const resMixed = passwordChangeSchema.safeParse({
      currentPassword: "CurrentPassword123!",
      newPassword: "NewValidPass2026!",
    });
    expect(resMixed.success).toBe(true);

    // 5. Password shorter than 8 characters is rejected
    const resShort = passwordChangeSchema.safeParse({
      currentPassword: "CurrentPassword123!",
      newPassword: "short7!",
    });
    expect(resShort.success).toBe(false);
    if (!resShort.success) {
      expect(resShort.error.issues[0]?.message).toBe("Password must contain at least 8 characters");
    }

    // 6. Current password shorter than 8 characters is rejected
    const resShortCurrent = passwordChangeSchema.safeParse({
      currentPassword: "short",
      newPassword: "ValidNewPass1",
    });
    expect(resShortCurrent.success).toBe(false);

    // 7. Identical password is rejected
    const resIdentical = passwordChangeSchema.safeParse({
      currentPassword: "CurrentPassword123!",
      newPassword: "CurrentPassword123!",
    });
    expect(resIdentical.success).toBe(false);
    if (!resIdentical.success) {
      expect(resIdentical.error.issues[0]?.message).toBe("New password must be different");
    }
  });
});

describe("calculateDateRange presets", () => {
  const fixedDate = new Date("2026-10-15T10:00:00Z");

  it("calculates THIS_MONTH accurately", () => {
    const range = calculateDateRange("THIS_MONTH", null, null, fixedDate);
    expect(range.startDate).toBe("2026-10-01");
    expect(range.endDate).toBe("2026-10-31");
  });

  it("calculates LAST_MONTH accurately", () => {
    const range = calculateDateRange("LAST_MONTH", null, null, fixedDate);
    expect(range.startDate).toBe("2026-09-01");
    expect(range.endDate).toBe("2026-09-30");
  });

  it("calculates THIS_YEAR accurately", () => {
    const range = calculateDateRange("THIS_YEAR", null, null, fixedDate);
    expect(range.startDate).toBe("2026-01-01");
    expect(range.endDate).toBe("2026-12-31");
  });

  it("calculates ALL_TIME accurately", () => {
    const range = calculateDateRange("ALL_TIME", null, null, fixedDate);
    expect(range.startDate).toBe("1970-01-01");
    expect(range.endDate).toBe("2099-12-31");
  });

  it("handles CUSTOM range and validates order", () => {
    const range = calculateDateRange("CUSTOM", "2026-05-01", "2026-06-15", fixedDate);
    expect(range.startDate).toBe("2026-05-01");
    expect(range.endDate).toBe("2026-06-15");
  });
});

describe("Automated overtime payroll wages", () => {
  const config: EmployeePayrollConfigData = {
    employeeId: "employee", monthlyGrossPaise: 2000000, basicSalaryPaise: 600000, daPaise: 100000,
    hraPaise: 600000, otherAllowancesPaise: 700000, effectiveDate: "2026-11-01",
    payrollStatus: "ACTIVE", pfMode: "STATUTORY", fixedPfPaise: 0, esiMode: "STATUTORY",
    ptApplicable: false, otherDeductionsPaise: 0, salaryAdvanceRecoveryPaise: 0,
  };
  const attendance: PayrollAttendanceData = {
    employeeId: config.employeeId, year: 2026, month: 11, totalMonthDays: 30, presentDays: 26,
    paidLeaveDays: 0, unpaidLeaveDays: 0, halfDays: 0, holidayDays: 0, weeklyOffDays: 4,
    otherPaidDays: 0, payableDays: 30, overtimeDays: 0.5,
    breakdown: { mode: "AUTOMATED", unpaidLeaveDays: 0, absentDays: 0, insufficientHoursDays: 0,
      unresolvedDays: 0, unpaidHalfDayUnits: 0,
      overtime: { approvedMinutes: { WORKDAY: 60, WEEKLY_OFF: 0, HOLIDAY: 0 }, pendingCount: 1, overlappingLegacyDays: 0.5 },
    },
  };

  it("uses the payroll divisor and preserves contribution modes with an incremental wage add-back", () => {
    const rules: PayrollOvertimePaymentRules = {
      ...DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES,
      enabled: true,
      statutoryOrdinaryHourlyPaise: 9000,
      rates: { ...DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES.rates, WORKDAY: { method: "FIXED_HOURLY", hourlyPaise: 90000 } },
    };
    const settings = { ...DEFAULT_PAYROLL_SETTINGS, payrollDivisorMode: "FIXED_26" as const };
    const base = calculateEmployeeSalary(config, attendance, settings, 2026, 11);
    expect(base).toMatchObject({ overtimeDays: 0.5, overtimeAmountPaise: 38462, pfWagePaise: 700000, employeeEsiPaise: 15000 });
    const result = calculateEmployeeSalary(config, attendance, { ...settings, overtimePaymentRules: rules }, 2026, 11);
    expect(result).toMatchObject({
      overtimeAmountPaise: 90000, legacyOvertimeAmountPaise: 0, pfWagePaise: 745000,
      employeePfPaise: 89400, employeeEsiPaise: 15338,
      automatedOvertime: { workingMinutes: 12480, statutoryWageAddbackPaise: 45000, pendingCount: 1, minimumHourlyRatePaise: 18000 },
    });
    const fixed = calculateEmployeeSalary({ ...config, pfMode: "FIXED", fixedPfPaise: 73000,
      esiMode: "FIXED", fixedEsiPaise: 7000 }, attendance, { ...settings, overtimePaymentRules: rules }, 2026, 11);
    expect(fixed).toMatchObject({ employeePfPaise: 73000, employeeEsiPaise: 7000, overtimeAmountPaise: 90000 });
    const manual = calculateEmployeeSalary(config, { ...attendance,
      presentDays: 30, weeklyOffDays: 0, breakdown: { ...attendance.breakdown!, mode: "MANUAL" },
    }, { ...settings, overtimePaymentRules: rules }, 2026, 11);
    expect(manual).toMatchObject({ overtimeAmountPaise: 38462, pfWagePaise: 700000, employeeEsiPaise: 15000 });
    expect(manual.automatedOvertime).toBeUndefined();
  });

  it("rejects invalid hour bases, rates, duplicate components and duplicate employee overrides", () => {
    const valid = { ...DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES, enabled: true, statutoryOrdinaryHourlyPaise: 10000 };
    expect(payrollOvertimePaymentRulesSchema.safeParse(valid).success).toBe(true);
    for (const invalid of [
      { workingTime: { basis: "PAYROLL_DIVISOR", minutes: 0 } },
      { salaryComponents: ["BASIC", "BASIC"] },
      { rates: { ...valid.rates, WORKDAY: { method: "FIXED_HOURLY", hourlyPaise: -1 } } },
      { rates: { ...valid.rates, HOLIDAY: { method: "SALARY_MULTIPLIER", multiplier: 0 } } },
      { employeeOverrides: [{ employeeId: "employee", rates: {} }, { employeeId: "employee", rates: {} }] },
    ]) {
      expect(payrollOvertimePaymentRulesSchema.safeParse({ ...valid, ...invalid }).success).toBe(false);
    }
  });

  it("prices assigned overtime with the employee's salary and schedule while the legacy switch is off", () => {
    const rules = {
      ...DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES,
      statutoryOrdinaryHourlyPaise: 10000,
      employeeOverrides: [
        { employeeId: "employee", statutoryOrdinaryHourlyPaise: 9000, rates: {} },
        { employeeId: "other", statutoryOrdinaryHourlyPaise: 22000, rates: {} },
      ],
    };
    const higherSalary = { ...config, employeeId: "other", monthlyGrossPaise: 4000000,
      basicSalaryPaise: 1200000, daPaise: 200000 };
    function calculate(employee: EmployeePayrollConfigData, scheduledMinutes: number, payment: "X3" | "FIXED" | "NONE",
      overtimePaymentRules: PayrollOvertimePaymentRules = rules) {
      return calculateEmployeeSalary(employee, {
        ...attendance, employeeId: employee.employeeId, overtimeDays: 1,
        breakdown: { ...attendance.breakdown!, overtime: {
          ...attendance.breakdown!.overtime!, overlappingLegacyDays: 1, policyOverlappingLegacyDays: 0.5,
          policyMinutes: [{ dayType: "WORKDAY", minutes: 60, payment,
            ...(payment === "FIXED" && { hourlyPaise: 35000 }), scheduledMinutes }],
        } },
      }, { ...DEFAULT_PAYROLL_SETTINGS, payrollDivisorMode: "FIXED_26", overtimePaymentRules }, 2026, 11);
    }
    expect(calculate(config, 480, "X3")).toMatchObject({
      overtimeDays: 0.5, automatedOvertime: { earningsPaise: 20000, statutoryOrdinaryHourlyPaise: 10000 },
    });
    expect(calculate(config, 240, "X3").automatedOvertime?.earningsPaise).toBe(20192);
    expect(calculate(higherSalary, 240, "X3", { ...rules, employeeOverrides: [] }).automatedOvertime?.earningsPaise).toBe(40385);
    expect(calculate(config, 480, "FIXED").automatedOvertime?.earningsPaise).toBe(35000);
    const overrideOnly = { ...rules, statutoryOrdinaryHourlyPaise: null };
    expect(calculate(higherSalary, 480, "FIXED", overrideOnly).automatedOvertime?.earningsPaise).toBe(44000);
    expect(calculate(higherSalary, 480, "NONE", overrideOnly).automatedOvertime?.earningsPaise).toBe(44000);
    expect(calculate(higherSalary, 480, "FIXED", DEFAULT_PAYROLL_OVERTIME_PAYMENT_RULES).automatedOvertime).toBeUndefined();
  });

  it("normalizes ascending late duration thresholds into progressive slabs", () => {
    const conditions = [
      { comparison: "LTE" as const, minutes: 30, deduction: "LATE_1X" as const },
      { comparison: "LTE" as const, minutes: 45, deduction: "LATE_2X" as const },
    ];
    expect(employeeLatePolicySchema.safeParse({ name: "Progressive", allowedOccurrences: 0, conditions }).success).toBe(true);
    expect(matchEmployeeLateCondition(conditions, 15)?.deduction).toBe("LATE_1X");
    expect(matchEmployeeLateCondition(conditions, 30)?.deduction).toBe("LATE_1X");
    expect(matchEmployeeLateCondition(conditions, 31)?.deduction).toBe("LATE_2X");
    expect(matchEmployeeLateCondition(conditions, 40)?.deduction).toBe("LATE_2X");
    expect(matchEmployeeLateCondition(conditions, 45)?.deduction).toBe("LATE_2X");
    expect(employeeLatePolicySchema.safeParse({ name: "Duplicate", allowedOccurrences: 0,
      conditions: [conditions[0], { ...conditions[1], minutes: 30 }] }).success).toBe(false);
  });
});
