// The chat with the AI team, used on every page that has one.

// ---------- Stages ----------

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
    const message = error || (response.status === 413 ? "This report has too much text. Upload a shorter one." : lost().message);
    throw Object.assign(new Error(message), { status: response.status });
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

// The dashboard and the Ask AI page share one chat about stocks.
const stockChat = getContext => ({
  getContext, messages: load("chat-stock", []), keep: messages => save("chat-stock", messages),
});

// getContext: gives what a question is about, such as a ticker or a report
// messages: the chat so far. keep: called to save it
// onGone: puts a report back on the server, if the server has forgotten it
function startChat({ getContext, messages, keep, onGone }) {
  let memory = load("memory", []);
  let busy = false;
  const log = $("#log");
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

  // Wrap every word, so CSS can make them appear one after another.
  function typeOut(answer) {
    const texts = document.createTreeWalker(answer, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (texts.nextNode()) nodes.push(texts.currentNode);
    let n = 0;
    for (const node of nodes) {
      if (!node.textContent.trim()) continue;
      const words = document.createDocumentFragment();
      for (const word of node.textContent.split(/(?<=\s)/)) {
        const span = add(words, "span", word, "word");
        span.style.animationDelay = Math.min(n++ * 20, 4000) + "ms";
      }
      node.replaceWith(words);
    }
  }

  function addTrace(bubble) {
    const details = add(bubble, "details", "", "trace");
    add(details, "summary", "How the team worked");
    return [details, add(details, "ol")];
  }

  function showAnswer(bubble, message, typing) {
    const answer = add(bubble, "div", "", "answer");
    answer.innerHTML = message.html; // Made safe by the server (see app.py)
    if (typing) typeOut(answer);
    (message.charts || []).forEach(spec => addChart(bubble, spec));
    const copy = add(bubble, "button", "Copy", "link copy");
    copy.type = "button";
    copy.onclick = () => navigator.clipboard.writeText(message.content)
      .then(() => toast("Copied"), () => toast("The answer could not be copied", "bad"));
  }

  function showChat() {
    log.replaceChildren();
    for (const message of messages) {
      const bubble = add(log, "article", "", message.role);
      if (message.role === "user") {
        bubble.textContent = message.content;
        continue;
      }
      showAnswer(bubble, message, false);
      const [, list] = addTrace(bubble);
      message.trace.forEach(step => showStep(list, step));
    }
    $("#starters").hidden = messages.length > 0;
    toEnd();
  }

  function showMemory() {
    $("#memory").replaceChildren();
    memory.forEach(fact => add($("#memory"), "li", fact));
    if (!memory.length) add($("#memory"), "li", "Nothing yet. Try: Remember that my favourite stock is TCS.");
    $("#forget").hidden = !memory.length;
  }

  function rest() {
    finishStages("#team", false);
    $("#working").textContent = "Waiting for a question";
  }

  function setBusy(now) {
    busy = now;
    $("#send").disabled = $("#clear").disabled = now;
  }

  async function ask(question) {
    setBusy(true);
    $("#starters").hidden = true;
    add(log, "article", question, "user");
    const bubble = add(log, "article", "", "assistant");
    const typing = add(bubble, "p", "", "typing");
    typing.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 3; i++) add(typing, "i");
    const [details, list] = addTrace(bubble);
    details.open = true;
    const trace = [];
    let answer = null;
    showTeam("Planner");
    toEnd();

    const post = () => postForSteps("/api/ask", {
      question, memory, ...getContext(),
      history: messages.map(({ role, content }) => ({ role, content })).slice(-10),
    }, step => {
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

    try {
      await post().catch(async error => {
        if (error.status !== 410 || !onGone) throw error;
        await onGone();
        await post();
      });
      if (!answer) throw new Error("The connection was lost. Ask again.");

      const message = { role: "assistant", content: answer.text, html: answer.html, charts: answer.charts, trace };
      messages.push({ role: "user", content: question }, message);
      messages.splice(0, messages.length - 20);
      keep(messages);
      details.open = false;
      showAnswer(bubble, message, true);
      bubble.append(details); // The answer goes above the trace
      log.scrollTop = bubble.offsetTop - 60;
      finishStages("#team", true);
      $("#working").textContent = "Finished";
      $("#question").value = "";
    } catch (error) {
      if (!trace.length) details.remove();
      add(bubble, "p", error.message, "message").setAttribute("role", "alert");
      rest();
      toEnd();
    }
    typing.remove();
    setBusy(false);
  }

  $("#ask").onsubmit = event => {
    event.preventDefault();
    const question = $("#question").value.trim();
    if (question && !busy) ask(question);
  };
  document.querySelectorAll("#starters button").forEach(button => {
    button.onclick = () => { if (!busy) ask(button.textContent); };
  });
  $("#clear").onclick = () => {
    messages.length = 0;
    keep(messages);
    showChat();
    rest();
  };
  $("#forget").onclick = () => { memory = []; save("memory", memory); showMemory(); };
  rest();
  showChat();
  showMemory();
  return { isBusy: () => busy, toEnd, focus: () => $("#question").focus({ preventScroll: true }) };
}
