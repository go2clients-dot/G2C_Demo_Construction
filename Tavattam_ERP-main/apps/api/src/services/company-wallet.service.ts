import { formatCurrencyInr, getKolkataTodayIso } from "@tavattam/shared";
import { z } from "zod";
import { sha256 } from "../lib/crypto";
import { ApiError } from "../lib/http";
import { hasCommonEmployeeWallets } from "./employee-wallet.service";
import type { AuthUser, Env } from "../types";

export const companyWalletAccountId = "company-funds";
export const companyWalletAccountFilter = "id = ? AND project_id IS NULL AND holder_type = 'COMPANY' AND holder_employee_id IS NULL";

export function usesCommonCompanyWallet(env: Pick<Env, "COMPANY_WALLET_CUTOVER_ENABLED">) {
  return env.COMPANY_WALLET_CUTOVER_ENABLED === "true";
}

// The legacy flag remains in use by historical payroll workflows.
export async function operationalWalletMode(db: D1Database, env: Pick<Env, "COMPANY_WALLET_CUTOVER_ENABLED">, user: Pick<AuthUser, "role">) {
  const canonical = await hasCommonEmployeeWallets(db);
  const company = canonical ? user.role === "OWNER" : usesCompanyWalletForSpending(env, user);
  return { canonical, company, common: canonical || usesCommonCompanyWallet(env) };
}

export function requireOperationalWalletActor(user: Pick<AuthUser, "role">, canonical: boolean) {
  if (canonical && user.role === "SUPER_ADMIN") {
    throw new ApiError(403, "OPERATIONAL_WALLET_FORBIDDEN", "The Owner controls the Company Wallet. Super Admin access is for support and administration.");
  }
}

type CompanyWalletAccount = { id: string; availablePaise: number; reservedPaise: number };

/**
 * Restore the canonical zero-balance wallet only when it is absent.
 *
 * The account is created by the historical wallet migration, but a data reset
 * can remove all financial accounts. This insert is deliberately idempotent:
 * it never updates an existing balance, reservation, or transaction history.
 */
export async function ensureCompanyWallet(db: D1Database) {
  // Legacy project-scoped installations do not support a global account.
  // The consolidation table is the existing marker for the common-wallet
  // schema and keeps those installations on their established path.
  if (!await hasCommonEmployeeWallets(db)) return;
  await db.prepare(`INSERT INTO financial_accounts
      (id, project_id, holder_type, holder_employee_id, name, available_paise, reserved_paise)
    VALUES (?, NULL, 'COMPANY', NULL, 'Company Wallet', 0, 0)
    ON CONFLICT DO NOTHING`).bind(companyWalletAccountId).run();
}

export async function readCompanyWallet(db: D1Database) {
  await ensureCompanyWallet(db);
  return db.prepare(`SELECT id, available_paise AS availablePaise, reserved_paise AS reservedPaise
    FROM financial_accounts WHERE ${companyWalletAccountFilter}`)
    .bind(companyWalletAccountId).first<CompanyWalletAccount>();
}

export async function requireCompanyWallet(db: D1Database) {
  const account = await readCompanyWallet(db);
  if (!account) throw new ApiError(409, "COMPANY_WALLET_UNAVAILABLE", "The Company Wallet account is unavailable.");
  return account;
}

export function usesCompanyWalletForSpending(
  env: Pick<Env, "COMPANY_WALLET_CUTOVER_ENABLED">,
  user: Pick<AuthUser, "role">,
) {
  return usesCommonCompanyWallet(env) && (user.role === "ADMIN" || user.role === "SUPER_ADMIN" || user.role === "OWNER");
}

export async function requireCompanyWalletFunds(db: D1Database, amountPaise: number) {
  const account = await requireCompanyWallet(db);
  if (account.availablePaise < amountPaise) {
    throw new ApiError(409, "INSUFFICIENT_FUNDS", "The Company Wallet has insufficient available funds.");
  }
  return account;
}

export async function getCompanyWalletBalance(db: D1Database) {
  const account = await readCompanyWallet(db);
  const availableBalancePaise = account?.availablePaise ?? 0;
  return { availableBalancePaise, reservedBalancePaise: account?.reservedPaise ?? 0,
    formatted: formatCurrencyInr(availableBalancePaise), accountAvailable: account !== null };
}

