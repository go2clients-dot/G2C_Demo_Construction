import { currentEmployeeFundingAccount, hasCommonEmployeeWallets, requireEmployeeWallet } from "./employee-wallet.service";
import { assertFinancialProject, decideLinkedPayment, linkedPaymentForTransfer, paymentRetry } from "./payment-safety.service";
import { companyWalletAccountId, requireCompanyWallet, requireCompanyWalletFunds, requireOperationalWalletActor } from "./company-wallet.service";
import { vendorBillPaidPaise, vendorPurchaseBillPredicate } from "./vendor-settlement.service";
import {
  formatCurrencyInr,
  isOperationalExpenseCategory,
  manualExpenseCategoryMessage,
  formatDateIso,
  getKolkataDateParts,
  type EmployeeFundReturnDecisionInput,
  type EmployeeFundReturnInput,
  type EmployeeFundReturnRecord,
  type EmployeeMaterialPurchaseInput,
  type EmployeeMaterialPurchaseRecord,
  type EmployeePurchaseItemDetail,
  type EmployeeUnifiedTransactionRecord,
  type OtherExpenseInput,
} from "@tavattam/shared";
import { ApiError } from "../lib/http";
import { prepareR2Upload } from "../lib/image-processing";
import {
  createNotification,
  createNotifications,
  getAdminUserIds,
  getEmployeeUserId,
} from "../lib/notifications";
import { isAdministrativeRole } from "../lib/permissions";
import type { AuthUser } from "../types";

const ALLOWED_RECEIPT_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
]);
const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

async function hasPurchaseItemsTable(db: D1Database): Promise<boolean> {
  try {
    const row = await db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='employee_purchase_items' LIMIT 1",
      )
      .first();
    return Boolean(row);
  } catch {
    return false;
  }
}

async function hasExpensesColumn(db: D1Database, col: string): Promise<boolean> {
  try {
    const cols = await db.prepare("PRAGMA table_info(expenses)").all<{ name: string }>();
    return Boolean(cols.results?.some((c) => c.name === col));
  } catch {
    return false;
  }
}

type ExpenseFundingAllocation = {
  id: string;
  projectId: string | null;
  availablePaise: number;
  amountPaise: number;
};

async function resolveExpenseFunding(
  db: D1Database,
  user: AuthUser,
  projectId: string | null,
  amountPaise: number,
  isAdmin: boolean,
  commonWallet: boolean,
): Promise<ExpenseFundingAllocation[]> {
  if (amountPaise <= 0) return [];
  if (isAdmin && commonWallet) {
    const wallet = await requireCompanyWalletFunds(db, amountPaise);
    return [{ ...wallet, projectId, amountPaise }];
  }

  const params: unknown[] = [];
  let scope = "";
  // Employee vault balances are employee-wide. A project selection authorizes
  // the expense, but must not hide custody funds held in another project scope.
  const canonical = await hasCommonEmployeeWallets(db);
  if (canonical && !isAdmin) {
    const wallet = await requireEmployeeWallet(db, user.employeeId ?? "");
    if (wallet.available_paise < amountPaise) throw new ApiError(409, "INSUFFICIENT_FUNDS", "The Employee Wallet has insufficient available funds.");
    return [{ id: wallet.id, projectId, availablePaise: wallet.available_paise, amountPaise }];
  }
  if (projectId && isAdmin) {
    scope = " AND fa.project_id = ?";
    params.push(projectId);
  }

  if (isAdmin) {
    scope += " AND fa.holder_type = 'COMPANY' AND fa.id <> ?";
    params.push(companyWalletAccountId);
    if (user.role === "ADMIN" && user.employeeId) {
      scope += ` AND EXISTS (
        SELECT 1 FROM project_employee_assignments pea
        WHERE pea.project_id = fa.project_id AND pea.employee_id = ? AND pea.removed_at IS NULL
      )`;
      params.push(user.employeeId);
    }
  } else {
    if (!user.employeeId) {
      throw new ApiError(400, "EMPLOYEE_REQUIRED", "Your account must be linked to an employee record");
    }
    scope += " AND fa.holder_type = 'EMPLOYEE' AND fa.holder_employee_id = ?";
    params.push(user.employeeId);
  }

  const result = await db.prepare(
    `SELECT fa.id, fa.project_id AS projectId, fa.available_paise AS availablePaise
     FROM financial_accounts fa
     WHERE fa.available_paise > 0 ${scope}
     ORDER BY fa.available_paise DESC, fa.id ASC`,
  ).bind(...params).all<{ id: string; projectId: string; availablePaise: number }>();

  let remaining = amountPaise;
  const allocations: ExpenseFundingAllocation[] = [];
  for (const row of result.results ?? []) {
    if (remaining <= 0) break;
    const amount = Math.min(remaining, Number(row.availablePaise));
    allocations.push({ id: row.id, projectId: row.projectId, availablePaise: Number(row.availablePaise), amountPaise: amount });
    remaining -= amount;
  }

  if (remaining > 0) {
    throw new ApiError(
      409,
      "INSUFFICIENT_FUNDS",
      `Insufficient available ${isAdmin ? "Company" : "Employee"} Vault balance`,
    );
  }
  return allocations;
}

function fundingGuard(allocations: ExpenseFundingAllocation[]) {
  if (allocations.length === 0) return { sql: "1 = 1", params: [] as unknown[] };
  const ids = allocations.map((allocation) => allocation.id);
  const cases = allocations.map(() => "WHEN ? THEN ?").join(" ");
  return {
    sql: `(
      SELECT COALESCE(SUM(available_paise), 0) FROM financial_accounts WHERE id IN (${ids.map(() => "?").join(",")})
    ) >= ? AND (
      SELECT COUNT(*) FROM financial_accounts
      WHERE id IN (${ids.map(() => "?").join(",")})
        AND available_paise >= CASE id ${cases} ELSE 0 END
    ) = ?`,
    params: [
      ...ids,
      allocations.reduce((sum, allocation) => sum + allocation.amountPaise, 0),
      ...ids,
      ...allocations.flatMap((allocation) => [allocation.id, allocation.amountPaise]),
      allocations.length,
    ],
  };
}

