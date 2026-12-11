"""Charts the AI asks for.

The LLM describes a chart as JSON inside its answer. Python checks the JSON, and
checks that every number in it really came from the report, a tool or the user.
Only then does the browser draw it. So the LLM can never draw made-up figures.
"""

import json
import math
import re

import tools

TYPES = {"line", "area", "bar", "pie", "donut", "kpi"}
MAX_CHARTS = 3
LEFT_OUT = "\n\n*A chart was left out, because its figures could not be checked against the data.*"


def missing_numbers(values, facts):
    """Which of these values appear nowhere in the facts (a list of texts)?

    Rounding is fine (12.5 matches 12.48), and so is a missing minus sign, because
    reports often write -500 as (500).
    """
    known = [float(number.replace(",", ""))
             for number in re.findall(r"\d[\d,]*(?:\.\d+)?", "\n".join(facts))]
    missing = []
    for value in values:
        decimals = len(repr(value).partition(".")[2]) if isinstance(value, float) else 0
        if not any(round(number, decimals) == abs(value) for number in known):
            missing.append(value)
    return missing


def check_numbers(values):
    """Raise ValueError unless these are all ordinary numbers."""
    for value in values:
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError(f"{value!r} is not a number")
        if not math.isfinite(value):
            raise ValueError("a number is infinite or missing")


def check_chart(spec, facts):
    """Return a clean copy of one chart, or raise an error if anything is wrong."""
    clean = {key: str(spec.get(key) or "")[:300]
             for key in ("type", "title", "unit", "source", "explanation")}

    # A candlestick chart needs no numbers: the browser gets real prices itself.
    if clean["type"] == "candlestick":
        if spec["period"] not in tools.VALID_PERIODS:
            raise ValueError("unknown period")
        return {**clean, "ticker": tools.check_ticker(spec["ticker"]), "period": spec["period"]}

    if clean["type"] not in TYPES:
        raise ValueError("unknown chart type")
    labels = [str(label)[:60] for label in spec["xAxis"]]
    series = [{"name": str(s.get("name") or "")[:60], "data": list(s["data"])}
              for s in spec["series"]]
    if not 1 <= len(series) <= 6 or not (1 if clean["type"] == "kpi" else 2) <= len(labels) <= 60:
        raise ValueError("too few or too many figures")
    if any(len(s["data"]) != len(labels) for s in series):
        raise ValueError("the labels and figures do not match")

    values = [value for s in series for value in s["data"] if value is not None]
    check_numbers(values)
    if clean["type"] in ("pie", "donut", "kpi"):
        if len(series) > 1 or None in series[0]["data"]:
            raise ValueError("this type of chart needs one complete series")
        if clean["type"] != "kpi" and (min(values) < 0 or sum(values) == 0):
            raise ValueError("parts of a whole cannot be negative")
    missing = missing_numbers(values, facts)
    if missing or not values:
        raise ValueError(f"not in the data: {missing}")
    return {**clean, "xAxis": labels, "series": series}


def read_charts(answer, facts):
    """Take the charts out of an answer. Returns (the text left, the good charts)."""
    charts, failed = [], False

    def take_out(match):
        nonlocal failed
        try:
            charts.append(check_chart(json.loads(match[1]), facts))
        except (ValueError, TypeError, KeyError, AttributeError):
            failed = True
        return ""

    text = re.sub(r"```(?:chart|json)\s*\n(.*?)```", take_out, answer, flags=re.DOTALL).strip()
    return text + (LEFT_OUT if failed else ""), charts[:MAX_CHARTS]
