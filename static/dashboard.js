// The dashboard: a list of companies beside one big chart.

let ticker = new URLSearchParams(location.search).get("ticker") || "RELIANCE.NS";
let period = "3mo";
let candles = null;
let request = 0; // Lets us ignore slow replies to an earlier click
let shownPrice = 0;

function showChange(element, percent) {
  element.textContent = `${percent < 0 ? "▼" : "▲"} ${number(Math.abs(percent))}%`;
  element.className = "change " + (percent < 0 ? "down" : "up");
}

function countTo(price) {
  const from = shownPrice, start = performance.now();
  const length = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 700;
  shownPrice = price;
  requestAnimationFrame(function tick(now) {
    if (shownPrice !== price) return; // A newer price has taken over
    const t = length ? Math.min(1, Math.max(0, (now - start) / length)) : 1;
    $("#price").textContent = rupees(from + (price - from) * (1 - (1 - t) ** 3));
    if (t < 1) requestAnimationFrame(tick);
  });
}

function showCandle([date, open, high, low, close, volume]) {
  $("#readout").textContent = `${niceDate(date)}: opened ${rupees(open)}, high ${rupees(high)}, `
    + `low ${rupees(low)}, closed ${rupees(close)}, ${number(volume, 0)} shares traded`;
}

async function load() {
  const mine = ++request;
  $("#stock").setAttribute("aria-busy", "true");
  document.querySelectorAll("[data-ticker]").forEach(b =>
    b.setAttribute("aria-pressed", b.dataset.ticker === ticker));
  document.querySelectorAll("[data-period]").forEach(b =>
    b.setAttribute("aria-pressed", b.dataset.period === period));
  $("#talk-about").textContent = "About " + ticker;
  history.replaceState(null, "", "?ticker=" + encodeURIComponent(ticker));

  const query = `ticker=${encodeURIComponent(ticker)}`;
  if ($("#name").dataset.ticker !== ticker) {
    $("#name").dataset.ticker = ticker;
    $("#name").textContent = ticker;
    $("#about").textContent = "";
    getJSON("/api/company?" + query).then(company => {
      if ($("#name").dataset.ticker !== company.ticker) return;
      const cap = company.market_cap_crore_inr;
      $("#name").textContent = company.company_name;
      $("#about").textContent = `${company.industry} (${company.sector})`
        + (typeof cap === "number" ? `, worth ₹${number(cap, 0)} crore` : "");
    }).catch(() => {}); // The chart is still useful without these details
  }

  try {
    const data = await getJSON(`/api/prices?${query}&period=${period}`);
    if (mine !== request) return;
    $("#message").hidden = true;
    candles = data.candles;
    countTo(data.last_close_inr);
    showChange($("#change"), data.price_change_percent);
    $("#high").textContent = rupees(data.highest_close_inr);
    $("#low").textContent = rupees(data.lowest_close_inr);
    $("#average").textContent = rupees(data.average_close_inr);
    $("#volume").textContent = number(data.average_volume_shares, 0);
    $("#source").textContent = `${niceDate(data.start_date)} to ${niceDate(data.end_date)}. `
      + `Retrieved ${data.retrieved_at}. ${data.note}`;
    drawCandles($("#chart"), candles, showCandle);
  } catch (error) {
    if (mine !== request) return;
    candles = null; // Never leave one company's numbers under another's name
    shownPrice = NaN;
    for (const id of ["price", "change", "high", "low", "average", "volume", "source", "readout", "chart"])
      $("#" + id).textContent = "";
    shownPrice = 0;
    $("#message").textContent = error.message;
    $("#message").hidden = false;
  }
  $("#stock").setAttribute("aria-busy", "false");
}

document.querySelectorAll("[data-ticker]").forEach(button => {
  button.onclick = () => { ticker = button.dataset.ticker; load(); };
  getJSON(`/api/prices?ticker=${encodeURIComponent(button.dataset.ticker)}&period=1mo`).then(data => {
    showChange(button.querySelector(".change"), data.price_change_percent);
    const closes = data.candles.map(c => c[4]);
    const high = Math.max(...closes), low = Math.min(...closes);
    const points = closes.map((c, i) =>
      `${i / (closes.length - 1) * 100},${28 - (c - low) / (high - low || 1) * 26}`);
    button.querySelector("svg").innerHTML = `<polyline pathLength="1" points="${points.join(" ")}"/>`;
  }).catch(() => { button.querySelector(".change").textContent = "No data"; });
});

document.querySelectorAll("[data-period]").forEach(button => {
  button.onclick = () => { period = button.dataset.period; load(); };
});

$("#search").onsubmit = event => {
  event.preventDefault();
  ticker = $("#ticker").value.trim().toUpperCase();
  load();
};

// The chat about this stock opens beside the chart.
const chat = startChat("stock", () => ({ ticker, period }));
$("#talk").onclick = () => {
  const open = $(".dashboard").classList.toggle("talking");
  $("#talk").textContent = open ? "Close the chat" : "Talk about this stock";
  $("#talk").setAttribute("aria-expanded", open);
  if (candles) drawCandles($("#chart"), candles, showCandle); // The chart's width changed
  if (open) chat.focus();
};

let resizing;
addEventListener("resize", () => {
  clearTimeout(resizing);
  resizing = setTimeout(() => candles && drawCandles($("#chart"), candles, showCandle), 150);
});

load();
