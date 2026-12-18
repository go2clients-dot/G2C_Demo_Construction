const operationalCategories = new Set([
  "LABOUR", "LABOR", "WAGES", "LABOURWAGES", "LABORWAGES", "LABOURANDWAGES", "LABORANDWAGES",
  "LABOURPAYMENT", "LABORPAYMENT", "LABOURADVANCE", "LABORADVANCE",
  "SALARY", "SALARIES", "EMPLOYEESALARY", "EMPLOYEESALARIES", "PAYROLL", "EMPLOYEEPAYROLL",
  "EMPLOYEEADVANCE", "SALARYADVANCE",
  "MATERIAL", "MATERIALS", "CONSTRUCTIONMATERIALS", "MATERIALPURCHASE", "MATERIALPURCHASES", "PURCHASES",
  "VENDORPAYMENT", "VENDORPAYMENTS", "VENDORSETTLEMENT", "VENDORPAYMENTSETTLEMENT",
  "FUNDALLOCATION", "FUNDTRANSFER", "FUNDRETURN",
]);

export function isOperationalExpenseCategory(value: string | null | undefined) {
  const key = value?.toUpperCase().replaceAll("&", "AND").replace(/[^A-Z0-9]/g, "");
  return key !== undefined && operationalCategories.has(key);
}

export const manualExpenseCategoryMessage = "Choose a general expense category. Labour, payroll, purchases and other operational payments are recorded in their own modules.";
