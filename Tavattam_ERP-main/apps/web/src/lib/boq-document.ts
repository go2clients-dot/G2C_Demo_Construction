export type BoqCompanyDetails = { address?: string; phone?: string; email?: string; gstin?: string };
export type BoqDocumentData = {
  company: BoqCompanyDetails & { name: string; logoUrl?: string | null };
  client: { name: string; address?: string; phone?: string; email?: string };
  reference: string;
  date: string;
  projectType: string;
  siteAddress?: string;
  status: string;
  missingRates: boolean;
  categories: {
    name: string;
    subtotal: string;
    rows: { number: string; name: string; description: string; unit: string; quantity: string; rate: string; amount: string }[];
  }[];
  summary: { label: string; amount: string }[];
  amountInWords: string;
};

type Logo = { data: string; width: number; height: number };
type TextLine = { text: string; bold?: boolean };
type Alignment = "left" | "center" | "right";
type PageMark =
  | { kind: "text"; x: number; y: number; text: string; size: number; bold: boolean; align: Alignment }
  | { kind: "box"; x: number; y: number; width: number; height: number; shade: number }
  | { kind: "logo"; x: number; y: number; width: number; height: number; data: string };

function printMarkup(title: string, pages: PageMark[][], width: number, height: number) {
  const escape = (value: string) => value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
  const horizontal = (value: number) => `${value / width * 100}%`;
  const vertical = (value: number) => `${value / height * 100}%`;
  const markup = pages.map((marks, index) => `<article class="sheet" aria-label="Page ${index + 1} of ${pages.length}">${marks.map((mark) => {
    const position = `left:${horizontal(mark.x)};top:${vertical(mark.y)}`;
    if (mark.kind === "text") {
      const shift = mark.align === "right" ? -100 : mark.align === "center" ? -50 : 0;
      return `<span style="${position};font-size:${mark.size * 25.4 / 72 / width * 100}cqw;font-weight:${mark.bold ? 700 : 400};transform:translateX(${shift}%)">${escape(mark.text)}</span>`;
    }
    const size = `width:${horizontal(mark.width)};height:${vertical(mark.height)}`;
    return mark.kind === "logo"
      ? `<img alt="" src="${escape(mark.data)}" style="${position};${size}">`
      : `<i aria-hidden="true" style="${position};${size};background:rgb(${mark.shade},${mark.shade},${mark.shade})"></i>`;
  }).join("")}</article>`).join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title>
    <style>
      *{box-sizing:border-box}body{margin:0;padding:12px;background:#eceef0;color:#202020;font-family:Helvetica,Arial,sans-serif}
      .sheet{position:relative;container-type:inline-size;width:210mm;max-width:100%;aspect-ratio:210/297;margin:0 auto 12px;background:white;box-shadow:0 1px 4px #0002}
      .sheet:last-child{margin-bottom:0}.sheet>*{position:absolute}.sheet span{white-space:pre;line-height:1.05}
      @page{size:A4 portrait;margin:0}
      @media print{body{padding:0;background:white;print-color-adjust:exact;-webkit-print-color-adjust:exact}.sheet{max-width:none;height:296.95mm;margin:0;box-shadow:none;break-after:page;break-inside:avoid}.sheet:last-child{break-after:auto}}
    </style></head><body>${markup}</body></html>`;
}

export async function loadLogo(url: string): Promise<Logo | undefined> {
  try {
    const image = new Image();
    image.crossOrigin = "use-credentials";
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) return undefined;
    const scale = Math.min(1, 600 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) return undefined;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { data: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height };
  } catch {
    return undefined;
  }
}

export async function createBoqPdf(data: BoqDocumentData) {
  const [{ jsPDF }, logo] = await Promise.all([
    import("jspdf"), data.company.logoUrl ? loadLogo(data.company.logoUrl) : undefined,
  ]);
  const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true });
  const title = `Bill of Quantities - ${data.reference}`;
  pdf.setProperties({ title, author: data.company.name });
  const pages: PageMark[][] = [[]];
  let marks = pages[0]!;
  const margin = 13;
  const pageWidth = pdf.internal.pageSize.getWidth();
  const right = pageWidth - margin;
  const width = right - margin;
  const bottom = 278;
  const footer = 284;
  const pad = 2;
  const lineHeight = 4.15;
  const cellSize = 9.5;
  const headerHeight = 9;
  const subtotalHeight = 8;
  const columns = [15, width - 95, 13, 17, 23, 27];
  const headings = ["Item No.", "Description of Work", "Unit", "Quantity", "Rate", "Amount"];
  const alignments = ["left", "left", "center", "right", "right", "right"] as const;
  const edges = columns.reduce((positions, col) => [...positions, positions[positions.length - 1]! + col], [margin]);
  let y = margin;

  const font = (size: number, bold = false) => {
    pdf.setFont("helvetica", bold ? "bold" : "normal");
    pdf.setFontSize(size);
    pdf.setTextColor(32, 32, 32);
  };
  const drawText = (text: string, x: number, y: number, options: { align?: Alignment; baseline: "top" }) => {
    pdf.text(text, x, y, options);
    marks.push({ kind: "text", x, y, text, size: pdf.getFontSize(), bold: pdf.getFont().fontStyle === "bold", align: options.align ?? "left" });
  };
  const fillBox = (x: number, y: number, boxWidth: number, height: number, shade: number) => {
    pdf.setFillColor(shade, shade, shade).rect(x, y, boxWidth, height, "F");
    marks.push({ kind: "box", x, y, width: boxWidth, height, shade });
  };
  const wrap = (text: string, available: number, size = cellSize, bold = false): string[] => {
    font(size, bold);
    return pdf.splitTextToSize(text, available);
  };
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    pdf.setDrawColor(160, 160, 160).setLineWidth(0.2);
    pdf.line(x1, y1, x2, y2);
    marks.push({ kind: "box", x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1) || 0.2, height: Math.abs(y2 - y1) || 0.2, shade: 160 });
  };
  const textBlock = (lines: TextLine[], x: number, top: number, size = cellSize, spacing = lineHeight) => {
    lines.forEach(({ text, bold }, index) => {
      font(size, bold);
      drawText(text, x, top + index * spacing, { baseline: "top" });
    });
    return lines.length * spacing;
  };
  const outline = (height: number, fill?: number) => {
    if (fill !== undefined) fillBox(margin, y, width, height, fill);
    line(margin, y, right, y);
    line(margin, y + height, right, y + height);
    line(margin, y, margin, y + height);
    line(right, y, right, y + height);
  };
  const cell = (value: string, index: number, top: number, bold = false) => {
    font(cellSize, bold);
    const col = columns[index]!;
    const start = edges[index]!;
    const align = alignments[index]!;
    const available = col - 2 * pad;
    const measured = pdf.getTextWidth(value);
    if (measured > available) pdf.setFontSize(cellSize * available / measured);
    drawText(value, align === "right" ? start + col - pad : align === "center" ? start + col / 2 : start + pad, top, { align, baseline: "top" });
  };
  const grid = (height: number, fill?: number) => {
    outline(height, fill);
    for (const edge of edges.slice(1, -1)) line(edge, y, edge, y + height);
  };
  const tableHeader = () => {
    font(8);
    drawText("Amounts in INR", right, y, { align: "right", baseline: "top" });
    y += 4.5;
    grid(headerHeight, 232);
    headings.forEach((heading, index) => cell(heading, index, y + 2.7, true));
    y += headerHeight;
  };
  const addPage = (withTable: boolean) => {
    pdf.addPage();
    marks = [];
    pages.push(marks);
    y = margin;
    font(13, true);
    drawText("Bill of Quantities", margin, y, { baseline: "top" });
    y += 8;
    if (withTable) tableHeader();
  };

  const titleWidth = 67;
  const logoWidth = logo ? Math.min(24, 18 * logo.width / logo.height) : 0;
  const logoHeight = logo ? logoWidth * logo.height / logo.width : 0;
  const companyX = margin + (logo ? logoWidth + 4 : 0);
  const companyWidth = right - titleWidth - 6 - companyX;
  if (logo) {
    pdf.addImage(logo.data, "PNG", margin, y + 0.5, logoWidth, logoHeight);
    marks.push({ kind: "logo", x: margin, y: y + 0.5, width: logoWidth, height: logoHeight, data: logo.data });
  }
  const companyName = wrap(data.company.name, companyWidth, 15, true).map((text) => ({ text, bold: true }));
  const nameHeight = textBlock(companyName, companyX, y, 15, 6.1);
  const companyContacts = [data.company.address, data.company.phone && `Phone: ${data.company.phone}`,
    data.company.email && `Email: ${data.company.email}`, data.company.gstin && `GSTIN: ${data.company.gstin}`];
  const companyLines = companyContacts.flatMap((entry) => entry ? wrap(entry, companyWidth).map((text) => ({ text })) : []);
  const contactHeight = textBlock(companyLines, companyX, y + nameHeight);
  font(17, true);
  drawText("BILL OF QUANTITIES", right, y, { align: "right", baseline: "top" });
  const reference = wrap(`Reference: ${data.reference}`, titleWidth);
  const documentDetails = [...reference, `Date: ${data.date}`, data.status];
  documentDetails.forEach((entry, index) => {
    font(cellSize, index === documentDetails.length - 1);
    drawText(entry, right, y + 8 + index * lineHeight, { align: "right", baseline: "top" });
  });
  y += Math.max(logoHeight, nameHeight + contactHeight, 8 + documentDetails.length * lineHeight) + 4;
  line(margin, y, right, y);
  y += 4;
  const detailWidth = (width - 10) / 2;
  const details = (heading: string, name: string, values: (string | undefined)[], x: number) => textBlock([
    { text: heading, bold: true },
    ...wrap(name, detailWidth, cellSize, true).map((text) => ({ text, bold: true })),
    ...values.flatMap((value) => value ? wrap(value, detailWidth).map((text) => ({ text })) : []),
  ], x, y);
  y += Math.max(
    details("Prepared for", data.client.name, [data.client.address, data.client.phone && `Phone: ${data.client.phone}`, data.client.email && `Email: ${data.client.email}`], margin),
    details("Project type", data.projectType, [data.siteAddress && `Site address: ${data.siteAddress}`], margin + detailWidth + 10),
  ) + 4;
  if (data.missingRates) y += textBlock([{ text: "Draft estimate. Rates are pending for one or more items." }], margin, y) + 3;
  if (y + 28 > bottom) addPage(false);
  tableHeader();

  const categoryLines = (name: string, continued = false) => wrap(continued ? `${name} (continued)` : name, width - 2 * pad, cellSize, true);
  const categoryHeight = (lines: string[]) => lines.length * lineHeight + 2 * pad;
  const categoryHeader = (lines: string[]) => {
    const height = categoryHeight(lines);
    outline(height, 241);
    textBlock(lines.map((text) => ({ text, bold: true })), margin + pad, y + pad);
    y += height;
  };
  const words = wrap(`Amount in words: ${data.amountInWords}`, width);
  const signatory = wrap(`For ${data.company.name}`, detailWidth);
  const summaryHeight = 6 + data.summary.length * 7 + 4 + words.length * lineHeight + 19 + Math.max(2, signatory.length + 1) * lineHeight;
  const rowHeight = (lines: number) => Math.max(1, lines) * lineHeight + 2 * pad;
  const freshStart = margin + 8 + 4.5 + headerHeight;

  data.categories.forEach((category, categoryIndex) => {
    const preparedRows = category.rows.map((row) => ({ row, lines: [
      ...wrap(row.name, columns[1]! - 2 * pad, cellSize, true).map((text) => ({ text, bold: true })),
      ...(row.description.trim() ? wrap(row.description, columns[1]! - 2 * pad).map((text) => ({ text })) : []),
    ] }));
    const heading = categoryLines(category.name);
    const continued = categoryLines(category.name, true);
    const emptyPageSpace = bottom - freshStart - categoryHeight(continued);
    const reserve = (index: number, height: number) => {
      if (index !== preparedRows.length - 1) return 0;
      const keepSummary = categoryIndex === data.categories.length - 1 && height + subtotalHeight + summaryHeight <= emptyPageSpace;
      return subtotalHeight + (keepSummary ? summaryHeight : 0);
    };
    const firstHeight = rowHeight(preparedRows[0]?.lines.length ?? 1);
    const firstSpace = firstHeight + reserve(0, firstHeight);
    if (y + categoryHeight(heading) + (firstSpace <= emptyPageSpace ? firstSpace : rowHeight(1)) > bottom) addPage(true);
    categoryHeader(heading);

    const continueCategory = () => { addPage(true); categoryHeader(continued); };
    preparedRows.forEach(({ row, lines }, index) => {
      const height = rowHeight(lines.length);
      const keep = reserve(index, height);
      if (height + keep <= emptyPageSpace && y + height + keep > bottom) continueCategory();
      let offset = 0;
      while (offset < lines.length) {
        const remaining = lines.length - offset;
        const space = bottom - y - 2 * pad;
        let count = Math.min(remaining, Math.floor(space / lineHeight));
        if (index === preparedRows.length - 1 && count === remaining && rowHeight(count) + subtotalHeight > bottom - y) count -= 1;
        if (count < 1) {
          continueCategory();
          continue;
        }
        const fragmentHeight = rowHeight(count);
        grid(fragmentHeight);
        if (offset === 0) {
          [row.number, "", row.unit, row.quantity, row.rate, row.amount].forEach((value, col) => {
            if (value) cell(value, col, y + pad, col === 0 || col === 5);
          });
        } else {
          cell(row.number, 0, y + pad, true);
        }
        textBlock(lines.slice(offset, offset + count), edges[1]! + pad, y + pad);
        y += fragmentHeight;
        offset += count;
        if (offset < lines.length) continueCategory();
      }
    });
    outline(subtotalHeight, 248);
    line(edges[5]!, y, edges[5]!, y + subtotalHeight);
    font(cellSize, true);
    drawText("Category subtotal", edges[5]! - pad, y + pad, { align: "right", baseline: "top" });
    cell(category.subtotal, 5, y + pad, true);
    y += subtotalHeight;
  });
  if (data.categories.length === 0) {
    outline(9);
    textBlock([{ text: "No measured work items." }], margin + pad, y + 2.5);
    y += 9;
  }

  if (y + summaryHeight > bottom) addPage(false);
  y += 6;
  const summaryLeft = right - 82;
  data.summary.forEach(({ label, amount }, index) => {
    const total = index === data.summary.length - 1;
    if (total) fillBox(summaryLeft, y, right - summaryLeft, 7, 237);
    line(summaryLeft, y, right, y);
    font(cellSize, total || index === 0);
    drawText(label, summaryLeft + pad, y + 1.8, { baseline: "top" });
    drawText(amount, right - pad, y + 1.8, { align: "right", baseline: "top" });
    y += 7;
  });
  line(summaryLeft, y, right, y);
  y += 4;
  y += textBlock(words.map((text) => ({ text })), margin, y) + 17;
  const signatoryX = right - detailWidth;
  line(margin, y, margin + detailWidth, y);
  line(signatoryX, y, right, y);
  y += 2;
  textBlock([{ text: "Client acceptance", bold: true }, { text: "Name, signature and date" }], margin, y);
  textBlock([{ text: "Authorized signatory", bold: true }, ...signatory.map((text) => ({ text }))], signatoryX, y);

  for (let page = 1; page <= pages.length; page += 1) {
    pdf.setPage(page);
    marks = pages[page - 1]!;
    line(margin, footer, right, footer);
    font(8);
    drawText(data.reference, margin, footer + 2, { baseline: "top" });
    drawText(`Page ${page} of ${pages.length}`, right, footer + 2, { align: "right", baseline: "top" });
  }
  pdf.setPage(1);
  return { pdf, markup: printMarkup(title, pages, pageWidth, pdf.internal.pageSize.getHeight()) };
}
