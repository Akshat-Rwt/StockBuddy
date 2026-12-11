// The dashboard: one stock in detail, beside a watchlist.

let ticker = new URLSearchParams(location.search).get("ticker") || load("ticker", "RELIANCE.NS");
let period = "3mo";
let name = ""; // The company on show
let request = 0; // Lets us ignore slow replies to an earlier click
let shownPrice = 0;

const VALUES = ["price", "day-change", "updated", "change", "source", "high", "low", "average", "volume"];
const COMPANY_VALUES = ["name", "about", "year-high", "year-low", "pe", "cap"];
const clear = ids => ids.forEach(id => { $("#" + id).textContent = ""; });

function showChange(element, percent, amount) {
  element.textContent = `${percent < 0 ? "▼" : "▲"} ${amount == null ? "" : rupees(Math.abs(amount)) + " "}${number(Math.abs(percent))}%`;
  element.className = "change " + (percent < 0 ? "down" : "up");
}

function countTo(price) {
  const from = shownPrice, start = performance.now(), length = calm ? 0 : 700;
  shownPrice = price;
  requestAnimationFrame(function tick(now) {
    if (shownPrice !== price) return; // A newer price has taken over
    const t = length ? Math.min(1, Math.max(0, (now - start) / length)) : 1;
    $("#price").textContent = rupees(from + (price - from) * (1 - (1 - t) ** 3));
    if (t < 1) requestAnimationFrame(tick);
  });
}

// ---------- The stock ----------

async function showCompany() {
  const mine = ticker;
  clear(COMPANY_VALUES);
  $("#market").hidden = true;
  $("#symbol").textContent = ticker;
  $("#drawer-title").textContent = "Ask AI about " + ticker;
  name = ticker;
  let company = {};
  try { company = await getJSON("/api/company?ticker=" + encodeURIComponent(ticker)); } catch { /* shown as "Not available" */ }
  if (mine !== ticker) return;
  const amount = (value, show) => typeof value === "number" ? show(value) : "Not available";
  name = company.company_name || ticker;
  $("#name").textContent = name;
  $("#about").textContent = company.industry || "";
  $("#market").hidden = company.market_is_open == null;
  $("#market").textContent = company.market_is_open ? "Market open" : "Market closed";
  $("#market").classList.toggle("up", Boolean(company.market_is_open));
  $("#year-high").textContent = amount(company.highest_in_52_weeks_inr, rupees);
  $("#year-low").textContent = amount(company.lowest_in_52_weeks_inr, rupees);
  $("#pe").textContent = amount(company.price_to_earnings, n => number(n));
  $("#cap").textContent = amount(company.market_cap_crore_inr, n => `₹${number(n, 0)} crore`);
}

async function showPrices() {
  const mine = ++request;
  $("#stock").setAttribute("aria-busy", "true");
  document.querySelectorAll("[data-period]").forEach(b => b.setAttribute("aria-pressed", b.dataset.period === period));
  try {
    const data = await getJSON(`/api/prices?ticker=${encodeURIComponent(ticker)}&period=${period}`);
    if (mine !== request) return;
    $("#message").hidden = true;
    const [before, last] = data.candles.slice(-2).map(c => c[4]);
    countTo(data.last_close_inr);
    showChange($("#day-change"), (last - before) / before * 100, last - before);
    showChange($("#change"), data.price_change_percent);
    $("#updated").textContent = "Updated " + data.retrieved_at;
    $("#high").textContent = rupees(data.highest_close_inr);
    $("#low").textContent = rupees(data.lowest_close_inr);
    $("#average").textContent = rupees(data.average_close_inr);
    $("#volume").textContent = number(data.average_volume_shares, 0);
    $("#source").textContent = `${niceDate(data.start_date)} to ${niceDate(data.end_date)}. ${data.note}`;
    save("ticker", ticker);
    await drawInto($("#chart"), () => priceOptions(data.candles));
  } catch (error) {
    if (mine !== request) return;
    // Never leave one company's numbers under another's name.
    shownPrice = -1;
    clear(VALUES);
    shownPrice = 0;
    if (window.echarts) echarts.getInstanceByDom($("#chart"))?.clear();
    $("#message").textContent = error.message;
    $("#message").hidden = false;
  }
  if (mine === request) $("#stock").setAttribute("aria-busy", "false");
}