export async function recordEmployeeMaterialPurchase(
  db: D1Database,
  documentsBucket: R2Bucket | undefined,
  images: ImagesBinding,
  user: AuthUser,
  input: EmployeeMaterialPurchaseInput,
  receiptFile?: File | null,
  commonWallet = false,
  expenseOnly = false,
) {
  const canonical = !expenseOnly && await hasCommonEmployeeWallets(db);
  if (canonical) {
    requireOperationalWalletActor(user, canonical);
    commonWallet = true;
  }
  const isAdmin = canonical ? user.role === "OWNER" : isAdministrativeRole(user.role);

  if (!isAdmin && !user.employeeId) {
    throw new ApiError(
      400,
      "EMPLOYEE_REQUIRED",
      "Your account must be linked to an employee record to record a purchase",
    );
  }

  // Idempotency check before any file upload or mutation
  const existingIdem = await db
    .prepare(
      "SELECT request_hash FROM idempotency_records WHERE key = ? AND operation = 'CREATE_EMPLOYEE_PURCHASE' AND actor_id = ?",
    )
    .bind(input.idempotencyKey, user.id)
    .first<{ request_hash: string }>();

  if (existingIdem) {
    const existingExpense = await db
      .prepare(
        "SELECT id, amount_paise, payment_status FROM expenses WHERE id = ?",
      )
      .bind(existingIdem.request_hash)
      .first<{ id: string; amount_paise: number; payment_status: string }>();
    if (existingExpense) {
      return {
        id: existingExpense.id,
        totalAmountPaise: Number(existingExpense.amount_paise),
        status: existingExpense.payment_status,
        idempotent: true,
      };
    }
  }

  // Validate active project assignment for non-admins
  if (!isAdmin) {
    const assignment = await db
      .prepare(
        `SELECT 1 FROM project_employee_assignments
         WHERE project_id = ? AND employee_id = ? AND removed_at IS NULL
         LIMIT 1`,
      )
      .bind(input.projectId, user.employeeId)
      .first();

    if (!assignment) {
      throw new ApiError(
        403,
        "NOT_ASSIGNED_TO_PROJECT",
        "You are not actively assigned to this project",
      );
    }
  }

  const project = await db
    .prepare("SELECT id, name, status FROM projects WHERE id = ?")
    .bind(input.projectId)
    .first<{ id: string; name: string; status: string }>();

  if (!project) {
    throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  }
  if (project.status === "CANCELLED") {
    throw new ApiError(
      422,
      "PROJECT_CANCELLED",
      "Cannot record purchases for a cancelled project",
    );
  }

  const vendor = await db
    .prepare(
      "SELECT id, name, is_active FROM vendors WHERE id = ? LIMIT 1",
    )
    .bind(input.vendorId)
    .first<{ id: string; name: string; is_active: number }>();

  if (!vendor || !vendor.is_active) {
    throw new ApiError(
      404,
      "VENDOR_NOT_FOUND",
      "Selected vendor was not found or is inactive",
    );
  }

  // Validate active status of materials if specified
  const rawItems = input.items ?? [];
  for (const item of rawItems) {
    if (item.materialId) {
      const mat = await db
        .prepare("SELECT id, name, status FROM materials WHERE id = ? LIMIT 1")
        .bind(item.materialId)
        .first<{ id: string; name: string; status: string }>()
        .catch(() => null);

      if (mat && mat.status !== "ACTIVE") {
        throw new ApiError(
          422,
          "MATERIAL_INACTIVE",
          `Material "${mat.name}" is deactivated and cannot be selected for new expenses`,
        );
      }
    }
  }

  // Authoritative server-side calculation of line items and total
  const computedItems = rawItems.map((item) => {
    const totalPaise = Math.round(item.quantity * item.unitPricePaise);
    if (!Number.isFinite(totalPaise) || totalPaise <= 0) {
      throw new ApiError(
        422,
        "INVALID_AMOUNT",
        `Calculated total for "${item.materialName}" must be positive`,
      );
    }
    return {
      id: crypto.randomUUID(),
      materialId: item.materialId ?? null,
      materialName: item.materialName.trim(),
      quantity: item.quantity,
      unit: item.unit.trim(),
      unitPricePaise: item.unitPricePaise,
      totalPaise,
    };
  });

  const totalAmountPaise =
    computedItems.length > 0
      ? computedItems.reduce((sum, item) => sum + item.totalPaise, 0)
      : (input.amountPaise ?? 0);

  if (totalAmountPaise <= 0) {
    throw new ApiError(
      422,
      "INVALID_AMOUNT",
      "Total purchase amount must be positive",
    );
  }

  // Require either a bill/receipt upload or at least one complete material line item
  if (computedItems.length === 0 && !receiptFile) {
    throw new ApiError(
      422,
      "RECEIPT_REQUIRED",
      "A bill or receipt upload is required when no material line items are entered",
    );
  }

  // Resolve financial account to debit
  let account: { id: string; available_paise: number } | null = null;

  if (!expenseOnly && isAdmin && commonWallet) {
    const wallet = await requireCompanyWalletFunds(db, totalAmountPaise);
    account = { id: wallet.id, available_paise: wallet.availablePaise };
  } else if (canonical && user.employeeId) {
    account = await requireEmployeeWallet(db, user.employeeId);
  } else if (!expenseOnly && !isAdmin && user.employeeId) {
    const custodyAccount = await db
      .prepare(
        `SELECT id, available_paise
         FROM financial_accounts
         WHERE holder_type = 'EMPLOYEE' AND holder_employee_id = ?
           AND (project_id IS NULL OR ? OR project_id = ?)
         ORDER BY (project_id IS NULL) DESC, available_paise DESC
         LIMIT 1`,
      )
      .bind(user.employeeId, Number(commonWallet), input.projectId)
      .first<{ id: string; available_paise: number }>();

    if (custodyAccount && (Number(custodyAccount.available_paise) >= totalAmountPaise || !isAdmin)) {
      account = custodyAccount;
    }
  }

  if (!expenseOnly && !account && isAdmin) {
    account = await db
      .prepare(
        `SELECT id, available_paise
         FROM financial_accounts
         WHERE project_id = ? AND holder_type = 'COMPANY'
         LIMIT 1`,
      )
      .bind(input.projectId)
      .first<{ id: string; available_paise: number }>();

    if (!account) {
      const newAccId = `fa_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
      await db
        .prepare(
          `INSERT INTO financial_accounts (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
           VALUES (?, ?, 'COMPANY', NULL, 'Company account', 0, 0)`,
        )
        .bind(newAccId, input.projectId)
        .run();
      account = { id: newAccId, available_paise: 0 };
    }
  }

  if (!expenseOnly && !account) {
    throw new ApiError(
      409,
      "INSUFFICIENT_FUNDS",
      "The Employee Wallet has insufficient available funds.",
    );
  }

  if (account && !isAdmin && Number(account.available_paise) < totalAmountPaise) {
    throw new ApiError(
      409,
      "INSUFFICIENT_FUNDS",
      "The Employee Wallet has insufficient available funds.",
    );
  }

  // Optional receipt upload to R2
  const expenseId = crypto.randomUUID();
  let receiptR2Key: string | null = null;
  let receiptFileName: string | null = null;

  if (receiptFile && receiptFile.size > 0) {
    if (receiptFile.size > MAX_RECEIPT_BYTES) {
      throw new ApiError(
        422,
        "INVALID_RECEIPT_FILE",
        "Receipt must be JPEG, PNG, WebP, or PDF under 10MB",
      );
    }
    if (documentsBucket) {
      const safeName = (receiptFile.name || "receipt")
        .replace(/[^a-zA-Z0-9._-]/g, "_")
        .slice(0, 100);
      const prepared = await prepareR2Upload(images, receiptFile, `employee-purchases/${input.projectId}/${expenseId}/${safeName}`);
      if (!prepared.convertedImage && !ALLOWED_RECEIPT_TYPES.has(receiptFile.type)) {
        throw new ApiError(422, "INVALID_RECEIPT_FILE", "Receipt must be a supported image or PDF under 10MB");
      }
      receiptR2Key = prepared.r2Key;
      receiptFileName = prepared.fileName;
      await documentsBucket.put(receiptR2Key, prepared.body, {
        httpMetadata: { contentType: prepared.contentType },
      });
    }
  }

  const itemSummary =
    computedItems.length === 1
      ? `${computedItems[0]!.materialName} (${computedItems[0]!.quantity} ${computedItems[0]!.unit})`
      : computedItems.length > 1
        ? `${computedItems[0]!.materialName} + ${computedItems.length - 1} more item(s)`
        : (input.notes?.trim() || "Bill Expense");
  const description =
    computedItems.length === 0
      ? (input.notes?.trim() || "Bill Expense")
      : input.notes?.trim()
        ? `${itemSummary} — ${input.notes.trim()}`
        : itemSummary;
  const reference = `PUR-${expenseId.slice(0, 8).toUpperCase()}`;

  const insertExpenseStmt = expenseOnly || (isAdmin && !commonWallet)
    ? db
      .prepare(
        `INSERT INTO expenses (
             id, project_id, account_id, vendor_id, settlement_type, category,
             description, amount_paise, amount_paid_paise, payment_status,
             expense_date, payee_name, reference, receipt_r2_key, receipt_file_name, created_by
           ) VALUES (?, ?, ?, ?, 'SITE_FUNDS', 'MATERIAL', ?, ?, ?, 'PAID', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        expenseId,
        input.projectId,
        account?.id ?? null,
        vendor.id,
        description,
        totalAmountPaise,
        totalAmountPaise,
        input.purchaseDate,
        vendor.name,
        reference,
        receiptR2Key,
        receiptFileName,
        user.id,
      )
    : db
      .prepare(
        `INSERT INTO expenses (
             id, project_id, account_id, vendor_id, settlement_type, category,
             description, amount_paise, amount_paid_paise, payment_status,
             expense_date, payee_name, reference, receipt_r2_key, receipt_file_name, created_by
           )
           SELECT ?, ?, ?, ?, 'SITE_FUNDS', 'MATERIAL', ?, ?, ?, 'PAID', ?, ?, ?, ?, ?, ?
           WHERE EXISTS (
             SELECT 1 FROM financial_accounts WHERE id = ? AND available_paise >= ?
           )`,
      )
      .bind(
        expenseId,
        input.projectId,
        account?.id ?? null,
        vendor.id,
        description,
        totalAmountPaise,
        totalAmountPaise,
        input.purchaseDate,
        vendor.name,
        reference,
        receiptR2Key,
        receiptFileName,
        user.id,
        account?.id ?? null,
        totalAmountPaise,
      );

  const statements: D1PreparedStatement[] = [
    insertExpenseStmt,
    db
      .prepare(
        "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) SELECT ?, 'CREATE_EMPLOYEE_PURCHASE', ?, id FROM expenses WHERE id = ?",
      )
      .bind(input.idempotencyKey, user.id, expenseId),
  ];

  if (await hasPurchaseItemsTable(db)) {
    let hasMaterialIdCol = false;
    try {
      const cols = await db.prepare("PRAGMA table_info(employee_purchase_items)").all<{ name: string }>();
      hasMaterialIdCol = Boolean(cols.results?.some((c) => c.name === "material_id"));
    } catch {
      hasMaterialIdCol = false;
    }

    for (const item of computedItems) {
      if (hasMaterialIdCol) {
        statements.push(
          db
            .prepare(
              `INSERT INTO employee_purchase_items (
                 id, expense_id, material_id, material_name, quantity, unit, unit_price_paise, total_paise
               )
               SELECT ?, ?, ?, ?, ?, ?, ?, ?
               WHERE EXISTS (SELECT 1 FROM expenses WHERE id = ?)`,
            )
            .bind(
              item.id,
              expenseId,
              item.materialId,
              item.materialName,
              item.quantity,
              item.unit,
              item.unitPricePaise,
              item.totalPaise,
              expenseId,
            ),
        );
      } else {
        statements.push(
          db
            .prepare(
              `INSERT INTO employee_purchase_items (
                 id, expense_id, material_name, quantity, unit, unit_price_paise, total_paise
               )
               SELECT ?, ?, ?, ?, ?, ?, ?
               WHERE EXISTS (SELECT 1 FROM expenses WHERE id = ?)`,
            )
            .bind(
              item.id,
              expenseId,
              item.materialName,
              item.quantity,
              item.unit,
              item.unitPricePaise,
              item.totalPaise,
              expenseId,
            ),
        );
      }
    }
  }

  const updateAccountStmt = isAdmin && !commonWallet
    ? db
      .prepare(
        `UPDATE financial_accounts
           SET available_paise = available_paise - ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ?
             AND EXISTS (SELECT 1 FROM expenses WHERE id = ?)`,
      )
      .bind(totalAmountPaise, account?.id ?? null, expenseId)
    : db
      .prepare(
        `UPDATE financial_accounts
           SET available_paise = available_paise - ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND available_paise >= ?
             AND EXISTS (SELECT 1 FROM expenses WHERE id = ?)`,
      )
      .bind(totalAmountPaise, account?.id ?? null, totalAmountPaise, expenseId);

  if (!expenseOnly) statements.push(
    updateAccountStmt,
    db
      .prepare(
        `INSERT INTO ledger_entries (
           id, project_id, account_id, transaction_type, direction,
           amount_paise, reference_type, reference_id, description, created_by
         )
         SELECT ?, ?, ?, 'SITE_EXPENSE', 'DEBIT', ?, 'EXPENSE', ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM expenses WHERE id = ?)`,
      )
      .bind(
        crypto.randomUUID(),
        input.projectId,
        account?.id ?? null,
        totalAmountPaise,
        expenseId,
        `${vendor.name}: ${description}`,
        user.id,
        expenseId,
      ),
    db
      .prepare(
        `INSERT INTO activity_logs (
           id, project_id, actor_id, action_type, target_type, target_id, notes
         )
         SELECT ?, ?, ?, 'EMPLOYEE_PURCHASE_RECORDED', 'EXPENSE', ?, ?
         WHERE EXISTS (SELECT 1 FROM expenses WHERE id = ?)`,
      )
      .bind(
        crypto.randomUUID(),
        input.projectId,
        user.id,
        expenseId,
        `Recorded ${formatCurrencyInr(totalAmountPaise)} material purchase from ${vendor.name}`,
        expenseId,
      ),
  );

  try {
    await db.batch(statements);
  } catch (err: any) {
    if (receiptR2Key && documentsBucket) {
      await documentsBucket.delete(receiptR2Key).catch(() => { });
    }
    throw new ApiError(
      409,
      "PURCHASE_CONFLICT",
      err?.message || "Purchase submission conflicted or was retried",
    );
  }

  const created = await db
    .prepare("SELECT id FROM expenses WHERE id = ?")
    .bind(expenseId)
    .first();

  if (!created) {
    if (receiptR2Key && documentsBucket) {
      await documentsBucket.delete(receiptR2Key).catch(() => { });
    }
    throw new ApiError(
      409,
      "INSUFFICIENT_FUNDS",
      isAdmin && commonWallet ? "The Company Wallet has insufficient available funds." : "Insufficient available custody balance for this purchase",
    );
  }

  return {
    id: expenseId,
    reference,
    totalAmountPaise,
    status: "PAID" as const,
  };
}

export async function recordOtherExpense(
  db: D1Database,
  documentsBucket: R2Bucket | undefined,
  images: ImagesBinding,
  user: AuthUser,
  input: OtherExpenseInput,
  receiptFile?: File | null,
  commonWallet = false,
  expenseOnly = false,
  manualOnly = false,
) {
  const canonical = !expenseOnly && await hasCommonEmployeeWallets(db);
  if (canonical) {
    requireOperationalWalletActor(user, canonical);
    commonWallet = true;
  }
  const isAdmin = canonical ? user.role === "OWNER" : isAdministrativeRole(user.role);

  // Idempotency check before any file upload or mutation
  const existingIdem = await db
    .prepare(
      "SELECT request_hash FROM idempotency_records WHERE key = ? AND actor_id = ? AND operation = 'CREATE_OTHER_EXPENSE'",
    )
    .bind(input.idempotencyKey, user.id)
    .first<{ request_hash: string }>();

  if (existingIdem) {
    const existingExpense = await db
      .prepare(
        "SELECT id, amount_paise, payment_status FROM expenses WHERE id = ?",
      )
      .bind(existingIdem.request_hash)
      .first<{ id: string; amount_paise: number; payment_status: string }>();
    if (existingExpense) {
      return {
        id: existingExpense.id,
        reference: `EXP-${existingExpense.id.slice(0, 8).toUpperCase()}`,
        totalAmountPaise: Number(existingExpense.amount_paise),
        status: existingExpense.payment_status,
        idempotent: true,
      };
    }
  }

  const hasProject = Boolean(input.projectId);

  if (hasProject) {
    // Validate active project assignment for non-admins
    if (!isAdmin) {
      if (!user.employeeId) {
        throw new ApiError(
          400,
          "EMPLOYEE_REQUIRED",
          "Your account must be linked to an employee record to record a project expense",
        );
      }
      const assignment = await db
        .prepare(
          `SELECT 1 FROM project_employee_assignments
             WHERE project_id = ? AND employee_id = ? AND removed_at IS NULL
             LIMIT 1`,
        )
        .bind(input.projectId, user.employeeId)
        .first();

      if (!assignment) {
        throw new ApiError(
          403,
          "NOT_ASSIGNED_TO_PROJECT",
          "You are not actively assigned to this project",
        );
      }
    }

    if (isAdmin && user.role === "ADMIN" && user.employeeId) {
      const assignment = await db.prepare(
        `SELECT 1 FROM project_employee_assignments
         WHERE project_id = ? AND employee_id = ? AND removed_at IS NULL LIMIT 1`,
      ).bind(input.projectId, user.employeeId).first();
      if (!assignment) {
        throw new ApiError(403, "FORBIDDEN", "You are not authorized to record expenses for this project");
      }
    }

    const project = await db
      .prepare("SELECT id, name, status FROM projects WHERE id = ?")
      .bind(input.projectId)
      .first<{ id: string; name: string; status: string }>();

    if (!project) {
      throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
    }
    if (project.status === "CANCELLED") {
      throw new ApiError(
        422,
        "PROJECT_CANCELLED",
        "Cannot record expenses for a cancelled project",
      );
    }
  } else {
    // Company-wide expense
    const canCreateCompanyExpense =
      isAdmin ||
      (user.permissions as string[]).includes("*") ||
      user.permissions.includes("expenses.create") ||
      user.permissions.includes("site_expenses.create");
    if (!canCreateCompanyExpense) {
      throw new ApiError(
        403,
        "FORBIDDEN",
        "You do not have permission to record company-wide expenses",
      );
    }
  }

  const amountPaise = input.amountPaise;
  if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
    throw new ApiError(
      422,
      "INVALID_AMOUNT",
      "Expense amount must be positive",
    );
  }

  // Material purchase vendor validation: Vendor is mandatory for new material purchases
  if (input.items && input.items.length > 0) {
    if (!input.vendorId || !input.vendorId.trim()) {
      throw new ApiError(
        422,
        "VENDOR_REQUIRED",
        "Vendor is required for material purchases",
      );
    }
  }

  const purchasePayment = input.purchasePayment;
  const deferredPayment = purchasePayment?.type === "PARTIAL" || purchasePayment?.type === "UNPAID";
  const paidPaise = purchasePayment?.type === "PARTIAL" ? purchasePayment.amountPaise
    : purchasePayment?.type === "UNPAID" ? 0 : amountPaise;
  if (deferredPayment) {
    if (!input.vendorId || !input.items?.length || input.paymentType !== "EXPENSE") {
      throw new ApiError(422, "VENDOR_PURCHASE_REQUIRED", "Partial and unpaid purchases require a vendor and material items");
    }
    if (paidPaise >= amountPaise || input.items.reduce((sum, item) => sum + item.totalPaise, 0) !== amountPaise) {
      throw new ApiError(422, "INVALID_PURCHASE_PAYMENT", "Payment must be less than the purchase total, and the material totals must match");
    }
    if (!(await hasPurchaseItemsTable(db)) || !(await hasExpensesColumn(db, "vendor_id"))) {
      throw new ApiError(503, "PURCHASE_SCHEMA_REQUIRED", "Vendor purchase and material tables are required");
    }
  }
  const settlementType = deferredPayment ? "UNPAID_VENDOR" : "SITE_FUNDS";
  const paymentStatus = paidPaise === 0 ? "UNPAID" : deferredPayment ? "PARTIALLY_PAID" : "PAID";

  const fundingAllocations = !expenseOnly && paidPaise > 0
    ? await resolveExpenseFunding(db, user, input.projectId || null, paidPaise, isAdmin, commonWallet)
    : [];
  const account = fundingAllocations[0] ?? null;
  const funding = fundingGuard(fundingAllocations);

  // Optional receipt upload to R2
  const expenseId = crypto.randomUUID();
  let receiptR2Key: string | null = null;
  let receiptFileName: string | null = null;

  if (receiptFile && receiptFile.size > 0) {
    if (receiptFile.size > MAX_RECEIPT_BYTES) {
      throw new ApiError(
        422,
        "INVALID_RECEIPT_FILE",
        "Receipt must be JPEG, PNG, WebP, or PDF under 10MB",
      );
    }
    if (documentsBucket) {
      const safeName = (receiptFile.name || "receipt")
        .replace(/[^a-zA-Z0-9._-]/g, "_")
        .slice(0, 100);
      const projScope = input.projectId || "company";
      const prepared = await prepareR2Upload(images, receiptFile, `other-expenses/${projScope}/${expenseId}/${safeName}`);
      if (!prepared.convertedImage && !ALLOWED_RECEIPT_TYPES.has(receiptFile.type)) {
        throw new ApiError(422, "INVALID_RECEIPT_FILE", "Receipt must be a supported image or PDF under 10MB");
      }
      receiptR2Key = prepared.r2Key;
      receiptFileName = prepared.fileName;
      await documentsBucket.put(receiptR2Key, prepared.body, {
        httpMetadata: { contentType: prepared.contentType },
      });
    }
  }

  const isMaterialExpense = !manualOnly && Boolean(
    (input.items && input.items.length > 0) ||
    input.expenseTypeName?.toLowerCase().includes("material") ||
    input.category?.toLowerCase().includes("material")
  );
  const finalExpenseType = isMaterialExpense ? "MATERIAL" : "OTHER";

  const reference = `EXP-${expenseId.slice(0, 8).toUpperCase()}`;
  const description = input.description.trim();
  const notes = input.notes?.trim() || "";
  let paymentType = input.paymentType || "EXPENSE";
  if (isMaterialExpense || manualOnly) {
    paymentType = "EXPENSE";
  } else if (input.expenseTypeName?.toLowerCase().includes("petty cash") || input.category?.toLowerCase().includes("petty cash")) {
    paymentType = "OTHER_MOVEMENT";
  } else if (description.toLowerCase().includes("advance") || input.paymentType === "ADVANCE_GIVEN") {
    paymentType = "ADVANCE_GIVEN";
  }
  const paymentMethod = paidPaise > 0 ? input.paymentMethod || "CASH" : null;
  const vendorId = input.vendorId || null;
  let payeeName = (input.payeeName || "").trim() || description;
  if (vendorId) {
    try {
      const v = await db.prepare("SELECT id, name FROM vendors WHERE id = ?").bind(vendorId).first<{ id: string; name: string }>();
      if (v?.name) payeeName = v.name;
    } catch { }
  }
  const category = input.category || input.expenseTypeName || "OTHER";
  const expenseDate = input.expenseDate;
  const projectId = input.projectId || null;
  const accountId = account?.id || null;
  const expenseTypeId = input.expenseTypeId || null;

  const hasExpenseTypeCol = await hasExpensesColumn(db, "expense_type");
  const hasPaymentTypeCol = await hasExpensesColumn(db, "payment_type");
  const hasPaymentMethodCol = await hasExpensesColumn(db, "payment_method");
  const hasNotesCol = await hasExpensesColumn(db, "notes");
  const hasExpenseTypeIdCol = await hasExpensesColumn(db, "expense_type_id");

  let insertExpenseStmt: D1PreparedStatement;
  if (hasExpenseTypeCol && hasPaymentTypeCol && hasPaymentMethodCol && hasNotesCol) {
    if (hasExpenseTypeIdCol) {
      insertExpenseStmt = (fundingAllocations.length === 0)
        ? db.prepare(
          `INSERT INTO expenses (
                 id, project_id, account_id, expense_type, expense_type_id, payment_type, payment_method,
                 category, description, notes, amount_paise, amount_paid_paise,
                 settlement_type, payment_status, expense_date, payee_name, reference,
                 receipt_r2_key, receipt_file_name, created_by
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          expenseId,
          projectId,
          accountId,
          finalExpenseType,
          expenseTypeId,
          paymentType,
          paymentMethod,
          category,
          description,
          notes,
          amountPaise,
          paidPaise,
          settlementType,
          paymentStatus,
          expenseDate,
          payeeName,
          reference,
          receiptR2Key,
          receiptFileName,
          user.id,
        )
        : db.prepare(
          `INSERT INTO expenses (
                 id, project_id, account_id, expense_type, expense_type_id, payment_type, payment_method,
                 category, description, notes, amount_paise, amount_paid_paise,
                 settlement_type, payment_status, expense_date, payee_name, reference,
                 receipt_r2_key, receipt_file_name, created_by
               )
               SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
               WHERE ${funding.sql}`,
        ).bind(
          expenseId,
          projectId,
          accountId,
          finalExpenseType,
          expenseTypeId,
          paymentType,
          paymentMethod,
          category,
          description,
          notes,
          amountPaise,
          paidPaise,
          settlementType,
          paymentStatus,
          expenseDate,
          payeeName,
          reference,
          receiptR2Key,
          receiptFileName,
          user.id,
          ...funding.params,
        );
    } else {
      insertExpenseStmt = (fundingAllocations.length === 0)
        ? db.prepare(
          `INSERT INTO expenses (
                 id, project_id, account_id, expense_type, payment_type, payment_method,
                 category, description, notes, amount_paise, amount_paid_paise,
                 settlement_type, payment_status, expense_date, payee_name, reference,
                 receipt_r2_key, receipt_file_name, created_by
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          expenseId,
          projectId,
          accountId,
          finalExpenseType,
          paymentType,
          paymentMethod,
          category,
          description,
          notes,
          amountPaise,
          paidPaise,
          settlementType,
          paymentStatus,
          expenseDate,
          payeeName,
          reference,
          receiptR2Key,
          receiptFileName,
          user.id,
        )
        : db.prepare(
          `INSERT INTO expenses (
                 id, project_id, account_id, expense_type, payment_type, payment_method,
                 category, description, notes, amount_paise, amount_paid_paise,
                 settlement_type, payment_status, expense_date, payee_name, reference,
                 receipt_r2_key, receipt_file_name, created_by
               )
               SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
               WHERE ${funding.sql}`,
        ).bind(
          expenseId,
          projectId,
          accountId,
          finalExpenseType,
          paymentType,
          paymentMethod,
          category,
          description,
          notes,
          amountPaise,
          paidPaise,
          settlementType,
          paymentStatus,
          expenseDate,
          payeeName,
          reference,
          receiptR2Key,
          receiptFileName,
          user.id,
          ...funding.params,
        );
    }
  } else {
    insertExpenseStmt = (fundingAllocations.length === 0)
      ? db.prepare(
        `INSERT INTO expenses (
               id, project_id, account_id, category, description,
               amount_paise, amount_paid_paise, settlement_type, payment_status,
               expense_date, payee_name, reference, receipt_r2_key, receipt_file_name, created_by
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        expenseId,
        projectId,
        accountId,
        category,
        description,
        amountPaise,
        paidPaise,
        settlementType,
        paymentStatus,
        expenseDate,
        payeeName,
        reference,
        receiptR2Key,
        receiptFileName,
        user.id,
      )
      : db.prepare(
        `INSERT INTO expenses (
               id, project_id, account_id, category, description,
               amount_paise, amount_paid_paise, settlement_type, payment_status,
               expense_date, payee_name, reference, receipt_r2_key, receipt_file_name, created_by
             )
             SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
             WHERE ${funding.sql}`,
      ).bind(
        expenseId,
        projectId,
        accountId,
        category,
        description,
        amountPaise,
        paidPaise,
        settlementType,
        paymentStatus,
        expenseDate,
        payeeName,
        reference,
        receiptR2Key,
        receiptFileName,
        user.id,
        ...funding.params,
      );
  }

  const statements: D1PreparedStatement[] = [
    insertExpenseStmt,
    db
      .prepare(
        "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) SELECT ?, 'CREATE_OTHER_EXPENSE', ?, id FROM expenses WHERE id = ?",
      )
      .bind(input.idempotencyKey, user.id, expenseId),
  ];

  const hasVendorIdCol = await hasExpensesColumn(db, "vendor_id");
  if (hasVendorIdCol && vendorId) {
    statements.push(
      db.prepare("UPDATE expenses SET vendor_id = ? WHERE id = ?").bind(vendorId, expenseId),
    );
  }

  if (input.items && input.items.length > 0 && (await hasPurchaseItemsTable(db))) {
    let hasMaterialIdCol = false;
    try {
      const cols = await db.prepare("PRAGMA table_info(employee_purchase_items)").all<{ name: string }>();
      hasMaterialIdCol = Boolean(cols.results?.some((c) => c.name === "material_id"));
    } catch {
      hasMaterialIdCol = false;
    }

    for (const item of input.items) {
      const itemId = item.id || crypto.randomUUID();
      const unit = item.unit || "Nos";
      const unitPricePaise = item.unitPricePaise ?? (item.quantity > 0 ? Math.round(item.totalPaise / item.quantity) : item.totalPaise);
      if (hasMaterialIdCol) {
        statements.push(
          db
            .prepare(
              `INSERT INTO employee_purchase_items (
               id, expense_id, material_id, material_name, quantity, unit, unit_price_paise, total_paise
             )
             SELECT ?, ?, ?, ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM expenses WHERE id = ?)`,
            )
            .bind(
              itemId,
              expenseId,
              item.materialId || null,
              item.materialName,
              item.quantity,
              unit,
              unitPricePaise,
              item.totalPaise,
              expenseId,
            ),
        );
      } else {
        statements.push(
          db
            .prepare(
              `INSERT INTO employee_purchase_items (
               id, expense_id, material_name, quantity, unit, unit_price_paise, total_paise
             )
             SELECT ?, ?, ?, ?, ?, ?, ?
             WHERE EXISTS (SELECT 1 FROM expenses WHERE id = ?)`,
            )
            .bind(
              itemId,
              expenseId,
              item.materialName,
              item.quantity,
              unit,
              unitPricePaise,
              item.totalPaise,
              expenseId,
            ),
        );
      }
    }
  }

  const initialVendorPaymentId = deferredPayment && paidPaise > 0 ? crypto.randomUUID() : null;
  if (initialVendorPaymentId && account && vendorId) {
    statements.push(db.prepare(`
      INSERT INTO vendor_payments (
        id, expense_id, vendor_id, project_id, source_account_id, funding_source,
        amount_paise, payment_date, payment_mode, reference, notes, recorded_by, idempotency_key
      )
      SELECT ?, id, vendor_id, project_id, ?, 'FINANCIAL_ACCOUNT', ?, ?, ?, ?, ?, ?, ?
      FROM expenses WHERE id = ?
    `).bind(initialVendorPaymentId, account.id, paidPaise, expenseDate, paymentMethod,
      reference, notes, user.id, input.idempotencyKey, expenseId));
  }

  if (fundingAllocations.length > 0) {
    const ids = fundingAllocations.map((allocation) => allocation.id);
    const debitCase = fundingAllocations.map(() => "WHEN ? THEN ?").join(" ");
    statements.push(
      db.prepare(
        `UPDATE financial_accounts
         SET available_paise = available_paise - CASE id ${debitCase} ELSE 0 END,
             updated_at = CURRENT_TIMESTAMP
         WHERE id IN (${ids.map(() => "?").join(",")})
           AND ${funding.sql}
           AND EXISTS (SELECT 1 FROM expenses WHERE id = ?)`
      ).bind(
        ...fundingAllocations.flatMap((allocation) => [allocation.id, allocation.amountPaise]),
        ...ids,
        ...funding.params,
        expenseId,
      ),
    );

    const ledgerTxType = initialVendorPaymentId ? "VENDOR_PAYMENT" : paymentType === "ADVANCE_GIVEN" ? "ADVANCE_PAID" : "SITE_EXPENSE";
    for (const allocation of fundingAllocations) {
      statements.push(
        db.prepare(
          `INSERT INTO ledger_entries (
             id, project_id, account_id, transaction_type, direction,
             amount_paise, reference_type, reference_id, description, created_by
           )
           SELECT ?, ?, ?, ?, 'DEBIT', ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM expenses WHERE id = ?)`
        ).bind(
          crypto.randomUUID(), (commonWallet || allocation.projectId === null) ? projectId : allocation.projectId, allocation.id, ledgerTxType,
          allocation.amountPaise,
          initialVendorPaymentId ? "VENDOR_PAYMENT" : "EXPENSE",
          initialVendorPaymentId ?? expenseId, description, user.id, expenseId,
        ),
      );
    }
  }

  try {
    await db.batch(statements);
  } catch (err: any) {
    if (receiptR2Key && documentsBucket) {
      await documentsBucket.delete(receiptR2Key).catch(() => { });
    }
    throw new ApiError(
      409,
      "EXPENSE_CONFLICT",
      err?.message || "Expense submission conflicted or was retried",
    );
  }

  const created = await db
    .prepare("SELECT id, amount_paise, payment_status FROM expenses WHERE id = ?")
    .bind(expenseId)
    .first<{ id: string; amount_paise: number; payment_status: string }>();

  if (!created) {
    if (receiptR2Key && documentsBucket) {
      await documentsBucket.delete(receiptR2Key).catch(() => { });
    }
    throw new ApiError(
      409,
      "INSUFFICIENT_FUNDS",
      isAdmin && commonWallet ? "The Company Wallet has insufficient available funds." : "Insufficient available custody balance for this expense",
    );
  }

  return {
    id: created.id,
    reference,
    totalAmountPaise: Number(created.amount_paise),
    status: created.payment_status,
  };
}

export async function requestEmployeeFundReturn(
  db: D1Database,
  user: AuthUser,
  input: EmployeeFundReturnInput,
  commonWallet = false,
) {
  if (!user.employeeId) {
    throw new ApiError(
      400,
      "EMPLOYEE_REQUIRED",
      "Your account must be linked to an employee record to return funds",
    );
  }

  const canonical = await hasCommonEmployeeWallets(db);
  const projectId = input.projectId ?? null;
  if (!projectId && !canonical) throw new ApiError(422,"PROJECT_REQUIRED","Select an assigned project.");

  const retry = (await paymentRetry(db,"CREATE_EMPLOYEE_RETURN",input.idempotencyKey,user.id,input))!;
  const readReplay = async () => {
    const saved = await retry.replay();
    if (!saved) return null;
    const row = await db.prepare("SELECT id,status,amount_paise FROM fund_transfers WHERE id=?")
      .bind(saved.id).first<{id:string;status:string;amount_paise:number}>();
    return row ? {id:row.id,status:row.status,amountPaise:row.amount_paise,idempotent:true} : null;
  };
  const previous = await readReplay();
  if (previous) return previous;

  const assignment = projectId && await db
    .prepare(
      `SELECT 1 FROM project_employee_assignments
       WHERE project_id = ? AND employee_id = ? AND removed_at IS NULL
       LIMIT 1`,
    )
    .bind(projectId, user.employeeId)
    .first();

  if (projectId && !assignment) {
    throw new ApiError(
      403,
      "NOT_ASSIGNED_TO_PROJECT",
      "You are not actively assigned to this project",
    );
  }

  const project = projectId && await db
    .prepare("SELECT id, name FROM projects WHERE id = ?")
    .bind(projectId)
    .first<{ id: string; name: string }>();

  if (projectId && !project) {
    throw new ApiError(404, "PROJECT_NOT_FOUND", "Project not found");
  }

  const [employeeAccount, companyAccount] = await Promise.all([
    canonical ? requireEmployeeWallet(db, user.employeeId) : db
      .prepare(
        `SELECT id, available_paise
         FROM financial_accounts
         WHERE project_id = ? AND holder_type = 'EMPLOYEE' AND holder_employee_id = ?
         LIMIT 1`,
      )
      .bind(projectId, user.employeeId)
      .first<{ id: string; available_paise: number }>(),
    canonical || commonWallet ? requireCompanyWallet(db) : db
      .prepare(
        `SELECT id
         FROM financial_accounts
         WHERE project_id = ? AND holder_type = 'COMPANY'
         LIMIT 1`,
      )
      .bind(projectId)
      .first<{ id: string }>(),
  ]);

  if (!employeeAccount || Number(employeeAccount.available_paise) < input.amountPaise) {
    throw new ApiError(
      409,
      "INSUFFICIENT_FUNDS",
      "Return amount exceeds your available wallet balance",
    );
  }

  if (!companyAccount) {
    throw new ApiError(
      422,
      "NO_COMPANY_ACCOUNT",
      "No company project financial account found to receive returned funds",
    );
  }

  const { year, month, day } = getKolkataDateParts();
  const transferDate = input.transferDate || formatDateIso(year, month, day);
  const transferId = crypto.randomUUID();
  const reference =
    input.reference?.trim() || `RET-${transferId.slice(0, 8).toUpperCase()}`;
  const notes = input.notes?.trim() || "Unused funds return";

  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO fund_transfers (
             id, project_id, from_account_id, to_account_id, amount_paise,
             transfer_date, payment_mode, reference, notes, status, transfer_type,
             initiated_by, idempotency_key
           )
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_RECEIPT', 'ENGINEER_TO_COMPANY', ?, ?
           WHERE EXISTS (
             SELECT 1 FROM financial_accounts WHERE id = ? AND available_paise >= ?
           )`,
        )
        .bind(
          transferId,
          projectId,
          employeeAccount.id,
          companyAccount.id,
          input.amountPaise,
          transferDate,
          input.paymentMode || "BANK_TRANSFER",
          reference,
          notes,
          user.id,
          input.idempotencyKey,
          employeeAccount.id,
          input.amountPaise,
        ),
      retry.statement(transferId),
      db
        .prepare(
          `UPDATE financial_accounts
           SET available_paise = available_paise - ?, reserved_paise = reserved_paise + ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND available_paise >= ?
             AND EXISTS (SELECT 1 FROM fund_transfers WHERE id = ?)`,
        )
        .bind(
          input.amountPaise,
          input.amountPaise,
          employeeAccount.id,
          input.amountPaise,
          transferId,
        ),
      db
        .prepare(
          `INSERT INTO activity_logs (
             id, project_id, actor_id, action_type, target_type, target_id, notes
           )
           SELECT ?, ?, ?, 'FUND_RETURN_REQUESTED', 'FUND_TRANSFER', ?, ?
           WHERE EXISTS (SELECT 1 FROM fund_transfers WHERE id = ?)`,
        )
        .bind(
          crypto.randomUUID(),
          projectId,
          user.id,
          transferId,
          `Requested return of ${formatCurrencyInr(input.amountPaise)} (${reference})`,
          transferId,
        ),
    ]);
  } catch (err: any) {
    const previous = await readReplay();
    if (previous) return previous;
    throw new ApiError(
      409,
      "RETURN_CONFLICT",
      err?.message || "Fund return request conflicted or was retried",
    );
  }

  const created = await db
    .prepare("SELECT id FROM fund_transfers WHERE id = ?")
    .bind(transferId)
    .first();

  if (!created) {
    throw new ApiError(
      409,
      "INSUFFICIENT_FUNDS",
      "Return amount exceeds your available custody balance",
    );
  }

  const adminUserIds = await getAdminUserIds(db);
  const recipients = adminUserIds.filter((id) => id !== user.id);
  if (recipients.length > 0) {
    await createNotifications(
      db,
      recipients.map((adminId) => ({
        userId: adminId,
        projectId,
        type: "FUND_RETURN_REQUESTED",
        title: "Employee Fund Return Pending Confirmation",
        message: `${user.displayName} initiated a return of ${formatCurrencyInr(input.amountPaise)} for ${project ? project.name : "general operations"} [Ref: ${reference}].`,
        targetPath: "/employee-money-management",
        dedupeKey: `ret_req_${transferId}`,
      })),
    );
  }

  return {
    id: transferId,
    reference,
    status: "PENDING_RECEIPT" as const,
    amountPaise: input.amountPaise,
  };
}

