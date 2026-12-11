// Charts, drawn with Apache ECharts.

const ECHARTS = "https://cdn.jsdelivr.net/npm/echarts@5.6.0/dist/echarts.min.js";
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const colour = name => getComputedStyle(document.documentElement).getPropertyValue("--" + name).trim();
const PALETTE = ["#3b82f6", "#f59e0b", "#06b6d4", "#ec4899", "#8b5cf6", "#84cc16"];

// Load a script the first time it is needed.
const scripts = {};
function loadScript(url, integrity) {
  return scripts[url] ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    Object.assign(script, { src: url, integrity, crossOrigin: "anonymous", onload: resolve });
    script.onerror = () => {
      delete scripts[url]; // So it can be tried again
      reject(new Error("Part of the website could not be loaded. Check your internet and try again."));
    };
    document.head.append(script);
  });
}

// ---------- Keeping charts the right size and colour ----------

const charts = new Map(); // element -> function that makes its ECharts options
function paint(box) {
  if (!box.clientWidth) return; // Hidden, for example in another tab. Painted once shown.
  (echarts.getInstanceByDom(box) || echarts.init(box)).setOption(
    { animation: !calm, animationDuration: 700, textStyle: { fontFamily: "inherit" }, ...charts.get(box)() }, true);
}
const watcher = new ResizeObserver(entries => {
  for (const { target } of entries) {
    const chart = echarts.getInstanceByDom(target);
    if (!target.isConnected) {
      chart?.dispose();
      charts.delete(target);
      watcher.unobserve(target);
    } else if (!chart) paint(target);
    else if (target.clientWidth) chart.resize();
  }
});
document.addEventListener("themechange", () => [...charts.keys()].forEach(paint));

async function drawInto(box, makeOptions) {
  await loadScript(ECHARTS, "sha384-pPi0zxBAoDu6+JXW/C68UZLvBUUtU+7zonhif43rqj7pxsGyqyqzcian2Rj37Rss");
  charts.set(box, makeOptions);
  watcher.observe(box);
  paint(box);
}

const tooltip = () => ({
  trigger: "axis", backgroundColor: colour("card"), borderColor: colour("line"),
  textStyle: { color: colour("text"), fontSize: 13 }, confine: true,
});
const axis = () => ({
  axisLine: { lineStyle: { color: colour("line") } }, axisTick: { show: false },
  axisLabel: { color: colour("soft"), hideOverlap: true }, splitLine: { lineStyle: { color: colour("line") } },
});

// ---------- Stock prices ----------

// Each candle is [date, open, high, low, close, volume].
function priceOptions(candles) {
  const up = colour("up"), down = colour("down");
  const dates = candles.map(c => c[0]);
  return {
    grid: [{ left: 30, right: 60, top: 12, height: "58%" }, { left: 30, right: 60, top: "70%", height: "13%" }],
    tooltip: {
      ...tooltip(), axisPointer: { type: "cross" },
      formatter: ([{ dataIndex }]) => {
        const [date, open, high, low, close, volume] = candles[dataIndex];
        return `<b>${niceDate(date)}</b><br>Open ${rupees(open)}<br>High ${rupees(high)}<br>Low ${rupees(low)}`
          + `<br>Close <b>${rupees(close)}</b><br>Volume ${number(volume, 0)}`;
      },
    },
    axisPointer: { link: [{ xAxisIndex: "all" }], label: { backgroundColor: colour("soft") } },
    xAxis: [
      { ...axis(), type: "category", data: dates, splitLine: { show: false }, axisLabel: { show: false } },
      { ...axis(), type: "category", data: dates, gridIndex: 1, splitLine: { show: false },
        axisLabel: { color: colour("soft"), hideOverlap: true, formatter: niceDate } },
    ],
    yAxis: [
      { ...axis(), scale: true, position: "right", axisLine: { show: false } },
      { gridIndex: 1, axisLabel: { show: false }, axisTick: { show: false }, axisLine: { show: false }, splitLine: { show: false } },
    ],
    dataZoom: [
      { type: "inside", xAxisIndex: [0, 1], zoomOnMouseWheel: "ctrl" },
      { type: "slider", xAxisIndex: [0, 1], bottom: 4, height: 22, borderColor: colour("line"), labelFormatter: "",
        textStyle: { color: colour("soft") }, fillerColor: colour("accent") + "26", handleStyle: { color: colour("accent") } },
    ],
    series: [
      { type: "candlestick", data: candles.map(([, open, high, low, close]) => [open, close, low, high]),
        itemStyle: { color: up, color0: down, borderColor: up, borderColor0: down } },
      { type: "bar", xAxisIndex: 1, yAxisIndex: 1, data: candles.map(([, open, , , close, volume]) =>
        ({ value: volume, itemStyle: { color: close >= open ? up : down, opacity: 0.45 } })) },
    ],
  };
}