export function canFundCompanyWallet(user: AuthUser) {
  return (user.role === "OWNER" &&
    user.modules.includes("money_management") && user.permissions.includes("payments.approve"));
}

export const companyWalletFundingSchema = z.strictObject({
  amountPaise: z.number().int().min(1).max(100_000_000_000),
  fundingDate: z.iso.date().refine((value) => value >= "2000-01-01" && value <= getKolkataTodayIso(),
    "Enter a valid funding date through today."),
  sourceType: z.enum(["OWN_FUNDS", "CLIENT_PAYMENT"]).optional(),
  sourceName: z.string().trim().max(160).optional(),
  clientId: z.string().trim().min(1).optional(),
  projectId: z.string().trim().min(1).optional(),
  // Legacy clients may still send these fields; new funding records do not need them.
  paymentMethod: z.enum(["BANK_TRANSFER", "UPI", "CASH", "CHEQUE"]).optional(),
  fundingSource: z.string().trim().min(1, "Enter a funding source.").max(160).optional(),
  reference: z.string().trim().max(160).optional(),
  documentReference: z.string().trim().max(300).optional(),
  idempotencyKey: z.uuid(),
}).superRefine((input, ctx) => {
  const sourceType = input.sourceType ?? "OWN_FUNDS";
  if (sourceType === "OWN_FUNDS" && !(input.sourceName?.trim() || input.fundingSource?.trim())) {
    ctx.addIssue({ code: "custom", path: ["sourceName"], message: "Enter a source name." });
  }
  if (sourceType === "CLIENT_PAYMENT" && (!input.clientId || !input.projectId)) {
    ctx.addIssue({ code: "custom", path: ["clientId"], message: "Select a client and project." });
  }
});

type FundingInput = z.infer<typeof companyWalletFundingSchema>;
type FundingResult = { id: string; replayed: boolean };
type ClientFundingResult = FundingResult & { clientName: string; projectName: string };
const fundingOperation = "COMPANY_WALLET_FUNDING";
const unclaimedFunding = "NOT EXISTS (SELECT 1 FROM idempotency_records WHERE key = ?)";

async function fundingClaim(input: FundingInput, actorId: string) {
  const key = `company-wallet-funding:${input.idempotencyKey}`;
  const hash = await sha256(JSON.stringify([
    key, input.sourceType ?? "OWN_FUNDS", input.amountPaise, input.fundingDate,
    input.sourceName?.trim() || input.fundingSource?.trim() || "", input.clientId ?? null, input.projectId ?? null,
    input.paymentMethod ?? null, input.reference ?? "", input.documentReference ?? "",
  ]));
  return { key, actorId, hash };
}

type FundingClaim = Awaited<ReturnType<typeof fundingClaim>>;

function fundingConflict() {
  return new ApiError(409, "FUNDING_REQUEST_CONFLICT", "This company funding request was already used with different details.");
}

async function readFundingReplay<T extends FundingResult>(db: D1Database, claim: FundingClaim): Promise<T | null> {
  const saved = await db.prepare("SELECT operation, actor_id, request_hash, response_json FROM idempotency_records WHERE key = ?")
    .bind(claim.key).first<{ operation: string; actor_id: string; request_hash: string; response_json: string }>();
  if (!saved) return null;
  if (saved.operation !== fundingOperation || saved.actor_id !== claim.actorId || saved.request_hash !== claim.hash) throw fundingConflict();
  return { ...JSON.parse(saved.response_json) as T, replayed: true };
}

// The source insert checks the shared key in the same transaction. Only an
// accepted source credits the wallet and records a replayable result.
function saveFundingClaim(db: D1Database, claim: FundingClaim, result: FundingResult) {
  return db.prepare(`INSERT INTO idempotency_records (key, operation, actor_id, request_hash, response_json)
    SELECT ?, ?, ?, ?, ? WHERE changes() = 1`)
    .bind(claim.key, fundingOperation, claim.actorId, claim.hash, JSON.stringify(result));
}