export async function reviewEmployeeFundReturn(
  db: D1Database,
  user: AuthUser,
  transferId: string,
  input: EmployeeFundReturnDecisionInput,
) {
  if (!isAdministrativeRole(user.role)) {
    throw new ApiError(
      403,
      "FORBIDDEN",
      "Only administrators can confirm or reject employee fund returns",
    );
  }

  const transfer = await db
    .prepare(
      `SELECT ft.*,
              fa_from.holder_type AS from_holder_type,
              fa_from.holder_employee_id AS from_employee_id,
              fa_from.reserved_paise AS from_reserved_paise,
              fa_to.holder_type AS to_holder_type
       FROM fund_transfers ft
       JOIN financial_accounts fa_from ON fa_from.id = ft.from_account_id
       JOIN financial_accounts fa_to ON fa_to.id = ft.to_account_id
       WHERE ft.id = ?
       LIMIT 1`,
    )
    .bind(transferId)
    .first<any>();

  if (!transfer) {
    throw new ApiError(404, "RETURN_NOT_FOUND", "Fund return record not found");
  }

  if (
    transfer.from_holder_type !== "EMPLOYEE" ||
    transfer.to_holder_type !== "COMPANY"
  ) {
    throw new ApiError(
      422,
      "INVALID_TRANSFER_TYPE",
      "Transfer is not an employee-to-company fund return",
    );
  }

  if (transfer.project_id) await assertFinancialProject(db,user,transfer.project_id);
  const linked = await linkedPaymentForTransfer(db,transferId);
  if (linked) {
    const status = input.decision === "CONFIRM" ? "CONFIRMED" : "REJECTED";
    await decideLinkedPayment(db,linked,user,status,input.reason?.trim() || "Decided by recipient");
    return {id:transferId,status};
  }

  if (input.idempotencyKey) {
    const existingIdem = await db
      .prepare(
        "SELECT request_hash FROM idempotency_records WHERE key = ? AND operation = 'REVIEW_EMPLOYEE_RETURN'",
      )
      .bind(input.idempotencyKey)
      .first<{ request_hash: string }>();
    if (existingIdem && transfer.status !== "PENDING_RECEIPT") {
      return {
        id: transferId,
        status: transfer.status,
        amountPaise: Number(transfer.amount_paise),
        idempotent: true,
      };
    }
  }

  if (transfer.status !== "PENDING_RECEIPT") {
    throw new ApiError(
      409,
      "ALREADY_DECIDED",
      `Fund return is already in ${transfer.status} status`,
    );
  }

  const amount = Number(transfer.amount_paise);
  if (Number(transfer.from_reserved_paise) < amount) {
    throw new ApiError(
      409,
      "RESERVATION_INVALID",
      "Reserved custody balance is insufficient to process this return",
    );
  }

  const statements: D1PreparedStatement[] = [];
  if (input.idempotencyKey) {
    statements.push(
      db
        .prepare(
          "INSERT INTO idempotency_records (key, operation, actor_id, request_hash) VALUES (?, 'REVIEW_EMPLOYEE_RETURN', ?, ?)",
        )
        .bind(input.idempotencyKey, user.id, transferId),
    );
  }

  if (input.decision === "REJECT") {
    const reason = input.reason?.trim() || "Rejected by administrator";
    statements.push(
      db
        .prepare(
          `UPDATE fund_transfers
           SET status = 'REJECTED', decided_by = ?, decided_at = CURRENT_TIMESTAMP, decision_reason = ?
           WHERE id = ? AND status = 'PENDING_RECEIPT'
             AND EXISTS (SELECT 1 FROM financial_accounts WHERE id = ? AND reserved_paise >= ?)`,
        )
        .bind(user.id, reason, transferId, transfer.from_account_id, amount),
      db
        .prepare(
          `UPDATE financial_accounts
           SET reserved_paise = reserved_paise - ?, available_paise = available_paise + ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND reserved_paise >= ?
             AND changes() = 1`,
        )
        .bind(amount, amount, transfer.from_account_id, amount),
      db
        .prepare(
          `INSERT INTO activity_logs (
             id, project_id, actor_id, action_type, target_type, target_id, notes
           )
           SELECT ?, ?, ?, 'FUND_RETURN_REJECTED', 'FUND_TRANSFER', ?, ?
           WHERE changes() = 1`,
        )
        .bind(
          crypto.randomUUID(),
          transfer.project_id,
          user.id,
          transferId,
          reason,
        ),
    );

    const result = await db.batch(statements);
    if (!result[input.idempotencyKey ? 1 : 0]?.meta.changes) {
      throw new ApiError(409, "RETURN_RESERVATION_CONFLICT", "The return was already reviewed or its reserved funds changed.");
    }

    const empUserId = transfer.from_employee_id
      ? await getEmployeeUserId(db, transfer.from_employee_id)
      : null;
    if (empUserId && empUserId !== user.id) {
      await createNotification(db, {
        userId: empUserId,
        projectId: transfer.project_id,
        type: "FUND_RETURN_REJECTED",
        title: "Fund Return Rejected",
        message: `Your fund return of ${formatCurrencyInr(amount)} (Ref: ${transfer.reference}) was rejected. Reason: ${reason}`,
        targetPath: "/employee-money-management",
        dedupeKey: `ret_rej_${transferId}`,
      });
    }

    return {
      id: transferId,
      status: "REJECTED" as const,
      amountPaise: amount,
    };
  }

  const confirmReason = input.reason?.trim() || "Receipt confirmed by administrator";
  statements.push(
    db
      .prepare(
        `UPDATE fund_transfers
         SET status = 'CONFIRMED', decided_by = ?, decided_at = CURRENT_TIMESTAMP, decision_reason = ?
         WHERE id = ? AND status = 'PENDING_RECEIPT'
           AND EXISTS (SELECT 1 FROM financial_accounts WHERE id = ? AND reserved_paise >= ?)`,
      )
      .bind(user.id, confirmReason, transferId, transfer.from_account_id, amount),
    db
      .prepare(
        `UPDATE financial_accounts
         SET reserved_paise = reserved_paise - ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND reserved_paise >= ?
           AND EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
      )
      .bind(amount, transfer.from_account_id, amount, transferId),
    db
      .prepare(
        `UPDATE financial_accounts
         SET available_paise = available_paise + ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?
           AND EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
      )
      .bind(amount, transfer.to_account_id, transferId),
    db
      .prepare(
        `INSERT INTO ledger_entries (
           id, project_id, account_id, transaction_type, direction,
           amount_paise, reference_type, reference_id, description, created_by
         )
         SELECT ?, ?, ?, 'INTERNAL_TRANSFER', 'DEBIT', ?, 'FUND_TRANSFER', ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
      )
      .bind(
        crypto.randomUUID(),
        transfer.project_id,
        transfer.from_account_id,
        amount,
        transferId,
        `Fund return to company (${transfer.reference})`,
        user.id,
        transferId,
      ),
    db
      .prepare(
        `INSERT INTO ledger_entries (
           id, project_id, account_id, transaction_type, direction,
           amount_paise, reference_type, reference_id, description, created_by
         )
         SELECT ?, ?, ?, 'INTERNAL_TRANSFER', 'CREDIT', ?, 'FUND_TRANSFER', ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
      )
      .bind(
        crypto.randomUUID(),
        transfer.project_id,
        transfer.to_account_id,
        amount,
        transferId,
        `Fund return from employee (${transfer.reference})`,
        user.id,
        transferId,
      ),
    db
      .prepare(
        `INSERT INTO activity_logs (
           id, project_id, actor_id, action_type, target_type, target_id, notes
         )
         SELECT ?, ?, ?, 'FUND_RETURN_CONFIRMED', 'FUND_TRANSFER', ?, ?
         WHERE EXISTS (SELECT 1 FROM fund_transfers WHERE id = ? AND status = 'CONFIRMED')`,
      )
      .bind(
        crypto.randomUUID(),
        transfer.project_id,
        user.id,
        transferId,
        `Confirmed return of ${formatCurrencyInr(amount)} (${transfer.reference})`,
        transferId,
      ),
  );

  const result = await db.batch(statements);
  if (!result[input.idempotencyKey ? 1 : 0]?.meta.changes) {
    throw new ApiError(409, "RETURN_RESERVATION_CONFLICT", "The return was already reviewed or its reserved funds changed.");
  }

  const empUserId = transfer.from_employee_id
    ? await getEmployeeUserId(db, transfer.from_employee_id)
    : null;
  if (empUserId && empUserId !== user.id) {
    await createNotification(db, {
      userId: empUserId,
      projectId: transfer.project_id,
      type: "FUND_RETURN_CONFIRMED",
      title: "Fund Return Confirmed",
      message: `Your return of ${formatCurrencyInr(amount)} (Ref: ${transfer.reference}) was confirmed by ${user.displayName}.`,
      targetPath: "/employee-money-management",
      dedupeKey: `ret_conf_${transferId}`,
    });
  }

  return {
    id: transferId,
    status: "CONFIRMED" as const,
    amountPaise: amount,
  };
}

