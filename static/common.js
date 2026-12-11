// Helpers shared by every page.

const $ = selector => document.querySelector(selector);
const number = (n, digits = 2) =>
  n.toLocaleString("en-IN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const rupees = n => "₹" + number(n);
const niceDate = text => new Date(text + "T00:00").toLocaleDateString(
  "en-IN", { day: "numeric", month: "short", year: "numeric" });

async function getJSON(url, options) {
  let data;
  try {
    const response = await fetch(url, options);
    data = await response.json();
  } catch {
    throw new Error("The website could not be reached. Try again in a minute.");
  }
  if (data.error) throw new Error(data.error);
  return data;
}

// Draw a candlestick chart. Each candle is [date, open, high, low, close, volume].
// onPoint, if given, is called with the candle being pointed at.
function drawCandles(box, candles, onPoint) {
  const width = box.clientWidth, height = box.clientHeight;
  const right = 64, bottom = 24, top = 8;
  const high = Math.max(...candles.map(c => c[2]));
  const low = Math.min(...candles.map(c => c[3]));
  const step = (width - right) / candles.length;
  const x = i => (i + 0.5) * step;
  const y = price => top + (high - price) / (high - low || 1) * (height - top - bottom);
  const body = Math.max(1.5, Math.min(step * 0.62, 22));

  let svg = "";
  for (let i = 0; i < 4; i++) {
    const price = low + (high - low) * i / 3;
    svg += `<line class="grid" x1="0" x2="${width - right}" y1="${y(price)}" y2="${y(price)}"/>
      <text x="${width - right + 8}" y="${y(price) + 4}">${number(price, 0)}</text>`;
  }
  candles.forEach(([date, open, hi, lo, close], i) => {
    const up = close >= open;
    const bodyTop = y(Math.max(open, close));
    const bodyHeight = Math.max(1, y(Math.min(open, close)) - bodyTop);
    // Rising candles are hollow and falling ones filled, so colour is not the only clue.
    svg += `<g class="${up ? "up" : "down"}" style="animation-delay:${Math.round(i / candles.length * 900)}ms">
      <line x1="${x(i)}" x2="${x(i)}" y1="${y(hi)}" y2="${y(lo)}"/>
      <rect x="${x(i) - body / 2}" y="${bodyTop}" width="${body}" height="${bodyHeight}"/></g>`;
  });
  const last = candles.length - 1;
  svg += `<text x="0" y="${height - 4}">${niceDate(candles[0][0])}</text>
    <text x="${width - right}" y="${height - 4}" text-anchor="end">${niceDate(candles[last][0])}</text>`;
  if (onPoint) svg += `<line class="cross" x1="-9" x2="-9" y1="0" y2="${height - bottom}"/>`;

  box.innerHTML = `<svg width="${width}" height="${height}" role="img"
    aria-label="Candlestick chart from ${niceDate(candles[0][0])} to ${niceDate(candles[last][0])}">${svg}</svg>`;

  if (onPoint) {
    const cross = box.querySelector(".cross");
    let at = last;
    const point = i => {
      at = Math.max(0, Math.min(last, i));
      cross.setAttribute("x1", x(at));
      cross.setAttribute("x2", x(at));
      onPoint(candles[at]);
    };
    box.tabIndex = 0;
    box.onpointermove = e => point(Math.floor((e.clientX - box.getBoundingClientRect().left) / step));
    box.onkeydown = e => {
      const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (move) { e.preventDefault(); point(at + move); }
    };
    onPoint(candles[last]);
  }
}