export async function recordCompanyWalletFunding(db: D1Database, input: FundingInput, actorId: string) {
  const { amountPaise, fundingDate, paymentMethod, fundingSource, sourceName, reference = "", documentReference = "", idempotencyKey } = input;
  const resolvedFundingSource = sourceName?.trim() || fundingSource?.trim() || "";
  const claim = await fundingClaim(input, actorId);
  const result = { id: crypto.randomUUID(), replayed: false };
  const [inserted] = await db.batch([
    db.prepare(`INSERT INTO company_wallet_fundings (id, account_id, amount_paise, funding_date, payment_method,
        funding_source, reference, document_reference, recorded_by, idempotency_key)
      SELECT ?, id, ?, ?, ?, ?, ?, ?, ?, ? FROM financial_accounts WHERE ${companyWalletAccountFilter}
        AND ${unclaimedFunding}
        AND NOT EXISTS (SELECT 1 FROM client_payment_submissions WHERE id = ? AND status = 'CONFIRMED')
      ON CONFLICT DO NOTHING`)
      .bind(result.id, amountPaise, fundingDate, paymentMethod ?? null, resolvedFundingSource, reference, documentReference,
        actorId, idempotencyKey, companyWalletAccountId, claim.key, idempotencyKey),
    saveFundingClaim(db, claim, result),
    db.prepare(`UPDATE financial_accounts SET available_paise = available_paise + ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = (SELECT account_id FROM company_wallet_fundings WHERE id = ?) AND changes() = 1`).bind(amountPaise, result.id),
    db.prepare(`INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise,
        reference_type, reference_id, description, created_by)
      SELECT ?, NULL, account_id, 'COMPANY_FUNDING', 'CREDIT', amount_paise, 'COMPANY_FUNDING', id,
        'Company funding from ' || funding_source, recorded_by FROM company_wallet_fundings WHERE id = ? AND changes() = 1`)
      .bind(crypto.randomUUID(), result.id),
  ]);
  if (inserted?.meta.changes) return result;
  const replay = await readFundingReplay<FundingResult>(db, claim);
  if (replay) return replay;
  if (await db.prepare("SELECT 1 FROM client_payment_submissions WHERE id = ? AND status = 'CONFIRMED'").bind(idempotencyKey).first()) {
    throw fundingConflict();
  }

  // Own Funds records created before the shared claim retain their original identity.
  const previous = await db.prepare(`SELECT id, amount_paise AS amountPaise, funding_date AS fundingDate,
      payment_method AS paymentMethod, funding_source AS fundingSource, reference,
      document_reference AS documentReference, recorded_by AS actorId
    FROM company_wallet_fundings WHERE idempotency_key = ?`)
    .bind(idempotencyKey).first<Omit<FundingInput, "idempotencyKey"> & { id: string; actorId: string }>();
  if (previous) {
    if (previous.actorId !== actorId || previous.amountPaise !== amountPaise || previous.fundingDate !== fundingDate ||
      previous.paymentMethod !== (paymentMethod ?? null) || previous.fundingSource !== resolvedFundingSource ||
      previous.reference !== reference || previous.documentReference !== documentReference) {
      throw fundingConflict();
    }
    return { id: previous.id, replayed: true };
  }
  await requireCompanyWallet(db);
  throw new ApiError(409, "DUPLICATE_COMPANY_FUNDING", "This company funding request has already been recorded.");
}