export async function queryEmployeePurchases(
  db: D1Database,
  options: {
    employeeId?: string | null;
    projectId?: string | null;
    vendorId?: string | null;
    fromDate?: string | null;
    toDate?: string | null;
    status?: string | null;
    purchasesOnly?: boolean;
  },
): Promise<EmployeeMaterialPurchaseRecord[]> {
  const hasItems = await hasPurchaseItemsTable(db);
  const hasExpType = await hasExpensesColumn(db, "expense_type");
  const hasPayType = await hasExpensesColumn(db, "payment_type");
  const hasPayMethod = await hasExpensesColumn(db, "payment_method");
  const hasNotes = await hasExpensesColumn(db, "notes");
  const hasExpenseTypeId = await hasExpensesColumn(db, "expense_type_id");

  const expTypeExpr = hasExpType
    ? "COALESCE(e.expense_type, CASE WHEN e.category = 'MATERIAL' THEN 'MATERIAL' ELSE 'OTHER' END) AS expenseType"
    : "CASE WHEN e.category = 'MATERIAL' THEN 'MATERIAL' ELSE 'OTHER' END AS expenseType";
  const payTypeExpr = hasPayType
    ? "COALESCE(e.payment_type, 'EXPENSE') AS paymentType"
    : "'EXPENSE' AS paymentType";
  const payMethodExpr = hasPayMethod
    ? "COALESCE(e.payment_method, 'CASH') AS paymentMethod"
    : "'CASH' AS paymentMethod";
  const notesExpr = hasNotes
    ? "COALESCE(e.notes, '') AS notes"
    : "'' AS notes";
  const expTypeIdExpr = hasExpenseTypeId
    ? "e.expense_type_id AS expenseTypeId,"
    : "NULL AS expenseTypeId,";
  const expTypeNameExpr = hasExpenseTypeId
    ? "COALESCE(et.name, e.category, '') AS expenseTypeName,"
    : "COALESCE(e.category, '') AS expenseTypeName,";
  const expTypeJoin = hasExpenseTypeId
    ? "LEFT JOIN expense_types et ON et.id = e.expense_type_id"
    : "";
  const purchaseMetadata = options.purchasesOnly
    ? `vt.name AS vendorTypeName,
       (SELECT GROUP_CONCAT(DISTINCT vp.payment_mode) FROM vendor_payments vp WHERE vp.expense_id = e.id) AS linkedPaymentMethods,
       (SELECT COALESCE(SUM(vp.amount_paise), 0) FROM vendor_payments vp WHERE vp.expense_id = e.id) AS linkedPaidPaise,`
    : "";
  const vendorTypeJoin = options.purchasesOnly
    ? `LEFT JOIN vendor_types vt ON vt.id = COALESCE(v.vendor_type_id,
       (SELECT id FROM vendor_types WHERE code = TRIM(v.vendor_type) COLLATE NOCASE),
       (SELECT id FROM vendor_types WHERE TRIM(name) = TRIM(v.vendor_type) COLLATE NOCASE ORDER BY id LIMIT 1))`
    : "";
  const paidAmount = options.purchasesOnly ? vendorBillPaidPaise : "e.amount_paid_paise";
  const outstandingAmount = options.purchasesOnly ? `MAX(e.amount_paise - (${paidAmount}), 0)` : "e.amount_paise - e.amount_paid_paise";

  let sql = `
    SELECT
      e.id,
      COALESCE(e.project_id, '') AS projectId,
      COALESCE(p.name, 'Company-wide') AS projectName,
      COALESCE(p.project_code, 'GENERAL') AS projectCode,
      COALESCE(e.account_id, '') AS accountId,
      COALESCE(e.vendor_id, '') AS vendorId,
      COALESCE(v.name, e.payee_name, ${options.purchasesOnly ? "''" : "'Payee'"}) AS vendorName,
      COALESCE(v.vendor_type, '') AS vendorType,
      ${purchaseMetadata}
      fa.holder_employee_id AS employeeId,
      COALESCE(emp.full_name, u.display_name, 'Employee') AS employeeName,
      e.expense_date AS purchaseDate,
      e.description,
      e.amount_paise AS totalAmountPaise,
      ${paidAmount} AS amountPaidPaise,
      (${outstandingAmount}) AS outstandingPaise,
      e.payment_status AS paymentStatus,
      e.reference,
      e.receipt_r2_key AS receiptR2Key,
      e.receipt_file_name AS receiptFileName,
      e.created_at AS createdAt,
      e.category,
      COALESCE(e.payee_name, v.name, '') AS payeeName,
      ${expTypeIdExpr}
      ${expTypeNameExpr}
      ${expTypeExpr},
      ${payTypeExpr},
      ${payMethodExpr},
      ${notesExpr}
    FROM expenses e
    LEFT JOIN financial_accounts fa ON fa.id = e.account_id
    LEFT JOIN projects p ON p.id = e.project_id
    LEFT JOIN vendors v ON v.id = e.vendor_id
    ${vendorTypeJoin}
    ${expTypeJoin}
    LEFT JOIN employees emp ON emp.id = fa.holder_employee_id
    LEFT JOIN users u ON u.id = e.created_by
    WHERE (fa.id IS NULL OR fa.holder_type IN ('EMPLOYEE', 'COMPANY'))
      AND (e.settlement_type = 'SITE_FUNDS' OR e.settlement_type IS NULL
        ${options.purchasesOnly ? "OR e.settlement_type = 'UNPAID_VENDOR'" : hasItems ? `OR (e.settlement_type = 'UNPAID_VENDOR' AND EXISTS (
          SELECT 1 FROM employee_purchase_items item WHERE item.expense_id = e.id
        ))` : ""})
      AND e.corrected_by_id IS NULL
  `;
  const params: unknown[] = [];

  if (options.purchasesOnly) {
    // Older expense writers inherit the MATERIAL column default even for non-purchase expenses.
    sql += ` AND ${vendorPurchaseBillPredicate(hasPayType, hasExpenseTypeId, hasItems)}`;
  }
  if (options.employeeId) {
    sql += " AND (fa.holder_employee_id = ? OR emp.id = ? OR (e.settlement_type = 'UNPAID_VENDOR' AND e.created_by = (SELECT user_id FROM employees WHERE id = ?)))";
    params.push(options.employeeId, options.employeeId, options.employeeId);
  }
  if (options.projectId) {
    sql += " AND e.project_id = ?";
    params.push(options.projectId);
  }
  if (options.vendorId) {
    sql += " AND e.vendor_id = ?";
    params.push(options.vendorId);
  }
  if (options.fromDate) {
    sql += " AND e.expense_date >= ?";
    params.push(options.fromDate);
  }
  if (options.toDate) {
    sql += " AND e.expense_date <= ?";
    params.push(options.toDate);
  }
  if (options.status && options.status !== "ALL") {
    sql += " AND e.payment_status = ?";
    params.push(options.status);
  }

  const expenseScope = sql;
  sql += " ORDER BY e.expense_date DESC, e.created_at DESC";
  if (!options.purchasesOnly) sql += " LIMIT 100";
  const rows = await db.prepare(sql).bind(...params).all<any>();
  const expensesList = rows.results ?? [];
  if (expensesList.length === 0) return [];

  const itemsByExpense = new Map<string, EmployeePurchaseItemDetail[]>();
  if (hasItems) {
    let hasMaterialIdCol = false;
    try {
      const cols = await db.prepare("PRAGMA table_info(employee_purchase_items)").all<{ name: string }>();
      hasMaterialIdCol = Boolean(cols.results?.some((c) => c.name === "material_id"));
    } catch {
      hasMaterialIdCol = false;
    }

    const ids = expensesList.map((r) => String(r.id));
    const itemScope = options.purchasesOnly ? `SELECT id FROM (${expenseScope})` : ids.map(() => "?").join(",");
    const matIdSelect = hasMaterialIdCol ? "material_id AS materialId," : "NULL AS materialId,";
    const itemRows = await db
      .prepare(
        `SELECT id, expense_id AS expenseId, ${matIdSelect} material_name AS materialName,
                quantity, unit, unit_price_paise AS unitPricePaise, total_paise AS totalPaise
         FROM employee_purchase_items
         WHERE expense_id IN (${itemScope})
         ORDER BY created_at ASC`,
      )
      .bind(...(options.purchasesOnly ? params : ids))
      .all<any>();

    for (const item of itemRows.results ?? []) {
      const expId = String(item.expenseId);
      if (!itemsByExpense.has(expId)) itemsByExpense.set(expId, []);
      itemsByExpense.get(expId)!.push({
        id: String(item.id),
        materialId: item.materialId ? String(item.materialId) : null,
        materialName: String(item.materialName),
        quantity: Number(item.quantity),
        unit: String(item.unit),
        unitPricePaise: Number(item.unitPricePaise),
        totalPaise: Number(item.totalPaise),
      });
    }
  }

  return expensesList.map((r) => ({
    id: String(r.id),
    projectId: String(r.projectId || ""),
    projectName: String(r.projectName || "Company-wide"),
    projectCode: String(r.projectCode || "GENERAL"),
    accountId: String(r.accountId || ""),
    vendorId: String(r.vendorId || ""),
    vendorName: String(r.vendorName || (options.purchasesOnly ? "" : "Payee")),
    vendorType: String(r.vendorType || ""),
    ...(options.purchasesOnly && {
      vendorTypeName: r.vendorTypeName ?? null,
      paymentMethods: [...new Set([
        // The purchase's paid amount includes any upfront payment and all linked settlements.
        ...(Number(r.amountPaidPaise) > Number(r.linkedPaidPaise) && r.paymentMethod ? [String(r.paymentMethod)] : []),
        ...(r.linkedPaymentMethods ? String(r.linkedPaymentMethods).split(",") : []),
      ])],
    }),
    employeeId: r.employeeId ? String(r.employeeId) : null,
    employeeName: String(r.employeeName || "Employee"),
    purchaseDate: String(r.purchaseDate || ""),
    description: String(r.description || ""),
    totalAmountPaise: Number(r.totalAmountPaise || 0),
    amountPaidPaise: Number(r.amountPaidPaise || 0),
    outstandingPaise: Number(r.outstandingPaise || 0),
    paymentStatus: String(r.paymentStatus || "PAID"),
    reference: String(r.reference || ""),
    receiptR2Key: r.receiptR2Key ? String(r.receiptR2Key) : null,
    receiptFileName: r.receiptFileName ? String(r.receiptFileName) : null,
    items: itemsByExpense.get(String(r.id)) ?? [],
    createdAt: String(r.createdAt || ""),
    expenseType: (r.expenseType || (r.category === "MATERIAL" ? "MATERIAL" : "OTHER")) as "MATERIAL" | "OTHER",
    category: String(r.category || ""),
    paymentType: (r.paymentType || "EXPENSE") as "EXPENSE" | "ADVANCE_GIVEN" | "OTHER_MOVEMENT",
    paymentMethod: String(r.paymentMethod || "CASH"),
    payeeName: String(r.payeeName || r.vendorName || ""),
    notes: String(r.notes || ""),
    expenseTypeId: r.expenseTypeId ? String(r.expenseTypeId) : null,
    expenseTypeName: String(r.expenseTypeName || r.category || ""),
  }));
}

