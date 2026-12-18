import { z } from "zod";
import { payrollPaymentInputSchema } from "@tavattam/shared";

const storedPaymentSchema=payrollPaymentInputSchema.extend({
  advanceOffsetPaise:z.number().int().nonnegative().optional(),
  recoveryReference:z.string().trim().max(160).optional(),
});
type StoredPaymentInput = z.infer<typeof storedPaymentSchema>;
type PendingPayment = StoredPaymentInput & { idempotencyKey: string };
type PaymentStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function payrollPaymentStorageKey(userId: string) {
  return `tavattam:payroll:pending-payment:${userId}`;
}

export function readPendingPayrollPayment(storage: PaymentStorage, key: string): PendingPayment | null {
  const raw = storage.getItem(key);
  if (!raw) return null;
  const parsed = storedPaymentSchema.safeParse(JSON.parse(raw));
  if (!parsed.success || !parsed.data.idempotencyKey) {
    throw new Error("The saved payment request could not be read. Review the payment history before submitting again.");
  }
  return { ...parsed.data, idempotencyKey: parsed.data.idempotencyKey };
}

export function savePendingPayrollPayment(storage: PaymentStorage, key: string, input: Omit<StoredPaymentInput, "idempotencyKey">): PendingPayment {
  if (readPendingPayrollPayment(storage, key)) {
    throw new Error("Resolve the previous payment request before recording another payment.");
  }
  const payment = { ...storedPaymentSchema.parse(input), idempotencyKey: crypto.randomUUID() };
  storage.setItem(key, JSON.stringify(payment));
  return payment;
}

export function clearPendingPayrollPayment(storage: PaymentStorage, key: string, payment: PendingPayment) {
  if (readPendingPayrollPayment(storage, key)?.idempotencyKey === payment.idempotencyKey) storage.removeItem(key);
}
