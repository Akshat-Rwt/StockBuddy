// The chat with the AI team. The dashboard and the report page both use it.

// ---------- Stages, shown as candlesticks ----------

function showStages(list, active) {
  const stages = [...document.querySelectorAll(list + " li")];
  const at = stages.findIndex(li => li.dataset.stage === active);
  stages.forEach((li, i) => {
    li.className = i < at ? "done" : i === at ? "active" : "";
  });
  return stages[at]?.dataset.task;
}

function finishStages(list, done) {
  document.querySelectorAll(list + " li").forEach(li => { li.className = done ? "done" : ""; });
}

// ---------- Talking to the server ----------

// Send data, then call onStep for every line of JSON that comes back.
async function postForSteps(url, data, onStep) {
  let response;
  const lost = () => new Error("The website could not be reached. Try again in a minute.");
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  } catch { throw lost(); }
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    const problem = new Error(error || (response.status === 413 ? "This report is too long." : lost().message));
    problem.status = response.status;
    throw problem;
  }
  // A line can arrive in pieces, so keep the unfinished end for later.
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read().catch(() => { throw lost(); });
    if (done) return;
    const lines = (rest + value).split("\n");
    rest = lines.pop();
    for (const line of lines) {
      const step = JSON.parse(line);
      if (step.type === "error") throw new Error(step.text);
      onStep(step);
    }
  }
}

// ---------- The chat ----------

// name: keeps each page's chat separate
// getContext: gives what the question is about, such as a ticker or a report
// onGone: called if the server no longer has the report
function startChat(name, getContext, onGone) {
  // The chat and memory stay in this browser. The server keeps neither.
  const load = key => {
    try { return JSON.parse(localStorage.getItem(key)) || []; } catch { return []; }
  };
  const save = (key, list) => {
    try { localStorage.setItem(key, JSON.stringify(list)); } catch { /* storage is full or off */ }
  };
  const chatKey = "chat-" + name;
  let chat = load(chatKey);
  let memory = load("memory");
  const log = $("#log");

  const add = (parent, tag, text = "", className = "") => {
    const element = document.createElement(tag);
    element.textContent = text; // Text, never HTML, so it is always safe
    element.className = className;
    parent.append(element);
    return element;
  };
  const toEnd = () => { log.scrollTop = log.scrollHeight; };

  function showTeam(role) {
    $("#working").textContent = `${role}: ${showStages("#team", role)}`;
  }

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

  function addTrace(bubble) {
    const details = add(bubble, "details", "", "trace");
    add(details, "summary", "How the team worked");
    return [details, add(details, "ol")];
  }

  function showChat() {
    log.replaceChildren();
    for (const message of chat) {
      const bubble = add(log, "article", "", message.role);
      if (message.role === "user") {
        bubble.textContent = message.content;
        continue;
      }
      showAnswer(bubble, message, false);
      const [, list] = addTrace(bubble);
      message.trace.forEach(step => showStep(list, step));
    }
    $("#starters").hidden = chat.length > 0;
    toEnd();
  }

  function showMemory() {
    $("#memory").replaceChildren();
    memory.forEach(fact => add($("#memory"), "li", fact));
    if (!memory.length) add($("#memory"), "li", "Nothing yet. Try: Remember that my favourite stock is TCS.");
    $("#forget").hidden = !memory.length;
  }

  function clear() {
    chat = [];
    save(chatKey, chat);
    showChat();
    finishStages("#team", false);
    $("#working").textContent = "Waiting for a question";
  }

  // While an answer is on its way, nothing may change what it is about.
  function setBusy(busy) {
    for (const id of ["send", "clear", "another"])
      if ($("#" + id)) $("#" + id).disabled = busy;
  }

  async function ask(question) {
    setBusy(true);
    $("#starters").hidden = true;
    add(log, "article", question, "user");
    const bubble = add(log, "article", "", "assistant");
    const [details, list] = addTrace(bubble);
    details.open = true;
    const trace = [];
    let answer = null;
    showTeam("Planner");
    toEnd();

    try {
      const history = chat.map(({ role, content }) => ({ role, content })).slice(-10);
      await postForSteps("/api/ask", { question, memory, history, ...getContext() }, step => {
        if (step.type === "answer") { answer = step; return; }
        trace.push(step);
        showStep(list, step);
        if (step.next) showTeam(step.next);
        if (step.type === "memory") {
          memory = [...memory, ...step.facts].slice(-20);
          save("memory", memory);
          showMemory();
        }
        toEnd();
      });
      if (!answer) throw new Error("The connection was lost. Ask again.");

      const message = { role: "assistant", content: answer.text, html: answer.html, trace };
      chat = [...chat, { role: "user", content: question }, message].slice(-20);
      save(chatKey, chat);
      details.open = false;
      showAnswer(bubble, message, true);
      bubble.prepend(bubble.lastChild); // The answer goes above the trace
      log.scrollTop = bubble.offsetTop - 8;
      finishStages("#team", true);
      $("#working").textContent = "Finished";
      $("#question").value = "";
    } catch (error) {
      if (!trace.length) details.remove();
      add(bubble, "p", error.message, "message").setAttribute("role", "alert");
      finishStages("#team", false);
      $("#working").textContent = "Waiting for a question";
      toEnd();
      if (error.status === 410) {
        $("#report-error").textContent = error.message;
        $("#report-error").hidden = false;
        onGone();
      }
    }
    setBusy(false);
  }

  $("#ask").onsubmit = event => {
    event.preventDefault();
    const question = $("#question").value.trim();
    if (question && !$("#send").disabled) ask(question);
  };
  document.querySelectorAll("#starters button").forEach(button => {
    button.onclick = () => { if (!$("#send").disabled) ask(button.textContent); };
  });
  $("#clear").onclick = clear;
  $("#forget").onclick = () => { memory = []; save("memory", memory); showMemory(); };
  showChat();
  showMemory();
  return { clear, focus: () => { $("#question").focus(); toEnd(); } };
}