export async function queryEmployeeFundReturns(
  db: D1Database,
  options: {
    employeeId?: string | null;
    projectId?: string | null;
  },
): Promise<EmployeeFundReturnRecord[]> {
  let sql = `
    SELECT
      ft.id,
      ft.project_id AS projectId,
      p.name AS projectName,
      p.project_code AS projectCode,
      ft.from_account_id AS fromAccountId,
      ft.to_account_id AS toAccountId,
      fa_from.holder_employee_id AS employeeId,
      COALESCE(emp.full_name, u_init.display_name, 'Employee') AS employeeName,
      ft.amount_paise AS amountPaise,
      ft.transfer_date AS transferDate,
      ft.payment_mode AS paymentMode,
      ft.reference,
      ft.notes,
      ft.status,
      ft.decided_by AS decidedBy,
      u_dec.display_name AS deciderName,
      ft.decided_at AS decidedAt,
      ft.decision_reason AS decisionReason,
      ft.created_at AS createdAt
    FROM fund_transfers ft
    JOIN financial_accounts fa_from ON fa_from.id = ft.from_account_id
    JOIN financial_accounts fa_to ON fa_to.id = ft.to_account_id
    LEFT JOIN projects p ON p.id = ft.project_id
    LEFT JOIN employees emp ON emp.id = fa_from.holder_employee_id
    LEFT JOIN users u_init ON u_init.id = ft.initiated_by
    LEFT JOIN users u_dec ON u_dec.id = ft.decided_by
    WHERE fa_from.holder_type = 'EMPLOYEE'
      AND fa_to.holder_type = 'COMPANY'
  `;
  const params: unknown[] = [];

  if (options.employeeId) {
    sql += " AND fa_from.holder_employee_id = ?";
    params.push(options.employeeId);
  }
  if (options.projectId) {
    sql += " AND ft.project_id = ?";
    params.push(options.projectId);
  }

  sql += " ORDER BY ft.created_at DESC LIMIT 100";
  const rows = await db.prepare(sql).bind(...params).all<any>();

  return (rows.results ?? []).map((r) => ({
    id: String(r.id),
    projectId: String(r.projectId ?? ""),
    projectName: String(r.projectName || ""),
    projectCode: String(r.projectCode || ""),
    fromAccountId: String(r.fromAccountId),
    toAccountId: String(r.toAccountId),
    employeeId: r.employeeId ? String(r.employeeId) : null,
    employeeName: String(r.employeeName || "Employee"),
    amountPaise: Number(r.amountPaise || 0),
    transferDate: String(r.transferDate || ""),
    paymentMode: String(r.paymentMode || ""),
    reference: String(r.reference || ""),
    notes: String(r.notes || ""),
    status: r.status,
    decidedBy: r.decidedBy ? String(r.decidedBy) : null,
    deciderName: r.deciderName ? String(r.deciderName) : null,
    decidedAt: r.decidedAt ? String(r.decidedAt) : null,
    decisionReason: r.decisionReason ? String(r.decisionReason) : null,
    createdAt: String(r.createdAt || ""),
  }));
}

