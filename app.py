"""The Flask website. Run with: python app.py"""

import json
import os
import queue
import threading
from collections import Counter
from datetime import datetime, timezone

from flask import Flask, Response, jsonify, render_template, request
from markdown_it import MarkdownIt

import rag
import tools
from agent import MAX_HISTORY, MODEL, run_agent

ONLINE = bool(os.getenv("RENDER"))  # Render, the web host, sets this by itself

# All visitors share one free OpenRouter key: about 50 LLM calls a day, and one
# question needs about five.
VISITOR_LIMIT = 3  # Questions per visitor per day (online only)
DAILY_LIMIT = 10   # Questions per day from everyone together (online only)

WATCHLIST = {
    "RELIANCE.NS": "Reliance", "TCS.NS": "TCS", "INFY.NS": "Infosys",
    "HDFCBANK.NS": "HDFC Bank", "SBIN.NS": "State Bank", "ITC.NS": "ITC",
}

TEAM = {
    "Planner": "Making a plan",
    "Data Agent": "Collecting data",
    "Analyst": "Writing the answer",
    "Reviewer": "Checking the answer",
}

app = Flask(__name__)
# Big enough for the text of a long report.
app.config["MAX_CONTENT_LENGTH"] = 5 * 1024 * 1024

# Turns the LLM's Markdown into HTML. html=False and no images, because we should
# not trust text from an LLM to be safe inside a web page.
markdown = MarkdownIt("commonmark", {"html": False}).enable("table").disable("image")

used = Counter()  # Questions asked today. Forgotten when the server restarts.
used_lock = threading.Lock()


@app.context_processor
def shared_values():
    """Values every page can use."""
    return {"model": MODEL, "team": TEAM,
            "periods": {"1mo": "1M", "3mo": "3M", "6mo": "6M", "1y": "1Y"},
            "vectors": rag.chromadb is not None, "online": ONLINE,
            "visitor_limit": VISITOR_LIMIT}


# ---------- Pages ----------

@app.get("/")
def dashboard():
    return render_template("dashboard.html", watchlist=WATCHLIST)


@app.get("/report")
def report_page():
    return render_template("report.html")


@app.get("/about")
def about():
    return render_template("about.html")


# ---------- Data for the dashboard ----------

@app.get("/api/prices")
def prices():
    ticker = request.args.get("ticker", "")
    period = request.args.get("period", "")
    metrics = tools.calculate_stock_metrics(ticker, period)
    if "error" in metrics:
        return jsonify(metrics), 400
    data = tools.download_prices(metrics["ticker"], period)
    metrics["candles"] = [
        [date.strftime("%Y-%m-%d"), *(round(float(x), 2) for x in row[:4]), int(row[4])]
        for date, row in zip(data.index, data.to_numpy())
    ]
    return jsonify(metrics)


@app.get("/api/company")
def company():
    return jsonify(tools.get_company_information(request.args.get("ticker", "")))


# ---------- The AI agent ----------

def read_question(data):
    """Check what a visitor's browser sent, or raise ValueError."""
    try:
        question = data["question"].strip()
        history = [{"role": m["role"], "content": m["content"][:4000]}
                   for m in data["history"][-MAX_HISTORY:]]
        memory = [fact.strip()[:200] for fact in data["memory"][-20:]]
        report_id = data.get("report_id")
        if report_id:
            name = data["report_name"].strip()[:100]
            context = (f"The user uploaded a report called '{name}'. Questions are about "
                       "it, unless they clearly ask about something else.")
        else:
            ticker, period = tools._check_ticker(data["ticker"]), data["period"]
            context = (f"The user is looking at {ticker} over the period {period}. Use "
                       "these when the question names no other ticker or period.")
    except (TypeError, KeyError, AttributeError):
        raise ValueError("The question could not be read. Reload the page.")
    if not 1 <= len(question) <= 500:
        raise ValueError("Write a question of up to 500 letters.")
    if not report_id and period not in tools.VALID_PERIODS:
        raise ValueError("Choose a period.")
    # "system" messages are ours alone: a visitor must not be able to add one.
    if any(m["role"] not in ("user", "assistant") for m in history):
        raise ValueError("The earlier chat could not be read. Clear the chat.")
    return question, history, context, memory, report_id


def take_question(visitor):
    """Count one question. Returns a message if today's limit is reached."""
    today = datetime.now(timezone.utc).date()  # OpenRouter's day is in UTC too
    with used_lock:
        for key in [key for key in used if key[0] != today]:
            del used[key]
        if used[today, "everyone"] >= DAILY_LIMIT:
            return ("Today's free AI questions are finished. Come back tomorrow. "
                    "The dashboard still works.")
        if used[today, "visitor", visitor] >= VISITOR_LIMIT:
            return (f"You have used your {VISITOR_LIMIT} questions for today. Come "
                    "back tomorrow. The dashboard still works.")
        used[today, "everyone"] += 1
        used[today, "visitor", visitor] += 1


@app.post("/api/ask")
def ask():
    """Run the agent, sending each step to the browser as it happens."""
    try:
        question = read_question(request.get_json(silent=True))
    except ValueError as error:
        return jsonify(error=str(error)), 400

    report_id = question[-1]
    if report_id and not rag.has_report(str(report_id)):
        return jsonify(error="This report is no longer on the website. Upload it again."), 410

    if ONLINE:
        # Render puts the visitor's address first in this header.
        address = request.headers.get("X-Forwarded-For", request.remote_addr)
        error = take_question(address.split(",")[0].strip())
        if error:
            return jsonify(error=error), 429

    # The agent works in its own thread and puts every step in a queue. Meanwhile
    # we send the steps on, one line of JSON each. None means it has finished.
    steps = queue.Queue()

    def work():
        try:
            answer = run_agent(*question, on_step=steps.put)
            steps.put({"type": "answer", "text": answer,
                       "html": markdown.render(answer)})
        except Exception:
            app.logger.exception("The agent failed")
            steps.put({"type": "error", "text": "Something went wrong. Try again."})
        steps.put(None)

    threading.Thread(target=work, daemon=True).start()
    return send_lines(iter(steps.get, None))


@app.post("/api/report")
def add_report():
    """Store an uploaded report, sending each stage to the browser."""
    data = request.get_json(silent=True)
    pages = data.get("pages") if isinstance(data, dict) else None
    if not isinstance(pages, list) or not all(isinstance(p, str) for p in pages):
        return jsonify(error="The report could not be read."), 400

    def stages():
        try:
            yield from rag.add_report(pages)
            if isinstance(data.get("old_id"), str):
                rag.delete_report(data["old_id"])  # A visitor keeps one report
        except ValueError as error:
            yield {"type": "error", "text": str(error)}
        except Exception:
            app.logger.exception("The report failed")
            yield {"type": "error", "text": "The report could not be added. Try again."}

    return send_lines(stages())


def send_lines(items):
    """Send each item to the browser as soon as it is ready, as a line of JSON."""
    return Response((json.dumps(item) + "\n" for item in items),
                    mimetype="application/x-ndjson")


if __name__ == "__main__":
    app.run(port=5000, threaded=True)
