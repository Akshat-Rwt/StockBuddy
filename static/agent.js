// The AI Agent page: chat, the live team, and memory.

// The chat and memory stay in this browser. The server keeps neither.
const load = key => {
  try { return JSON.parse(localStorage.getItem(key)) || []; } catch { return []; }
};
const save = (key, list) => {
  try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* storage is full or off */ }
};
let chat = load("chat");
let memory = load("memory");

const add = (parent, tag, text = "", className = "") => {
  const element = document.createElement(tag);
  element.textContent = text; // Text, never HTML, so it is always safe
  element.className = className;
  parent.append(element);
  return element;
};

// ---------- The AI team ----------

function showTeam(active) {
  const roles = [...document.querySelectorAll("#team li")];
  const at = roles.findIndex(li => li.dataset.role === active);
  roles.forEach((li, i) => {
    li.className = i < at ? "done" : i === at ? "active" : "";
  });
  if (at >= 0) $("#working").textContent = `${active}: ${roles[at].dataset.task}`;
}

function finishTeam(text) {
  document.querySelectorAll("#team li").forEach(li => { li.className = text === "Finished" ? "done" : ""; });
  $("#working").textContent = text;
}

// ---------- Chat ----------

function showStep(list, step) {
  const item = add(list, "li");
  if (step.type === "plan") {
    item.textContent = step.plan ? "Planner made a plan:" : "Planner made no plan";
    if (step.plan) add(item, "pre", step.plan);
  } else if (step.type === "llm") {
    item.textContent = step.text;
  } else if (step.type === "memory") {
    item.textContent = "Remembered: " + step.facts.join("; ");
  } else if (step.type === "review") {
    item.textContent = step.problems === "" ? "Reviewer approved the answer"
      : step.problems === null ? "Reviewer could not check the answer"
      : "Reviewer: " + step.problems;
  } else if (step.type === "tool") {
    item.textContent = step.result.error ? `Tool ${step.name} failed: ${step.result.error}`
      : `Python ran ${step.name}`;
    const details = add(item, "details");
    add(details, "summary", "What went in and out");
    add(details, "pre", JSON.stringify({ arguments: step.arguments, result: step.result }, null, 2));
  }
}

function showAnswer(bubble, message, typing) {
  const answer = add(bubble, "div", "", "answer");
  answer.innerHTML = message.html; // Made safe by the server (see app.py)
  if (!typing) return;
  // Wrap every word, so CSS can make them appear one after another.
  const texts = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (texts.nextNode()) nodes.push(texts.currentNode);
  let n = 0;
  for (const node of nodes) {
    if (!node.textContent.trim()) continue;
    const words = document.createDocumentFragment();
    for (const word of node.textContent.split(/(?<=\s)/)) {
      const span = add(words, "span", word, "word");
      span.style.animationDelay = Math.min(n++ * 25, 5000) + "ms";
    }
    node.replaceWith(words);
  }
}

function showMessage(message) {
  const bubble = add($("#chat"), "article", "", message.role);
  if (message.role === "user") {
    bubble.textContent = message.content;
    return;
  }
  showAnswer(bubble, message, false);
  const details = add(bubble, "details", "", "trace");
  add(details, "summary", "How the team worked");
  const list = add(details, "ol");
  message.trace.forEach(step => showStep(list, step));
}

function showChat() {
  $("#chat").replaceChildren();
  chat.forEach(showMessage);
  $("#starters").hidden = chat.length > 0;
}

function showMemory() {
  $("#memory").replaceChildren();
  memory.forEach(fact => add($("#memory"), "li", fact));
  if (!memory.length) add($("#memory"), "li", "Nothing yet. Try: Remember that my favourite stock is TCS.", "empty");
  $("#forget").hidden = !memory.length;
}

async function ask(question) {
  $("#send").disabled = $("#clear").disabled = true;
  $("#starters").hidden = true;
  document.querySelectorAll("#tools li").forEach(li => { li.className = ""; });
  add($("#chat"), "article", question, "user");
  const bubble = add($("#chat"), "article", "", "assistant");
  const details = add(bubble, "details", "", "trace");
  details.open = true;
  add(details, "summary", "How the team worked");
  const list = add(details, "ol");
  const trace = [];
  let answer = null;
  showTeam("Planner");
  bubble.scrollIntoView({ behavior: "smooth", block: "end" });

  try {
    const response = await fetch("/api/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        question, memory,
        history: chat.map(({ role, content }) => ({ role, content })).slice(-10),
        ticker: $("#ticker").value, period: $("#period").value,
      }),
    });
    if (!response.ok) throw new Error((await response.json()).error);

    // Each line is one step. A line can arrive in pieces, so keep the unfinished end.
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let rest = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const lines = (rest + value).split("\n");
      rest = lines.pop();
      for (const line of lines) {
        const step = JSON.parse(line);
        if (step.type === "error") throw new Error(step.text);
        if (step.type === "answer") { answer = step; continue; }
        trace.push(step);
        showStep(list, step);
        if (step.next) showTeam(step.next);
        if (step.type === "tool")
          document.querySelector(`[data-tool="${CSS.escape(step.name)}"]`)?.classList.add("used");
        if (step.type === "memory") {
          memory = [...memory, ...step.facts].slice(-20);
          save("memory", memory);
          showMemory();
        }
      }
    }
    if (!answer) throw new Error("The connection was lost. Ask again.");

    const message = { role: "assistant", content: answer.text, html: answer.html, trace };
    chat = [...chat, { role: "user", content: question }, message].slice(-20);
    save("chat", chat);
    details.open = false;
    showAnswer(bubble, message, true);
    bubble.prepend(bubble.lastChild); // The answer goes above the trace
    finishTeam("Finished");
    $("#question").value = "";
  } catch (error) {
    details.open = trace.length > 0;
    if (!trace.length) details.remove();
    add(bubble, "p", error instanceof TypeError || error instanceof SyntaxError
      ? "The website could not be reached. Try again in a minute." : error.message, "message");
    finishTeam("Waiting for a question");
  }
  $("#send").disabled = $("#clear").disabled = false;
  bubble.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

$("#ask").onsubmit = event => {
  event.preventDefault();
  if (!$("#send").disabled) ask($("#question").value.trim());
};
document.querySelectorAll("#starters button").forEach(button => {
  button.onclick = () => ask(button.textContent);
});
$("#clear").onclick = () => { chat = []; save("chat", chat); showChat(); };
$("#forget").onclick = () => { memory = []; save("memory", memory); showMemory(); };

// ---------- Annual report (only where RAG is available) ----------

if ($("#report")) $("#report").onsubmit = async event => {
  event.preventDefault();
  const button = $("#report button"), status = $("#report-status");
  const form = new FormData();
  form.append("ticker", $("#ticker").value);
  form.append("pdf", $("#pdf").files[0]);
  button.disabled = true;
  status.textContent = "Reading the PDF. A long report takes a minute or more.";
  try {
    const report = await getJSON("/api/report", { method: "POST", body: form });
    status.textContent = `Added ${report.pages} pages, cut into ${report.chunks} pieces.`;
  } catch (error) {
    status.textContent = error.message;
  }
  button.disabled = false;
};

// The dashboard's link says which stock to ask about.
const link = new URLSearchParams(location.search);
if (link.get("ticker")) $("#ticker").value = link.get("ticker");
if (link.get("period")) $("#period").value = link.get("period");
showChat();
showMemory();