export async function recordClientCompanyWalletCollection(db: D1Database, input: FundingInput, actorId: string) {
  const { amountPaise, fundingDate, clientId, projectId, idempotencyKey } = input;
  if (!clientId || !projectId) throw new ApiError(422, "CLIENT_PROJECT_REQUIRED", "Select a client and project.");
  const claim = await fundingClaim(input, actorId);
  const replay = await readFundingReplay<ClientFundingResult>(db, claim);
  if (replay) return replay;
  await requireCompanyWallet(db);
  const clientProject = await db.prepare(`
    SELECT c.full_name AS clientName, p.name AS projectName
    FROM project_clients pc JOIN clients c ON c.id=pc.client_id JOIN projects p ON p.id=pc.project_id
    WHERE pc.client_id=? AND pc.project_id=? AND p.status NOT IN ('DRAFT','CANCELLED')
  `).bind(clientId, projectId).first<{ clientName: string; projectName: string }>();
  if (!clientProject) throw new ApiError(422, "CLIENT_PROJECT_INVALID", "The selected client is not assigned to this project.");

  const result = { id: idempotencyKey, replayed: false, clientName: clientProject.clientName, projectName: clientProject.projectName };
  const collection = prepareCompanyWalletCollection(db, {
    projectId, amountPaise, referenceType: "CLIENT_PAYMENT", referenceId: idempotencyKey, actorId,
    description: `Client payment from ${clientProject.clientName}`,
  });
  const [inserted] = await db.batch([
    db.prepare(`INSERT INTO client_payment_submissions
      (id, project_id, client_id, amount_paise, payment_date, payment_mode, transaction_reference, notes,
       status, intended_recipient_type, receiving_account_id, submitted_by, decided_by, decided_at, decision_reason)
      SELECT ?, ?, ?, ?, ?, '', '', '', 'CONFIRMED', 'COMPANY', id, ?, ?, CURRENT_TIMESTAMP, ''
      FROM financial_accounts WHERE ${companyWalletAccountFilter}
        AND ${unclaimedFunding}
        AND NOT EXISTS (SELECT 1 FROM company_wallet_fundings WHERE idempotency_key = ?)
      ON CONFLICT DO NOTHING`).bind(idempotencyKey, projectId, clientId, amountPaise, fundingDate,
        actorId, actorId, companyWalletAccountId, claim.key, idempotencyKey),
    saveFundingClaim(db, claim, result),
    ...collection.statements,
  ]);
  if (inserted?.meta.changes) return result;
  const concurrentReplay = await readFundingReplay<ClientFundingResult>(db, claim);
  if (concurrentReplay) return concurrentReplay;
  if (await db.prepare("SELECT 1 FROM company_wallet_fundings WHERE idempotency_key = ?").bind(idempotencyKey).first()) {
    throw fundingConflict();
  }

  // Wallet collections created before the shared claim used a blank payment method.
  const existingReceipt = await db.prepare(`SELECT amount_paise, payment_date, client_id, project_id, submitted_by, status,
      receiving_account_id, payment_mode FROM client_payment_submissions WHERE id = ?`).bind(idempotencyKey)
    .first<{ amount_paise: number; payment_date: string; client_id: string; project_id: string;
      submitted_by: string; status: string; receiving_account_id: string | null; payment_mode: string }>();
  if (existingReceipt) {
    if (existingReceipt.amount_paise !== amountPaise || existingReceipt.payment_date !== fundingDate ||
      existingReceipt.client_id !== clientId || existingReceipt.project_id !== projectId || existingReceipt.submitted_by !== actorId ||
      existingReceipt.status !== "CONFIRMED" || existingReceipt.receiving_account_id !== companyWalletAccountId || existingReceipt.payment_mode !== "") {
      throw fundingConflict();
    }
    return { ...result, replayed: true };
  }
  await requireCompanyWallet(db);
  throw new ApiError(409, "PAYMENT_POSTING_CONFLICT", "The client collection could not be recorded safely.");
}

// Call immediately after the guarded receipt transition in the same D1 batch.
export function prepareCompanyWalletCollection(db: D1Database, receipt: {
  projectId: string;
  amountPaise: number;
  referenceType: "CLIENT_PAYMENT" | "PAYMENT_MODULE";
  referenceId: string;
  actorId: string;
  accountId?: string;
  description?: string;
}) {
  const ledgerId = crypto.randomUUID();
  const accountId = receipt.accountId ?? companyWalletAccountId;
  const statements = [
    db.prepare(`INSERT INTO ledger_entries (id, project_id, account_id, transaction_type, direction, amount_paise,
      reference_type, reference_id, description, created_by)
      SELECT ?, ?, ?, 'CLIENT_COLLECTION', 'CREDIT', ?, ?, ?, ?, ? WHERE changes() = 1`)
      .bind(ledgerId, receipt.projectId, accountId, receipt.amountPaise, receipt.referenceType, receipt.referenceId,
        receipt.description || 'Confirmed client collection', receipt.actorId),
    db.prepare(`UPDATE financial_accounts SET available_paise = available_paise + ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND changes() = 1 AND EXISTS (SELECT 1 FROM ledger_entries WHERE id = ?)`)
      .bind(receipt.amountPaise, accountId, ledgerId),
  ];
  return { ledgerId, statements };
}
