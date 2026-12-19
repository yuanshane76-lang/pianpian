// Both the PDF and the synthetic parse use the same page layout. No
// external PDF generator, sample library or network service is required.
const { createHash } = require("node:crypto");
const path = require("node:path");
const { createDocumentStore } = require("../../electron/document-store.cjs");

function createPaper(title, pageCount) {
  const blocks = [], pages = [];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "", // filled after the page objects are allocated
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
  ];
  for (let page = 1; page <= pageCount; page++) {
    const content = [];
    function paragraph(lines, top, size) {
      const longest = Math.max(...lines.map(line => line.length));
      const width = Math.ceil(longest * size * 0.6); // Courier's fixed advance
      blocks.push({
        id: `p${page}-b${blocks.length}`, order: blocks.length, kind: "paragraph", pageNumber: page,
        text: lines.join(" "),
        bbox: [0.1, top / 800, (60 + width) / 600, (top + lines.length * (size + 4)) / 800],
      });
      content.push(`BT /F1 ${size} Tf ${size + 4} TL 60 ${800 - top - size} Td`);
      for (const line of lines) content.push(`(${line}) Tj T*`);
      content.push("ET");
    }
    paragraph([`${title}  /  ${page} of ${pageCount}`], 44, 15);
    for (let row = 0; row < 6; row++) {
      const section = (page - 1) * 6 + row + 1;
      paragraph([
        `Window ${section}. We held out the last eight weeks of observations before fitting`,
        "the model. The comparison uses a fixed forecast horizon for every sample.",
        "The bars below show the daily count of observations retained for analysis.",
      ], 94 + row * 108, 10);
      // Real vector paths exercise rasterization on both early and late pages.
      content.push("0.24 0.44 0.56 rg");
      for (let day = 0; day < 96; day++) {
        const height = 3 + (section * 13 + day * 7) % 35;
        content.push(`${60 + day * 5} ${615 - row * 108} 4 ${height} re f`);
      }
      content.push("0 g");
    }
    const stream = content.join("\n") + "\n";
    pages.push(`${objects.length + 1} 0 R`);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`);
  }
  objects[1] = `<< /Type /Pages /Count ${pageCount} /Kids [${pages.join(" ")}] >>`;
  const parts = ["%PDF-1.4\n"], entries = ["0000000000 65535 f \n"];
  let offset = Buffer.byteLength(parts[0]);
  for (const [index, object] of objects.entries()) {
    entries.push(`${String(offset).padStart(10, "0")} 00000 n \n`);
    const part = `${index + 1} 0 obj\n${object}\nendobj\n`;
    parts.push(part);
    offset += Buffer.byteLength(part);
  }
  parts.push(`xref\n0 ${entries.length}\n${entries.join("")}trailer\n<< /Size ${entries.length} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`);
  const data = Buffer.from(parts.join(""));
  const id = createHash("sha256").update(data).digest("hex");
  const parse = { title, pageCount, blocks, layoutVersion: 3, resultBatchId: `test-${id}` };
  return { id, data, parse };
}

function readerFixtures() {
  return [createPaper("Rolling Forecast Windows", 72), createPaper("Calendar Effects", 24)];
}

async function installFixtures(profile, fixtures) {
  const store = createDocumentStore({ rootDirectory: path.join(profile, "documents") });
  for (const { id, data, parse } of fixtures) {
    const saved = await store.save({ name: parse.title + ".pdf", data });
    if (saved.id !== id || saved.duplicate) throw new Error("合成 PDF 未正确写入空白验收档案");
    await store.saveParse(id, parse);
    await store.saveTask(id, { state: "done", progress: 1, batchId: parse.resultBatchId, resultBatchId: parse.resultBatchId });
  }
}

module.exports = { readerFixtures, installFixtures };
