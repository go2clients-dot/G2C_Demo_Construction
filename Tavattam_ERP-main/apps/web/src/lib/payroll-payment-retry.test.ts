import { describe, expect, it, vi } from "vitest";
import { clearPendingPayrollPayment, payrollPaymentStorageKey, readPendingPayrollPayment, savePendingPayrollPayment } from "./payroll-payment-retry";

describe("Payroll payment reload recovery", () => {
  it.each([
    { payrollEntryId: "entry" },
    { payrollEntryId: "dated:employee-1", advanceOffsetPaise: 2500, recoveryReference: "Salary advance offset" },
    { payrollEntryId: "advance:employee-1" },
  ])("restores the original $payrollEntryId request after a lost response", async (target) => {
    const persisted = new Map<string, string>();
    const openPage = () => ({
      getItem: (key: string) => persisted.get(key) ?? null,
      setItem: (key: string, value: string) => { persisted.set(key, value); },
      removeItem: (key: string) => { persisted.delete(key); },
    });
    const key = payrollPaymentStorageKey("test-manager");
    const input = { ...target, amountPaise: 12500, paymentDate: "2026-12-01",
      paymentMethod: "CASH" as const, referenceNumber: "", notes: "" };
    const original = savePendingPayrollPayment(openPage(), key, input);
    const send = vi.fn().mockRejectedValueOnce(new Error("Lost response")).mockResolvedValueOnce({ paymentId: "payment" });
    await expect(send(original)).rejects.toThrow("Lost response");

    const reloaded = openPage();
    const recovered = readPendingPayrollPayment(reloaded, key)!;
    expect(recovered).toEqual(original);
    expect(readPendingPayrollPayment(reloaded, payrollPaymentStorageKey("other-manager"))).toBeNull();
    expect(() => savePendingPayrollPayment(reloaded, key, { ...input, amountPaise: 13000 })).toThrow("previous payment request");
    await expect(send(recovered)).resolves.toEqual({ paymentId: "payment" });
    expect(send.mock.calls).toEqual([[original], [original]]);
    clearPendingPayrollPayment(reloaded, key, recovered);

    const secondPayment = savePendingPayrollPayment(reloaded, key, input);
    expect(secondPayment.idempotencyKey).not.toEqual(original.idempotencyKey);
    clearPendingPayrollPayment(reloaded, key, original);
    expect(readPendingPayrollPayment(reloaded, key)).toEqual(secondPayment);
  });
});
