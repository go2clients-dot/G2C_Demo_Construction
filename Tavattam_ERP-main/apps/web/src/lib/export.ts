export interface ExportColumn {
  header: string;
  key: string;
  format?: (value: any, row: any) => string;
}

export interface ExportOptions {
  companyName?: string;
  reportTitle: string;
  dateRangeText: string;
  projectName?: string;
  summaryRows?: Array<{ label: string; value: string }>;
  columns: ExportColumn[];
  data: Record<string, any>[];
  filename: string;
  detailedRows?: boolean;
}

/**
 * Export data to a formatted Excel workbook (.xlsx)
 */
export async function exportToExcel(options: ExportOptions) {
  const XLSX = await import("xlsx");
  const wb = XLSX.utils.book_new();

  // Create formatted worksheet rows
  const wsData: any[][] = [];

  // Header info
  wsData.push([options.companyName || "G2C Construction"]);
  wsData.push([options.reportTitle]);
  if (options.projectName) {
    wsData.push([`Project: ${options.projectName}`]);
  }
  wsData.push([`Period: ${options.dateRangeText}`]);
  wsData.push([`Generated On: ${new Date().toLocaleString("en-IN")}`]);
  wsData.push([]); // Blank row

  // Summary section if provided
  if (options.summaryRows && options.summaryRows.length > 0) {
    wsData.push(["FINANCIAL SUMMARY"]);
    for (const s of options.summaryRows) {
      wsData.push([s.label, s.value]);
    }
    wsData.push([]); // Blank row
  }

  // Table headers
  const headers = options.columns.map((c) => c.header);
  wsData.push(headers);

  // Table rows
  for (const item of options.data) {
    const row = options.columns.map((c) => {
      const val = item[c.key];
      if (c.format) {
        return c.format(val, item);
      }
      return val ?? "";
    });
    wsData.push(row);
  }

  const ws = XLSX.utils.aoa_to_sheet(wsData);

  // Set column widths
  const colWidths = options.columns.map((c) => ({ wch: Math.max(c.header.length + 4, 15) }));
  colWidths[0] = { wch: 25 };
  ws["!cols"] = colWidths;

  XLSX.utils.book_append_sheet(wb, ws, "Financial Report");
  XLSX.writeFile(wb, `${options.filename}.xlsx`);
}

/**
 * Export data to a clean, professional PDF report
 */
export async function exportToPdf(options: ExportOptions) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({
    orientation: options.columns.length > 6 ? "landscape" : "portrait",
    unit: "mm",
    format: "a4",
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  let y = 15;

  // Header banner
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.setTextColor(31, 31, 31); // #1f1f1f
  doc.text(options.companyName || "G2C Construction", 14, y);
  y += 7;

  doc.setFontSize(13);
  doc.setTextColor(50, 50, 50);
  doc.text(options.reportTitle, 14, y);
  y += 6;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9);
  doc.setTextColor(100, 100, 100);
  if (options.projectName) {
    doc.text(`Project: ${options.projectName}`, 14, y);
    y += 5;
  }
  doc.text(`Period: ${options.dateRangeText}   |   Generated: ${new Date().toLocaleString("en-IN")}`, 14, y);
  y += 8;

  // Summary box if provided
  if (options.summaryRows && options.summaryRows.length > 0) {
    doc.setFillColor(248, 247, 245);
    doc.setDrawColor(217, 214, 209);
    const boxHeight = 8 + options.summaryRows.length * 5;
    doc.roundedRect(14, y, pageWidth - 28, boxHeight, 2, 2, "FD");

    y += 5;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.setTextColor(40, 40, 40);
    doc.text("FINANCIAL SUMMARY", 18, y);
    y += 5;

    doc.setFont("helvetica", "normal");
    for (const s of options.summaryRows) {
      doc.text(`${s.label}:`, 18, y);
      doc.setFont("helvetica", "bold");
      doc.text(s.value, 85, y);
      doc.setFont("helvetica", "normal");
      y += 5;
    }
    y += 5;
  }

  // Table header
  y += 4;
  doc.setFillColor(31, 31, 31);
  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);

  const usableWidth = pageWidth - 28;
  const colWidth = usableWidth / options.columns.length;

  doc.rect(14, y, usableWidth, 7, "F");
  options.columns.forEach((col, idx) => {
    doc.text(col.header, 16 + idx * colWidth, y + 5);
  });
  y += 7;

  // Table data rows
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(40, 40, 40);

  let isAlternate = false;
  for (const item of options.data) {
    const cellLines = options.columns.map((col) => {
      const val = item[col.key];
      const value = col.format ? col.format(val, item) : String(val ?? "");
      return options.detailedRows ? doc.splitTextToSize(value, Math.max(8, colWidth - 4)) : [value.length > 28 ? `${value.slice(0, 25)}…` : value];
    });
    const rowHeight = options.detailedRows ? Math.max(6.5, Math.max(...cellLines.map((lines) => lines.length)) * 3.4 + 2) : 6.5;
    if (y + rowHeight > doc.internal.pageSize.getHeight() - 15) {
      doc.addPage();
      y = 15;
      // Repeat header on new page
      doc.setFillColor(31, 31, 31);
      doc.setTextColor(255, 255, 255);
      doc.setFont("helvetica", "bold");
      doc.rect(14, y, usableWidth, 7, "F");
      options.columns.forEach((col, idx) => {
        doc.text(col.header, 16 + idx * colWidth, y + 5);
      });
      y += 7;
      doc.setFont("helvetica", "normal");
      doc.setTextColor(40, 40, 40);
    }

    if (isAlternate) {
      doc.setFillColor(248, 247, 245);
      doc.rect(14, y, usableWidth, rowHeight, "F");
    }
    isAlternate = !isAlternate;

    options.columns.forEach((_col, idx) => {
      doc.text(cellLines[idx] ?? [""], 16 + idx * colWidth, y + 4.5);
    });
    y += rowHeight;
  }

  doc.save(`${options.filename}.pdf`);
}
