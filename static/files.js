// Read an uploaded file into parts: [{label, text}, ...]. The label says where the
// text is, such as "page 6". The visitor's own browser does this, so the file itself
// never reaches the server, only its text.

const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/";
const MAX_MB = 50;
const ROWS_PER_PART = 100;

async function readFile(file, onProgress) {
  const type = file.name.split(".").pop().toLowerCase();
  const reader = { pdf: readPdf, docx: readWord, xlsx: readSheets, csv: readSheets, txt: readText }[type];
  if (!reader) throw new Error("This kind of file cannot be read. Choose a PDF, DOCX, XLSX, CSV or TXT file.");
  if (file.size > MAX_MB * 1024 * 1024) throw new Error(`This file is over ${MAX_MB} MB. Choose a smaller one.`);
  if (!file.size) throw new Error("This file is empty. Choose another one.");
  // Word and Excel files are really zip files, which all start with "PK".
  if ((type === "docx" || type === "xlsx") && await file.slice(0, 2).text() !== "PK") throw unreadable();
  const parts = (await reader(file, onProgress, type)).filter(part => part.text.trim());
  if (!parts.length) throw new Error("No text found. The file may be a scan (pictures of pages).");
  return parts;
}

const unreadable = () => new Error("This file could not be opened. It may be damaged or have a password.");

async function readPdf(file, onProgress) {
  const pdfjs = await import(PDFJS + "pdf.min.mjs").catch(() => {
    throw new Error("The PDF reader could not be loaded. Check your internet and try again.");
  });
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.mjs";
  let pdf;
  try { pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise; } catch { throw unreadable(); }
  const parts = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    onProgress(i / pdf.numPages, `Reading page ${i} of ${pdf.numPages}`);
    const page = await pdf.getPage(i);
    const { items } = await page.getTextContent();
    parts.push({ label: "page " + i, text: items.map(item => item.str + (item.hasEOL ? "\n" : "")).join("") });
    page.cleanup();
  }
  pdf.destroy();
  return parts;
}

// Give every value its column's name, so a row still makes sense on its own.
function rowsToLines(rows) {
  const filled = rows.map(row => row.map(cell => String(cell ?? "").trim())).filter(row => row.some(Boolean));
  const start = filled.findIndex(row => row.filter(Boolean).length > 1); // Skips any title above the table
  if (start < 0) return filled.map(row => row.join(" ").trim());
  const header = filled[start];
  return [
    ...filled.slice(0, start).map(row => row.join(" ").trim()),
    ...filled.slice(start + 1).map(row => row
      .map((cell, i) => cell && (header[i] ? `${header[i]}: ${cell}` : cell)).filter(Boolean).join(" | ")),
  ];
}

async function readSheets(file, onProgress, type) {
  onProgress(0.3, "Opening the table");
  await loadScript("https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js",
    "sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT");
  let book;
  try {
    book = type === "csv" ? XLSX.read(await file.text(), { type: "string", raw: true })
      : XLSX.read(await file.arrayBuffer());
  } catch { throw unreadable(); }
  const parts = [];
  for (const name of book.SheetNames) {
    const lines = rowsToLines(XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: false, defval: "" }));
    for (let i = 0; i < lines.length; i += ROWS_PER_PART)
      parts.push({ label: (type === "csv" ? "table" : "sheet " + name) + (i ? `, from row ${i + 1}` : ""),
                   text: lines.slice(i, i + ROWS_PER_PART).join("\n") });
  }
  return parts;
}

async function readWord(file, onProgress) {
  onProgress(0.3, "Opening the document");
  await loadScript("https://cdn.jsdelivr.net/npm/mammoth@1.9.0/mammoth.browser.min.js",
    "sha384-F9c4WGfCRfzaY1ngABA8Z7qHFDuWabKbcwCb2Tk3Qf4njoUVhOChtw0UrXJmSp1y");
  let html;
  try { html = (await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() })).value; } catch { throw unreadable(); }
  // DOMParser never runs scripts or loads pictures. Every heading starts a new part.
  const parts = [{ label: "start", text: "" }];
  for (const block of new DOMParser().parseFromString(html, "text/html").body.children) {
    if (/^H[1-6]$/.test(block.tagName)) parts.push({ label: `section "${block.textContent.slice(0, 60)}"`, text: "" });
    const text = block.tagName === "TABLE"
      ? rowsToLines([...block.rows].map(row => [...row.cells].map(cell => cell.textContent))).join("\n")
      : block.textContent;
    parts.at(-1).text += text + "\n";
  }
  return parts;
}

async function readText(file, onProgress) {
  onProgress(0.5, "Reading the text");
  const text = await file.text();
  if (text.includes("\0")) throw unreadable(); // Not really a text file
  return [{ label: "text", text }];
}
