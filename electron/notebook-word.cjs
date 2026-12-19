// An editable WordprocessingML package. Contents and ZIP paths are generated
// locally, never taken from model output or the user's file system.
const { crc32, deflateRawSync } = require("node:zlib");

function archive(parts) {
  const local = [], central = [];
  let offset = 0;
  for (const [file, body] of Object.entries(parts)) {
    const name = Buffer.from(file);
    const source = Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body}`);
    const compressed = deflateRawSync(source);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(8, 8);
    header.writeUInt16LE(33, 12); // 1980-01-01, reproducible ZIP date
    header.writeUInt32LE(crc32(source), 14);
    header.writeUInt32LE(compressed.length, 18);
    header.writeUInt32LE(source.length, 22);
    header.writeUInt16LE(name.length, 26);
    local.push(header, name, compressed);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50);
    record.writeUInt16LE(20, 4);
    header.copy(record, 6, 4, 30);
    record.writeUInt32LE(offset, 42);
    central.push(record, name);
    offset += header.length + name.length + compressed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const ns = `xmlns:w="${w}" xmlns:r="${r}"`;
const types = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
${["document", "styles", "footnotes"].map((key) =>
    `<Override PartName="/word/${key}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${key === "document" ? "document.main" : key}+xml"/>`).join("")}
</Types>`;

const styles = `<w:styles xmlns:w="${w}">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>
<w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr>
<w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/><w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/>
<w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>
<w:pPr><w:keepNext/><w:spacing w:before="200"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/>
<w:pPr><w:spacing w:after="60"/></w:pPr><w:rPr><w:sz w:val="20"/></w:rPr></w:style>
<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/>
<w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style></w:styles>`;

function escape(value) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function rels(items) {
  return `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.map(([id, type, target]) =>
    `<Relationship Id="${id}" Type="${r}/${type}" Target="${escape(target)}"${type === "hyperlink" ? ' TargetMode="External"' : ""}/>`).join("")}</Relationships>`;
}

const run = (value, properties = "") =>
  `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ""}<w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
const p = (contents, properties = "") => `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ""}${contents}</w:p>`;
const noteStyle = '<w:rStyle w:val="FootnoteReference"/>';

// A repeated reference is a Word cross-reference to the original number.
// The stored field result stays readable even before a field refresh.
function marker(number, appeared) {
  const key = `Citation${number}`;
  if (appeared.has(number)) {
    return `<w:fldSimple w:instr=" NOTEREF ${key} \\f \\h ">${run(String(number), noteStyle)}</w:fldSimple>`;
  }
  appeared.add(number);
  return `<w:bookmarkStart w:id="${number}" w:name="${key}"/><w:r><w:rPr>${noteStyle}</w:rPr><w:footnoteReference w:id="${number}"/></w:r><w:bookmarkEnd w:id="${number}"/>`;
}

function notes(refs) {
  const links = [];
  const xml = refs.map((ref, i) => {
    const number = i + 1;
    let contents = `<w:r><w:rPr>${noteStyle}</w:rPr><w:footnoteRef/></w:r>` + run(` ${ref.citation}。`);
    if (ref.excerpt) contents += run(`“${ref.excerpt}” `);
    if (ref.doi) {
      links.push([`doi${number}`, "hyperlink", `https://doi.org/${ref.doi}`]);
      contents += `<w:hyperlink r:id="doi${number}">${run(`DOI ${ref.doi}`, '<w:color w:val="21557E"/><w:u w:val="single"/>')}</w:hyperlink>`;
    }
    contents += run(` （${ref.status}）`);
    return `<w:footnote w:id="${number}">${p(contents, '<w:pStyle w:val="FootnoteText"/>')}</w:footnote>`;
  });
  return {
    links,
    data: `<w:footnotes ${ns}>
<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>
${xml.join("")}</w:footnotes>`,
  };
}

function cells(line) {
  return line.trim().replace(/^\||(?<!\\)\|$/g, "").split(/(?<!\\)\|/).map(s => s.trim().replaceAll("\\|", "|"));
}

function renderTable(rows) {
  const count = rows[0].length;
  const borders = ["top", "left", "bottom", "right", "insideH", "insideV"]
    .map(side => `<w:${side} w:val="single" w:sz="5" w:color="D9D9D9"/>`).join("");
  const padding = ["top", "left", "bottom", "right"].map(side => `<w:${side} w:w="90" w:type="dxa"/>`).join("");
  const weights = rows[0].map((_, n) => Math.min(24, Math.max(6, ...rows.slice(0, 100).map(row => row[n].length))));
  const sum = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map(weight => Math.floor(9360 * weight / sum));
  const grid = widths.map(width => `<w:gridCol w:w="${width}"/>`).join("");
  const lines = rows.map((row, i) => {
    const cellsXml = row.map((cell, n) => {
      const numeric = /^[-+−]?\d[\d,.]*%?$/.test(cell);
      const paragraph = p(run(cell, i ? "" : "<w:b/>"),
        (i ? "" : "<w:keepNext/>") + '<w:spacing w:after="0"/>' + (numeric ? '<w:jc w:val="right"/>' : ""));
      return `<w:tc><w:tcPr><w:tcW w:w="${widths[n]}" w:type="dxa"/>${i ? "" : '<w:shd w:fill="E6EBF0"/>'}<w:vAlign w:val="center"/></w:tcPr>${paragraph}</w:tc>`;
    }).join("");
    return `<w:tr>${i ? "" : "<w:trPr><w:tblHeader/></w:trPr>"}${cellsXml}</w:tr>`;
  });
  return `<w:tbl><w:tblPr><w:tblW w:w="9360" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblCellMar>${padding}</w:tblCellMar></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${lines.join("")}</w:tbl>`;
}

function paragraphs(text) {
  const lines = text.split("\n");
  const output = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line.includes("|") && lines[i + 1]?.includes("|")) {
      const header = cells(line);
      const divider = cells(lines[i + 1]);
      if (header.length >= 2 && header.length <= 32 && divider.length === header.length &&
          divider.every(s => /^:?-{3,}:?$/.test(s))) {
        const rows = [header];
        i++;
        while (lines[i + 1]?.includes("|")) {
          const row = cells(lines[i + 1]);
          if (row.length !== header.length) break;
          rows.push(row);
          i++;
        }
        output.push(renderTable(rows));
        continue;
      }
    }
    const heading = /^#{1,6}\s+/.exec(line);
    output.push(heading ? p(run(line.slice(heading[0].length), "<w:b/>"), "<w:keepNext/>") : p(run(line)));
  }
  return output.join("");
}

function renderWord(book) {
  const seen = new Set();
  const body = [p(run(book.title), '<w:pStyle w:val="Title"/>')];
  for (const entry of book.entries) {
    const markers = entry.numbers.map((n) => marker(n, seen)).join(run("，", noteStyle));
    body.push(p(run(entry.label) + markers, '<w:pStyle w:val="Heading1"/>'), paragraphs(entry.text));
  }
  const sourceNotes = notes(book.refs);
  return archive({
    "[Content_Types].xml": types,
    "_rels/.rels": rels([["doc", "officeDocument", "word/document.xml"]]),
    "word/document.xml": `<w:document ${ns}><w:body>${body.join("")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": rels([["style", "styles", "styles.xml"], ["notes", "footnotes", "footnotes.xml"]]),
    "word/styles.xml": styles,
    "word/footnotes.xml": sourceNotes.data,
    "word/_rels/footnotes.xml.rels": rels(sourceNotes.links),
  });
}

module.exports = { renderWord };
