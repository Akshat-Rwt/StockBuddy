// The report page: read a PDF, then chat about it.

const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/";
let report = null; // {id, name, pages, chunks}
try { report = JSON.parse(localStorage.getItem("report")); } catch { /* storage is off */ }

const chat = startChat("report", () => ({ report_id: report.id, report_name: report.name }), () => {
  forgetReport(); // The server has lost it, for example after a restart
});

function forgetReport() {
  report = null;
  try { localStorage.removeItem("report"); } catch { /* storage is off */ }
  showReport();
}

function showReport() {
  $("#drop").hidden = report !== null;
  $("#ready").hidden = report === null;
  if (report) {
    $("#file-name").textContent = report.name;
    $("#file-size").textContent = `${report.pages} pages, cut into ${report.chunks} pieces`;
    finishStages("#stages", true);
    $("#stage").textContent = "Ready. Ask a question about the report";
  } else {
    finishStages("#stages", false);
    $("#stage").textContent = "Waiting for a PDF";
  }
}

function showStage(stage, detail) {
  showStages("#stages", stage);
  $("#stage").textContent = detail;
}

// The visitor's own browser reads the PDF: it is faster than the small free server.
async function readPages(file) {
  showStage("Read", "Opening the PDF");
  let pdf;
  const pdfjs = await import(PDFJS + "pdf.min.mjs").catch(() => {
    throw new Error("The PDF reader could not be loaded. Check your internet and try again.");
  });
  pdfjs.GlobalWorkerOptions.workerSrc = PDFJS + "pdf.worker.min.mjs";
  try {
    pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  } catch {
    throw new Error("This file could not be opened. Choose a PDF that has no password.");
  }
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    showStage("Read", `Reading page ${i} of ${pdf.numPages}`);
    const page = await pdf.getPage(i);
    const { items } = await page.getTextContent();
    pages.push(items.map(item => item.str + (item.hasEOL ? "\n" : "")).join(""));
    page.cleanup();
  }
  pdf.destroy();
  return pages;
}

async function addReport(file) {
  $("#report-error").hidden = true;
  $("#drop").hidden = false;
  $("#ready").hidden = true;
  $("#pdf").disabled = true;
  $("#drop").setAttribute("aria-disabled", "true");
  $("#drop-title").textContent = "Reading " + file.name;
  let added = null;
  try {
    const pages = await readPages(file);
    showStage("Split", "Sending the text");
    await postForSteps("/api/report", { pages, old_id: oldId }, step => {
      showStage(step.stage, step.detail);
      if (step.report_id) added = step;
    });
    if (!added) throw new Error("The connection was lost. Try again.");
    chat.clear(); // The earlier chat was about another report
    report = { id: added.report_id, name: file.name, pages: added.pages, chunks: added.chunks };
    oldId = report.id;
    try { localStorage.setItem("report", JSON.stringify(report)); } catch { /* storage is off */ }
  } catch (error) {
    $("#report-error").textContent = error.message;
    $("#report-error").hidden = false;
  }
  $("#pdf").disabled = false;
  $("#pdf").value = "";
  $("#drop").removeAttribute("aria-disabled");
  $("#drop-title").textContent = "Drop a PDF here, or click to choose one";
  showReport();
  if (report) chat.focus();
}

let oldId = report?.id; // Deleted from the server once a new report is ready
$("#pdf").onchange = event => { if (event.target.files[0]) addReport(event.target.files[0]); };
// The invisible file input covers the whole box, so dropping a file needs no code.
$("#drop").ondragenter = () => $("#drop").classList.add("over");
$("#drop").ondragleave = $("#drop").ondrop = () => $("#drop").classList.remove("over");
$("#another").onclick = () => $("#pdf").click();
showReport();