// ---------- Charts from the AI (already checked by charts.py) ----------

function specOptions({ type, xAxis, series, unit }) {
  const value = n => n == null ? "–" : n.toLocaleString("en-IN") + (unit ? " " + unit : "");
  const base = {
    color: PALETTE, tooltip: { ...tooltip(), valueFormatter: value },
    legend: { show: series.length > 1, textStyle: { color: colour("soft") }, type: "scroll" },
  };
  if (type === "pie" || type === "donut") return {
    ...base,
    tooltip: { ...base.tooltip, trigger: "item" },
    series: [{
      type: "pie", radius: type === "donut" ? ["45%", "70%"] : "70%",
      data: xAxis.map((name, i) => ({ name, value: series[0].data[i] })),
      label: { color: colour("text"), formatter: "{b}\n{d}%" },
      itemStyle: { borderColor: colour("card"), borderWidth: 2 },
    }],
  };
  return {
    ...base,
    grid: { left: 8, right: 16, top: series.length > 1 ? 40 : 30, bottom: 8, containLabel: true },
    xAxis: { ...axis(), type: "category", data: xAxis, splitLine: { show: false } },
    yAxis: { ...axis(), type: "value", scale: type === "line", name: unit, nameTextStyle: { color: colour("soft"), align: "left" },
             axisLabel: { color: colour("soft"), formatter: n => n.toLocaleString("en-IN") } },
    series: series.map(({ name, data }) => ({
      name, data, type: type === "bar" ? "bar" : "line", barMaxWidth: 48, symbolSize: 8,
      areaStyle: type === "area" ? { opacity: 0.15 } : undefined, emphasis: { focus: "series" },
      itemStyle: type === "bar" ? { borderRadius: [4, 4, 0, 0] } : undefined,
    })),
  };
}

// Add one of the AI's charts, with the figures behind it.
function addChart(parent, spec) {
  const figure = add(parent, "figure", "", "chart");
  add(figure, "h4", spec.title);
  const failed = error => { box.className = ""; box.textContent = error.message; };
  let box;

  if (spec.type === "kpi") {
    const cards = add(figure, "dl", "", "stats");
    spec.xAxis.forEach((label, i) => {
      const card = add(cards, "div", "", "card");
      add(card, "dt", label);
      add(card, "dd", `${spec.series[0].data[i].toLocaleString("en-IN")} ${spec.unit}`);
    });
  } else {
    box = add(figure, "div", "", "chart-box");
    box.setAttribute("role", "img");
    box.setAttribute("aria-label", spec.title);
    if (spec.type === "candlestick")
      getJSON(`/api/prices?ticker=${encodeURIComponent(spec.ticker)}&period=${spec.period}`)
        .then(data => drawInto(box, () => priceOptions(data.candles))).catch(failed);
    else drawInto(box, () => specOptions(spec)).catch(failed);
  }

  if (spec.explanation) add(figure, "p", spec.explanation);
  if (spec.source) add(figure, "small", "Source: " + spec.source);
  if (spec.series && spec.type !== "kpi") {
    const details = add(figure, "details");
    add(details, "summary", "See the figures");
    const table = add(add(details, "div", "", "scroll"), "table");
    const head = add(add(table, "thead"), "tr");
    add(head, "th", spec.unit);
    spec.series.forEach(s => add(head, "th", s.name || "Value"));
    const body = add(table, "tbody");
    spec.xAxis.forEach((label, i) => {
      const row = add(body, "tr");
      add(row, "th", label);
      spec.series.forEach(s => add(row, "td", s.data[i]?.toLocaleString("en-IN") ?? "–"));
    });
  }
}
