import { Download, Eye } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { PayrollPayslip } from "@tavattam/shared";
import { useBranding } from "../../branding";
import { Button, ErrorNotice } from "../../components/ui";
import { loadLogo } from "../../lib/boq-document";
import { downloadBlob } from "../../lib/download";

export function MonthlyPayslipDocument({ payslip }: { payslip: PayrollPayslip }) {
  const { branding } = useBranding();
  const [preview, setPreview] = useState<{ payslip: PayrollPayslip; url: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);
  const previewUrl = preview?.payslip === payslip ? preview.url : undefined;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url); }, [preview]);

  async function openDocument(action: "preview" | "download") {
    setBusy(true);
    setError("");
    try {
      const [{ createPayrollPayslipPdf, payrollPayslipFilename }, logo] = await Promise.all([
        import("../../lib/payroll-payslip"), branding.logoUrl ? loadLogo(branding.logoUrl) : undefined,
      ]);
      const blob = createPayrollPayslipPdf(payslip, { compact: true, logo }).output("blob");
      if (!mounted.current) return;
      if (action === "preview") setPreview({ payslip, url: URL.createObjectURL(blob) });
      else downloadBlob(blob, payrollPayslipFilename(payslip));
    } catch {
      if (mounted.current) setError("Could not prepare this payslip PDF. Try again.");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }

  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="secondary" disabled={busy} onClick={() => {
        if (previewUrl) setPreview(undefined);
        else void openDocument("preview");
      }}><Eye size={15} />{previewUrl ? "Close Preview" : "Preview"}</Button>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => void openDocument("download")}>
        <Download size={15} />Download PDF
      </Button>
    </div>
    {error && <ErrorNotice message={error} />}
    {previewUrl && <iframe className="h-[55dvh] w-full rounded-lg border border-slate-200" title="Payslip PDF preview" src={previewUrl} />}
  </div>;
}
