/**
 * A very small PDF writer: one A4 page of Helvetica text lines. Enough for the lab's reports and
 * invoices; no dependency.
 */
export class TinyPdf {
  /**
   * :param lines: Text lines (ASCII; other characters become "?"). A line starting with
   *   "# " is set larger, as a heading.
   * :return: The PDF as a Buffer.
   */
  static page(lines) {
    const esc = (text) => String(text).replace(/[^\x20-\x7e]/g, "?").replace(/([\\()])/g, "\\$1");
    let y = 790;
    const ops = ["BT"];
    for (const line of lines) {
      const heading = line.startsWith("# ");
      ops.push(`/F1 ${heading ? 16 : 11} Tf 1 0 0 1 56 ${y} Tm (${esc(heading ? line.slice(2) : line)}) Tj`);
      y -= heading ? 26 : 16;
    }
    ops.push("ET");
    const stream = ops.join("\n");
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
      "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
      `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
    ];
    let out = "%PDF-1.4\n";
    const offsets = [];
    objects.forEach((body, index) => {
      offsets.push(Buffer.byteLength(out, "latin1"));
      out += `${index + 1} 0 obj\n${body}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, "latin1");
    out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
    out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, "latin1");
  }
}