function showStock(newTicker) {
  ticker = newTicker;
  shownPrice = 0;
  clear(VALUES);
  if (window.echarts) echarts.getInstanceByDom($("#chart"))?.clear();
  history.replaceState(null, "", "?ticker=" + encodeURIComponent(ticker));
  showWatchlistState();
  showCompany();
  showPrices();
}

document.querySelectorAll("[data-period]").forEach(button => {
  button.onclick = () => { period = button.dataset.period; showPrices(); };
});

// ---------- Search ----------

const suggest = words => getJSON("/api/search?q=" + encodeURIComponent(words)).catch(() => ({}));
let typing;
$("#ticker").oninput = () => {
  clearTimeout(typing);
  typing = setTimeout(async () => {
    const found = await suggest($("#ticker").value.trim());
    $("#suggestions").replaceChildren();
    for (const [symbol, company] of Object.entries(found)) add($("#suggestions"), "option", company).value = symbol;
  }, 300);
};
$("#search").onsubmit = async event => {
  event.preventDefault();
  clearTimeout(typing);
  const words = $("#ticker").value.trim();
  let found = words.toUpperCase();
  if (!/\.(NS|BO)$/.test(found)) { // A name, not a ticker: use the best match
    const button = $("#search button");
    button.disabled = true;
    const matches = Object.keys(await suggest(words));
    button.disabled = false;
    found = matches.find(symbol => symbol.endsWith(".NS")) || matches[0];
    if (!found) return toast(`No Indian company found for "${words}"`, "bad");
  }
  $("#ticker").value = "";
  showStock(found);
};

// ---------- Watchlist ----------

const watchlist = load("watchlist", JSON.parse($("#watchlist").dataset.start));

function showWatchlistState() {
  document.querySelectorAll("#watchlist button").forEach(b => b.setAttribute("aria-pressed", b.dataset.ticker === ticker));
  const saved = ticker in watchlist;
  $("#star").setAttribute("aria-pressed", saved);
  $("#star").textContent = saved ? "Remove from watchlist" : "Add to watchlist";
}

function showWatchlist() {
  const list = $("#watchlist");
  list.replaceChildren();
  for (const [symbol, company] of Object.entries(watchlist)) {
    const button = add(add(list, "li"), "button");
    button.dataset.ticker = symbol;
    button.onclick = () => showStock(symbol);
    const title = add(button, "span");
    add(title, "b", company);
    add(title, "small", symbol);
    const spark = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    spark.setAttribute("viewBox", "0 0 100 30");
    spark.setAttribute("preserveAspectRatio", "none");
    spark.setAttribute("aria-hidden", "true");
    button.append(spark);
    const figures = add(button, "span", "", "figures");
    const price = add(figures, "b", "", "value");
    const change = add(figures, "span");
    getJSON(`/api/prices?ticker=${encodeURIComponent(symbol)}&period=1mo`).then(data => {
      price.textContent = rupees(data.last_close_inr);
      showChange(change, data.price_change_percent);
      const closes = data.candles.map(c => c[4]);
      const high = Math.max(...closes), low = Math.min(...closes);
      const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
      line.setAttribute("points", closes.map((c, i) =>
        `${i / (closes.length - 1) * 100},${28 - (c - low) / (high - low || 1) * 26}`).join(" "));
      spark.classList.add(data.price_change_percent < 0 ? "down" : "up");
      spark.append(line);
    }).catch(() => { price.textContent = "No data"; });
  }
  if (!list.children.length) add(list, "li", "Empty. Open a stock, then choose Add to watchlist.", "fine");
  showWatchlistState();
}

$("#star").onclick = () => {
  const saved = ticker in watchlist;
  if (saved) delete watchlist[ticker]; else watchlist[ticker] = name;
  save("watchlist", watchlist);
  showWatchlist();
  toast(saved ? "Removed from your watchlist" : "Added to your watchlist");
};

// ---------- Chat ----------

const chat = startChat(stockChat(() => ({ ticker, period })));
function openChat(open) {
  $("#drawer").classList.toggle("open", open);
  $("#drawer").inert = !open;
  if (open) { chat.toEnd(); chat.focus(); } else $("#talk").focus();
}
$("#talk").onclick = () => openChat(true);
$("#close").onclick = () => openChat(false);
$("#drawer").onkeydown = event => { if (event.key === "Escape") openChat(false); };

showWatchlist();
showStock(ticker);
