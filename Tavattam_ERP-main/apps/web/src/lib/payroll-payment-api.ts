import { api } from "./api";
import type { readPendingPayrollPayment } from "./payroll-payment-retry";

export async function submitStoredPayrollPayment(payment: NonNullable<ReturnType<typeof readPendingPayrollPayment>>, reconcile: boolean) {
  if (payment.payrollEntryId.startsWith("advance:")) {
    const employeeId = encodeURIComponent(payment.payrollEntryId.slice("advance:".length));
    return reconcile
      ? api<{ status: "RECORDED" | "NOT_RECORDED" }>(`/employee-salary/${employeeId}/payments/reconcile`, {
        method: "POST", body: JSON.stringify({ idempotencyKey: payment.idempotencyKey, kind: "ADVANCE" }),
      })
      : api<{ payment: { id: string } }>(`/payroll/employees/${employeeId}/salary-advances`, {
        method: "POST", body: JSON.stringify({
          amountPaise: payment.amountPaise, paymentDate: payment.paymentDate, paymentMode: payment.paymentMethod,
          reference: payment.referenceNumber, notes: payment.notes, idempotencyKey: payment.idempotencyKey,
        }),
      });
  }
  if (payment.payrollEntryId.startsWith("dated:")) {
    const path = `/employee-salary/${encodeURIComponent(payment.payrollEntryId.slice(6))}/payments`;
    return reconcile
      ? api<{ status: "RECORDED" | "NOT_RECORDED" }>(path + "/reconcile", {
        method: "POST", body: JSON.stringify({ idempotencyKey: payment.idempotencyKey }),
      })
      : api<{ id: string }>(path, {
        method: "POST", body: JSON.stringify({
          date: payment.paymentDate, amountPaise: payment.amountPaise, paymentMode: payment.paymentMethod,
          reference: payment.referenceNumber, notes: payment.notes, idempotencyKey: payment.idempotencyKey,
          advanceOffsetPaise:payment.advanceOffsetPaise,recoveryReference:payment.recoveryReference,
        }),
      });
  }
  return reconcile
    ? api<{ status: "RECORDED" | "NOT_RECORDED" }>("/payroll/payments/reconcile", {
      method: "POST", body: JSON.stringify({ payrollEntryId: payment.payrollEntryId, idempotencyKey: payment.idempotencyKey }),
    })
    : api<{ paymentId: string }>("/payroll/payments", { method: "POST", body: JSON.stringify(payment) });
}