export async function queryEmployeeUnifiedTransactions(
  db: D1Database,
  options: {
    employeeId?: string | null;
    projectId?: string | null;
    projectIds?: string[] | null;
  },
): Promise<EmployeeUnifiedTransactionRecord[]> {
  const empFilterIn = options.employeeId
    ? "AND fa_to.holder_employee_id = ?"
    : "";
  const projFilterIn = options.projectId ? "AND ft.project_id = ?" : "";
  const paramsIn: unknown[] = [];
  if (options.employeeId) paramsIn.push(options.employeeId);
  if (options.projectId) paramsIn.push(options.projectId);
  const labourProjectFilter = options.projectId
    ? "AND lp.project_id = ?"
    : options.projectIds?.length
      ? `AND lp.project_id IN (${options.projectIds.map(() => "?").join(",")})`
      : "";
  const labourParams = options.projectId
    ? [options.projectId]
    : options.projectIds ?? [];

  const [transfersIn, purchases, returns, labourPayments] = await Promise.all([
    db
      .prepare(
        `SELECT
           ft.id,
           ft.project_id AS projectId,
           p.name AS projectName,
           p.project_code AS projectCode,
           ft.amount_paise AS amountPaise,
           ft.transfer_date AS transferDate,
           ft.created_at AS createdAt,
           ft.reference,
           ft.notes,
           ft.status,
           COALESCE(emp.full_name, u_dec.display_name, 'Employee') AS actorName
         FROM fund_transfers ft
         JOIN financial_accounts fa_to ON fa_to.id = ft.to_account_id
         LEFT JOIN projects p ON p.id = ft.project_id
         LEFT JOIN employees emp ON emp.id = fa_to.holder_employee_id
         LEFT JOIN users u_dec ON u_dec.id = ft.decided_by
         WHERE fa_to.holder_type = 'EMPLOYEE'
           AND ft.status = 'CONFIRMED'
           ${empFilterIn}
           ${projFilterIn}
         ORDER BY ft.created_at DESC
         LIMIT 100`,
      )
      .bind(...paramsIn)
      .all<any>(),

    queryEmployeePurchases(db, {
      employeeId: options.employeeId,
      projectId: options.projectId,
    }),

    queryEmployeeFundReturns(db, {
      employeeId: options.employeeId,
      projectId: options.projectId,
    }),
    db.prepare(`
      SELECT lp.id, lp.project_id AS projectId, p.name AS projectName, p.project_code AS projectCode,
        lp.amount_paise AS amountPaise, lp.payment_date AS paymentDate, lp.created_at AS createdAt,
        lp.reference, lp.notes, lp.payment_mode AS paymentMode, l.name AS labourName
      FROM labour_payments lp
      JOIN projects p ON p.id = lp.project_id
      LEFT JOIN labours l ON l.id = lp.labour_id
      WHERE 1=1 ${labourProjectFilter}
      ORDER BY lp.payment_date DESC, lp.created_at DESC
      LIMIT 100
    `).bind(...labourParams).all<any>(),
  ]);

  const txns: EmployeeUnifiedTransactionRecord[] = [
    ...(transfersIn.results ?? []).map((t) => ({
      id: `in_${t.id}`,
      type: "FUNDS_RECEIVED" as const,
      signedAmountPaise: Number(t.amountPaise || 0),
      amountPaise: Number(t.amountPaise || 0),
      projectId: String(t.projectId),
      projectName: String(t.projectName || ""),
      projectCode: String(t.projectCode || ""),
      timestamp: String(t.createdAt || t.transferDate || ""),
      actorName: String(t.actorName || "Employee"),
      referenceId: String(t.reference || t.id),
      counterparty: "Company Funds",
      description: String(t.notes || "Funds received from company"),
      status: String(t.status || "CONFIRMED"),
      receiptAvailable: false,
    })),

    ...purchases.map((p) => ({
      id: `pur_${p.id}`,
      type: (p.expenseType === "OTHER" ? "OTHER_EXPENSE" : "MATERIAL_PURCHASE") as any,
      signedAmountPaise: -Math.abs(p.totalAmountPaise),
      amountPaise: p.totalAmountPaise,
      projectId: p.projectId,
      projectName: p.projectName,
      projectCode: p.projectCode,
      timestamp: p.createdAt || p.purchaseDate,
      actorName: p.employeeName,
      referenceId: p.reference || p.id,
      counterparty: p.payeeName || p.vendorName,
      description: p.description,
      status: p.paymentStatus,
      receiptAvailable: Boolean(p.receiptR2Key),
      expenseId: p.id,
      receiptFileName: p.receiptFileName,
      paymentType: p.paymentType || "EXPENSE",
    })),

    ...(labourPayments.results ?? []).map((p) => ({
      id: `lab_${p.id}`,
      type: "LABOUR_PAYMENT" as const,
      signedAmountPaise: -Math.abs(Number(p.amountPaise || 0)),
      amountPaise: Number(p.amountPaise || 0),
      projectId: String(p.projectId),
      projectName: String(p.projectName || ""),
      projectCode: String(p.projectCode || ""),
      timestamp: String(p.createdAt || p.paymentDate || ""),
      actorName: String(p.labourName || "Labour payment"),
      referenceId: String(p.reference || p.id),
      counterparty: String(p.labourName || "Labour"),
      description: String(p.notes || "Labour wage payment"),
      status: "PAID",
      receiptAvailable: false,
      paymentType: "EXPENSE" as const,
    })),

    ...returns.map((r) => ({
      id: `ret_${r.id}`,
      type: "FUNDS_RETURNED" as const,
      signedAmountPaise: -Math.abs(r.amountPaise),
      amountPaise: r.amountPaise,
      projectId: r.projectId,
      projectName: r.projectName,
      projectCode: r.projectCode,
      timestamp: r.createdAt || r.transferDate,
      actorName: r.employeeName,
      referenceId: r.reference || r.id,
      counterparty: "Company Account",
      description: r.notes || "Fund return to company",
      status: r.status,
      receiptAvailable: false,
    })),
  ];

  txns.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return txns;
}

