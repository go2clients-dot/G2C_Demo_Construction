import { expect, it, vi } from "vitest";
import type { SimplePaymentTransactionItem } from "@tavattam/shared";
import { moneyActivityRecords, partitionMoneyActivity, type ActivityData } from "./MoneyManagementViews";

vi.mock("../../lib/api", () => ({api: vi.fn()}));

it("shows one History row per linked collection or transfer and preserves unrelated payments", () => {
  const date = "2026-11-25";
  const receipt = {id:"project-receipt",date,method:"UPI",amountPaise:1000,status:"CONFIRMED",sender:"Client",recipient:"Company Wallet"};
  const transfer = {id:"transfer-a",date,method:"BANK_TRANSFER",amountPaise:700,status:"CONFIRMED",
    sender:"Company Wallet",recipient:"Employee",sourceType:"COMPANY",targetType:"EMPLOYEE",
    senderEmployeeId:null,recipientEmployeeId:"employee",transactionId:"linked-allocation",initiatedBy:"admin"};
  const activity: ActivityData = {
    receipts:[receipt,{...receipt,id:"verified-receipt",ledgerReference:"verified"}],
    transfers:[{...transfer,projectId:"a"},{...transfer,id:"transfer-b",projectId:"b",amountPaise:300}],
    fundings:[{...receipt,id:"funding",sender:"Company savings"}],
  };
  const payment = (id: string, details: Partial<SimplePaymentTransactionItem> = {}) => ({
    id,paymentDate:date,paymentMethod:"UPI",payerName:"Client",recipientName:"Company",
    payerRole:"CLIENT",recipientRole:"SUPER_ADMIN",paymentType:"MONEY_RECEIVED",paymentReference:id,
    amountPaise:1000,status:"PAID",...details,
  } as SimplePaymentTransactionItem);

  const rows = moneyActivityRecords(activity,[
    payment("linked-allocation"),payment("verified"),
    payment("rejected-duplicate",{status:"REJECTED",rejectionReason:"Duplicate of receipt project-receipt"}),
    payment("separate-unverified",{status:"AWAITING_VERIFICATION",paymentDate:"2026-11-27"}),
  ],"admin",true);

  expect(rows.map(row=>row.id)).toEqual(["separate-unverified","funding","linked-allocation","project-receipt","verified-receipt"]);
  expect(rows.find(row=>row.id==="linked-allocation")).toMatchObject({
    type:"Fund Allocation",amountPaise:1000,projectName:"Multiple projects",walletReference:"linked-allocation",
  });
  expect(rows.find(row=>row.id==="verified-receipt")).toMatchObject({
    type:"Client Collection",walletReference:"verified",transaction:{id:"verified"},date,method:"UPI",
  });
  const { pending, history } = partitionMoneyActivity(rows);
  expect(pending.map(row=>row.id)).toEqual(["separate-unverified"]);
  expect(history.map(row=>row.id)).toEqual(["funding","linked-allocation","project-receipt","verified-receipt"]);
});

it("keeps unverified project receipts and fund transfers out of History, including when linked sources refresh at different times", () => {
  const base = {date:"2026-12-01",method:"UPI",amountPaise:600,sender:"Sender",recipient:"Recipient"};
  const activity: ActivityData = {
    receipts:[{...base,id:"pending-receipt",status:"PENDING_CONFIRMATION"},{...base,id:"reversed",status:"REVERSED"}],
    transfers:[{...base,id:"pending-transfer",status:"PENDING_RECEIPT",sourceType:"COMPANY",targetType:"EMPLOYEE",
      senderEmployeeId:null,recipientEmployeeId:"employee",transactionId:"payment",initiatedBy:"owner"}],
    fundings:[],
  };
  const pending = partitionMoneyActivity(moneyActivityRecords(activity, [], "employee", false));
  expect(pending.pending.map(row => row.id)).toEqual(["payment", "pending-receipt"]);
  expect(pending.history.map(row => row.id)).toEqual(["reversed"]);
  const paid = { id:"payment",status:"PAID" } as SimplePaymentTransactionItem;
  const after = partitionMoneyActivity(moneyActivityRecords(activity, [paid], "employee", false));
  expect(after.pending.map(row => row.id)).toEqual(["pending-receipt"]);
  expect(after.history.map(row => row.id)).toEqual(["payment","reversed"]);
});
