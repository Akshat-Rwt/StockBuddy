// The report workspace: upload, summary, chat and charts.

// ---------- Reports are saved in this browser's own database ----------

const database = new Promise((resolve, reject) => {
  const opening = indexedDB.open("stockbuddy", 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore("reports", { keyPath: "key" });
  opening.onsuccess = () => resolve(opening.result);
  opening.onerror = () => reject(opening.error);
});

async function inDatabase(mode, action) {
  const store = (await database).transaction("reports", mode).objectStore("reports");
  return new Promise((resolve, reject) => {
    const asking = action(store);
    asking.onsuccess = () => resolve(asking.result);
    asking.onerror = () => reject(asking.error);
  });
}

const keepReport = report => inDatabase("readwrite", store => store.put(report))
  .catch(() => toast("This browser could not save the report", "bad"));

// ---------- The list ----------

let reports = []; // Each is {key, id, name, size, added, parts, chunks, summary, chat}
let current = null;
let chat = null;
let uploading = false;
const size = bytes => bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : `${(bytes / 1e6).toFixed(1)} MB`;

function showList() {
  $("#list").replaceChildren();
  for (const report of reports) {
    const button = add(add($("#list"), "li"), "button");
    button.setAttribute("aria-pressed", report === current);
    add(button, "b", report.name);
    add(button, "small", new Date(report.added).toLocaleDateString("en-IN", { day: "numeric", month: "short" })
      + ", " + size(report.size));
    button.onclick = () => openReport(report);
  }
  if (!reports.length) add($("#list"), "li", "None yet", "fine");
}

// Changing report during an answer would put the answer in the wrong chat.
function mustWait() {
  const wait = uploading || chat?.isBusy();
  if (wait) toast(uploading ? "Wait until the report is ready" : "Wait for the answer to finish", "bad");
  return wait;
}

// ---------- Upload ----------

function showUpload() {
  current = null;
  $("#report").hidden = true;
  $("#upload").hidden = $("#drop").hidden = false;
  $("#progress").hidden = $("#upload-error").hidden = true;
  showList();
}

function showProgress(stage, percent, text) {
  showStages("#stages", stage);
  $("#bar").value = percent;
  $("#stage").textContent = text;
}

// Send a report's text to the server, which prepares it for searching.
async function sendReport(report, onStep = () => {}) {
  let ready = null;
  await postForSteps("/api/report", { parts: report.parts }, step => {
    onStep(step);
    if (step.report_id) ready = step;
  });
  if (!ready) throw new Error("The connection was lost. Try again.");
  Object.assign(report, { id: ready.report_id, chunks: ready.chunks });
}

async function upload(file) {
  uploading = true;
  $("#drop").hidden = $("#upload-error").hidden = true;
  $("#progress").hidden = false;
  $("#file-name").textContent = file.name;
  $("#file-size").textContent = size(file.size);
  let report = null;
  try {
    showProgress("Read", 5, "Opening the file");
    const parts = await readFile(file, (done, text) => showProgress("Read", 5 + done * 55, text));
    report = { key: crypto.randomUUID(), name: file.name, size: file.size, added: Date.now(), parts, summary: null, chat: [] };
    showProgress("Split", 65, "Sending the text");
    await sendReport(report, step => showProgress(step.stage, { Split: 70, Index: 80 }[step.stage] || 100, step.detail));
    await keepReport(report);
    reports.unshift(report);
  } catch (error) {
    report = null;
    $("#upload-error").textContent = error.message;
    $("#upload-error").hidden = false;
    $("#drop").hidden = false;
    $("#progress").hidden = true;
  }
  uploading = false;
  $("#file").value = "";
  if (report) {
    toast("Report ready");
    openReport(report);
    summarise(report);
  }
}

$("#file").onchange = event => { if (event.target.files[0]) upload(event.target.files[0]); };
// The invisible file input covers the whole box, so dropping a file needs no code.
$("#drop").ondragenter = () => $("#drop").classList.add("over");
$("#drop").ondragleave = $("#drop").ondrop = () => $("#drop").classList.remove("over");
$("#new").onclick = () => { if (!mustWait()) showUpload(); };

// ---------- One report ----------

// The free server forgets reports when it restarts, so give it back if needed.
async function withReport(report, action) {
  try { return await action(); } catch (error) {
    if (error.status !== 410) throw error;
    await sendReport(report);
    await keepReport(report);
    return action();
  }
}

function showView(view) {
  for (const name of ["summary", "chat", "charts"]) {
    $("#view-" + name).hidden = name !== view;
    document.querySelector(`[data-view=${name}]`).setAttribute("aria-pressed", name === view);
  }
  if (view === "charts") showCharts();
  if (view === "chat") chat.toEnd();
}
document.querySelectorAll("[data-view]").forEach(button => { button.onclick = () => showView(button.dataset.view); });

function openReport(report) {
  if (mustWait()) return;
  current = report;
  $("#upload").hidden = true;
  $("#report").hidden = false;
  $("#report-name").textContent = report.name;
  $("#report-about").textContent = `${size(report.size)}, ${report.chunks} searchable ${report.chunks === 1 ? "piece" : "pieces"}, added ${new Date(report.added).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}`;
  chat = startChat({
    getContext: () => ({ report_id: report.id, report_name: report.name }),
    messages: report.chat,
    keep: () => keepReport(report),
    onGone: async () => { await sendReport(report); await keepReport(report); },
  });
  showList();
  showSummary();
  showView("summary");
  if (innerWidth <= 720) $("#report").scrollIntoView(); // Phones show it below the list
}

function showSummary() {
  const view = $("#view-summary"), report = current;
  view.replaceChildren();
  if (report.summarising) {
    add(view, "p", "The AI is reading your report and writing a summary…", "working");
    for (let i = 0; i < 6; i++) add(view, "p", "", "value line");
  } else if (report.summary) {
    const text = add(view, "div", "", "answer");
    text.innerHTML = report.summary.html; // Made safe by the server (see app.py)
    report.summary.charts.forEach(spec => addChart(view, spec));
    add(view, "p", "Written by AI from your report. Check important figures in the report itself.", "fine");
  } else {
    if (report.error) add(view, "p", report.error, "message").setAttribute("role", "alert");
    else add(view, "p", "This report has no summary yet.");
    const button = add(view, "button", "Write a summary", "primary");
    button.onclick = () => summarise(report);
  }
}

async function summarise(report) {
  report.summarising = true;
  report.error = null;
  if (report === current) showSummary();
  try {
    report.summary = await withReport(report, () => getJSON("/api/report/summary", { report_id: report.id }));
  } catch (error) {
    report.error = error.message;
  }
  delete report.summarising;
  if (reports.includes(report)) await keepReport(report); // It may have been deleted meanwhile
  if (report === current) showSummary();
}

function allCharts(report) {
  return [...report.summary?.charts || [], ...report.chat.flatMap(message => message.charts || [])];
}

function showCharts() {
  const view = $("#view-charts");
  view.replaceChildren();
  const charts = allCharts(current);
  charts.forEach(spec => addChart(view, spec));
  if (!charts.length) add(view, "p", "No charts yet. In Chat, ask for one, such as: Show the revenue growth in a chart.");
}

$("#delete").onclick = async () => {
  if (mustWait() || !confirm(`Delete "${current.name}", its summary and its chat?`)) return;
  const report = current;
  reports = reports.filter(other => other !== report);
  await inDatabase("readwrite", store => store.delete(report.key)).catch(() => {});
  getJSON("/api/report/delete", { report_id: report.id }).catch(() => {});
  toast("Report deleted");
  showUpload();
};

$("#download").onclick = () => {
  const { name, summary, chat } = current;
  const text = [`# ${name}`, summary?.text, ...chat.map(m => m.role === "user" ? `## ${m.content}` : m.content),
    ...allCharts(current).filter(c => c.series).map(c => [`## Chart: ${c.title}`, "",
      `| | ${c.series.map(s => `${s.name || "Value"} ${c.unit}`).join(" | ")} |`, `|---|${"---|".repeat(c.series.length)}`,
      ...c.xAxis.map((label, i) => `| ${label} | ${c.series.map(s => s.data[i] ?? "").join(" | ")} |`)].join("\n")),
    "*Made with AI by StockBuddy. Not investment advice.*"].filter(Boolean).join("\n\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
  link.download = name.replace(/\.\w+$/, "") + " analysis.md";
  link.click();
  URL.revokeObjectURL(link.href);
};

inDatabase("readonly", store => store.getAll()).then(saved => {
  reports = saved.sort((a, b) => b.added - a.added);
  reports.forEach(report => { delete report.summarising; }); // The page was closed meanwhile
  showList();
}, () => toast("This browser cannot save reports", "bad"));
showUpload();