export async function updateExpenseDetails(
  db: D1Database,
  user: AuthUser,
  expenseId: string,
  input: {
    description?: string;
    notes?: string;
    payeeName?: string;
    category?: string;
    paymentMethod?: string;
  },
) {
  const isAdmin = isAdministrativeRole(user.role);
  const existing = await db
    .prepare("SELECT id, created_by FROM expenses WHERE id = ?")
    .bind(expenseId)
    .first<{ id: string; created_by: string }>();

  if (!existing) {
    throw new ApiError(404, "NOT_FOUND", "Expense record not found");
  }

  if (!isAdmin && existing.created_by !== user.id) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to edit this expense");
  }

  const [hasExpenseType, hasItems, hasExpenseTypeId] = await Promise.all([
    hasExpensesColumn(db, "expense_type"),
    hasPurchaseItemsTable(db),
    hasExpensesColumn(db, "expense_type_id"),
  ]);
  const paidPurchase = `(COALESCE(amount_paid_paise, 0) > 0 OR COALESCE(payment_status, '') IN ('PARTIALLY_PAID', 'PAID'))
    AND (COALESCE(UPPER(category), '') IN ('MATERIAL', 'MATERIALS')
      ${hasExpenseType ? "OR COALESCE(expense_type, '') = 'MATERIAL'" : ""}
      ${hasExpenseTypeId ? "OR EXISTS (SELECT 1 FROM expense_types WHERE id = expenses.expense_type_id AND UPPER(code) IN ('MATERIAL', 'MATERIALS'))" : ""}
      ${hasItems ? "OR EXISTS (SELECT 1 FROM employee_purchase_items WHERE expense_id = expenses.id)" : ""})`;
  const rejectPaidPurchase = () => {
    throw new ApiError(409, "PURCHASE_PAYMENT_LOCKED", "This purchase cannot be edited after a payment has been recorded.");
  };
  const isPaidPurchase = () => db.prepare(`SELECT 1 FROM expenses WHERE id = ? AND ${paidPurchase}`).bind(expenseId).first();
  if (await isPaidPurchase()) rejectPaidPurchase();

  const linkedPurchase = input.category === undefined ? null : vendorPurchaseBillPredicate(
    await hasExpensesColumn(db, "payment_type"), hasExpenseTypeId, hasItems,
  );
  const isLinkedPurchase = () => linkedPurchase && db.prepare(`SELECT 1 FROM expenses e WHERE e.id = ? AND ${linkedPurchase}`).bind(expenseId).first();
  const rejectPurchaseCategoryChange = () => {
    throw new ApiError(409, "PURCHASE_CATEGORY_LOCKED", "A linked purchase must keep its operational expense category.");
  };
  if (await isLinkedPurchase()) rejectPurchaseCategoryChange();

  const updates: string[] = [];
  const params: unknown[] = [];

  if (input.description !== undefined) {
    updates.push("description = ?");
    params.push(input.description.trim());
  }
  if (input.notes !== undefined && (await hasExpensesColumn(db, "notes"))) {
    updates.push("notes = ?");
    params.push(input.notes.trim());
  }
  if (input.payeeName !== undefined) {
    updates.push("payee_name = ?");
    params.push(input.payeeName.trim());
  }
  if (input.category !== undefined) {
    const category = input.category.trim();
    const type = hasExpenseTypeId ? await db.prepare(`SELECT id,name,code FROM expense_types
      WHERE is_active=1 AND (lower(name)=lower(?) OR lower(code)=lower(?)) ORDER BY (lower(name)=lower(?)) DESC,id LIMIT 1`)
      .bind(category, category, category).first<{ id: string; name: string; code: string }>() : null;
    if ([category, type?.name, type?.code].some(isOperationalExpenseCategory)) {
      throw new ApiError(422, "OPERATIONAL_EXPENSE_CATEGORY", manualExpenseCategoryMessage);
    }
    updates.push("category = ?");
    params.push(category);
    if (hasExpenseTypeId) {
      updates.push("expense_type_id = ?");
      params.push(type?.id ?? null);
    }
  }
  if (input.paymentMethod !== undefined && (await hasExpensesColumn(db, "payment_method"))) {
    updates.push("payment_method = ?");
    params.push(input.paymentMethod);
  }

  if (updates.length > 0) {
    params.push(expenseId);
    const purchaseCategoryGuard = linkedPurchase ? `AND NOT EXISTS (SELECT 1 FROM expenses e WHERE e.id = expenses.id AND ${linkedPurchase})` : "";
    const result = await db.prepare(`UPDATE expenses SET ${updates.join(", ")} WHERE id = ? AND NOT (${paidPurchase}) ${purchaseCategoryGuard}`).bind(...params).run();
    if (result.meta.changes === 0) {
      if (await isPaidPurchase()) rejectPaidPurchase();
      if (await isLinkedPurchase()) rejectPurchaseCategoryChange();
    }
  }

  return { success: true, id: expenseId };
}

