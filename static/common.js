// Helpers shared by every page.

const $ = selector => document.querySelector(selector);
const number = (n, digits = 2) =>
  n.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const rupees = n => "₹" + number(n);
const niceDate = text => new Date(text + "T00:00").toLocaleDateString(
  "en-IN", { day: "numeric", month: "short", year: "numeric" });

// Saved in this browser only. Storage can be full or turned off.
function load(key, otherwise) {
  try { return JSON.parse(localStorage.getItem(key)) ?? otherwise; } catch { return otherwise; }
}
function save(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* not saved */ }
}

// Add an element. It takes text, never HTML, so it is always safe.
function add(parent, tag, text = "", className = "") {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = className;
  parent.append(element);
  return element;
}

function toast(text, kind = "good") {
  const note = add($("#toasts"), "p", text, kind);
  setTimeout(() => note.remove(), 5000);
}

async function getJSON(url, data) {
  let response, reply;
  try {
    response = await fetch(url, data && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    reply = await response.json();
  } catch {
    throw new Error("The website could not be reached. Try again in a minute.");
  }
  if (reply.error) throw Object.assign(new Error(reply.error), { status: response.status });
  return reply;
}

// ---------- Theme and menu ----------

function showTheme() {
  $("#theme").setAttribute("aria-pressed", document.documentElement.dataset.theme === "dark");
}
$("#theme").onclick = () => {
  const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("theme", theme); } catch { /* not saved */ }
  showTheme();
  document.dispatchEvent(new Event("themechange")); // Charts repaint in the new colours
};
showTheme();

$("#menu").onclick = () => {
  const open = $("#nav").classList.toggle("open");
  $("#menu").setAttribute("aria-expanded", open);
};