export async function deleteExpenseRecord(
  db: D1Database,
  user: AuthUser,
  expenseId: string,
) {
  const isAdmin = isAdministrativeRole(user.role);
  const existing = await db
    .prepare("SELECT id, project_id, account_id, amount_paise, payment_status, settlement_type, corrected_by_id, created_by FROM expenses WHERE id = ?")
    .bind(expenseId)
    .first<{
      id: string;
      project_id: string | null;
      account_id: string | null;
      amount_paise: number;
      payment_status: string;
      settlement_type: string;
      corrected_by_id: string | null;
      created_by: string;
    }>();

  if (!existing) {
    throw new ApiError(404, "NOT_FOUND", "Expense record not found");
  }

  if (!isAdmin && existing.created_by !== user.id) {
    throw new ApiError(403, "FORBIDDEN", "You do not have permission to delete this expense");
  }

  if (existing.payment_status === "PARTIALLY_PAID" ||
      (existing.settlement_type === "UNPAID_VENDOR" && existing.payment_status === "PAID")) {
    throw new ApiError(409, "CANNOT_DELETE_FINANCIAL_RECORD", "A purchase with vendor payments cannot be deleted");
  }
  if (existing.payment_status === "PAID") {
    if (existing.corrected_by_id) {
      throw new ApiError(409, "ALREADY_REVERSED", "This expense has already been reversed");
    }
    if (isAdmin) {
      const debitRows = await db.prepare(
        `SELECT le.account_id AS accountId, le.project_id AS projectId, le.amount_paise AS amountPaise
         FROM ledger_entries le
         WHERE le.direction = 'DEBIT' AND (
           (le.reference_type = 'EXPENSE' AND le.reference_id = ?) OR
           (le.reference_type = 'VENDOR_PAYMENT' AND le.reference_id IN (
             SELECT id FROM vendor_payments WHERE expense_id = ?
           ))
         )`,
      ).bind(expenseId, expenseId).all<{ accountId: string; projectId: string | null; amountPaise: number }>();
      const rows = debitRows.results ?? [];
      if (rows.length === 0 && existing.account_id) {
        rows.push({ accountId: existing.account_id, projectId: existing.project_id, amountPaise: existing.amount_paise });
      }
      if (rows.length > 0) {
        const byAccount = new Map<string, { projectId: string | null; amountPaise: number }>();
        for (const row of rows) {
          const accountId = await currentEmployeeFundingAccount(db,row.accountId);
          const current = byAccount.get(accountId) ?? { projectId: row.projectId, amountPaise: 0 };
          current.amountPaise += Number(row.amountPaise);
          byAccount.set(accountId, current);
        }
        const reversalId = crypto.randomUUID();
        const statements: D1PreparedStatement[] = [
          db.prepare("UPDATE expenses SET corrected_by_id = ? WHERE id = ? AND corrected_by_id IS NULL")
            .bind(reversalId, expenseId),
        ];
        for (const [accountId, row] of byAccount) {
          statements.push(
            db.prepare("UPDATE financial_accounts SET available_paise = available_paise + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND EXISTS (SELECT 1 FROM expenses WHERE id = ? AND corrected_by_id = ?)")
              .bind(row.amountPaise, accountId, expenseId, reversalId),
            db.prepare(
              `INSERT INTO ledger_entries (
                id, project_id, account_id, transaction_type, direction,
                amount_paise, reference_type, reference_id, description, created_by
              ) VALUES (?, ?, ?, 'EXPENSE_REVERSAL', 'CREDIT', CASE WHEN changes() = 1 THEN ? END, 'EXPENSE', ?, 'Expense reversed', ?)`,
            ).bind(crypto.randomUUID(), row.projectId, accountId, row.amountPaise, expenseId, user.id),
          );
        }
        try {
          await db.batch(statements);
        } catch (error) {
          if (String(error).includes("ledger_entries.amount_paise")) {
            throw new ApiError(409, "ALREADY_REVERSED", "The expense was already reversed or the funding account changed.");
          }
          throw error;
        }
        return { success: true, reversed: true, id: expenseId };
      }
    }
    throw new ApiError(
      400,
      "CANNOT_DELETE_FINANCIAL_RECORD",
      "Approved or paid expenses cannot be deleted. Completed financial transactions must be preserved.",
    );
  }

  // Unpaid expense: delete cascade
  await db.batch([
    db.prepare("DELETE FROM employee_purchase_items WHERE expense_id = ?").bind(expenseId),
    db.prepare("DELETE FROM expenses WHERE id = ?").bind(expenseId),
  ]);

  return { success: true, deleted: true, id: expenseId };
}

