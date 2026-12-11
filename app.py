"""The Flask website. Run with: python app.py"""

import json
import os
import queue
import threading
from collections import Counter
from datetime import datetime, timezone

from flask import Flask, Response, abort, jsonify, render_template, request
from markdown_it import MarkdownIt

import tools
from agent import MAX_HISTORY, MODEL, TOOL_FUNCTIONS, run_agent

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
# Only the PDF upload needs to send anything big.
app.config["MAX_CONTENT_LENGTH"] = (100 if tools.rag else 1) * 1024 * 1024

# Turns the LLM's Markdown into HTML. html=False and no images, because we should
# not trust text from an LLM to be safe inside a web page.
markdown = MarkdownIt("commonmark", {"html": False}).enable("table").disable("image")

used = Counter()  # Questions asked today. Forgotten when the server restarts.
used_lock = threading.Lock()


@app.context_processor
def shared_values():
    """Values every page can use."""
    return {"model": MODEL, "team": TEAM, "tools": list(TOOL_FUNCTIONS),
            "periods": {"1mo": "1M", "3mo": "3M", "6mo": "6M", "1y": "1Y"},
            "rag": tools.rag is not None, "online": ONLINE,
            "visitor_limit": VISITOR_LIMIT}


# ---------- Pages ----------

@app.get("/")
def dashboard():
    return render_template("dashboard.html", watchlist=WATCHLIST)


@app.get("/agent")
def agent_page():
    return render_template("agent.html")


@app.get("/home")
def home():
    return render_template("home.html")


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
        ticker = tools._check_ticker(data["ticker"])
        period = data["period"]
        memory = [fact.strip()[:200] for fact in data["memory"][-20:]]
    except (TypeError, KeyError, AttributeError):
        raise ValueError("The question could not be read. Reload the page.")
    if not 1 <= len(question) <= 500:
        raise ValueError("Write a question of up to 500 letters.")
    if period not in tools.VALID_PERIODS:
        raise ValueError("Choose a period.")
    # "system" messages are ours alone: a visitor must not be able to add one.
    if any(m["role"] not in ("user", "assistant") for m in history):
        raise ValueError("The earlier chat could not be read. Clear the chat.")
    return question, history, ticker, period, memory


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
    lines = (json.dumps(step) + "\n" for step in iter(steps.get, None))
    return Response(lines, mimetype="application/x-ndjson")


@app.post("/api/report")
def report():
    """Add an annual report PDF for RAG (not available online)."""
    pdf = request.files.get("pdf")
    if tools.rag is None or pdf is None:
        abort(404)
    result = tools.add_annual_report(request.form.get("ticker", ""), pdf.stream)
    return jsonify(result), 400 if "error" in result else 200


if __name__ == "__main__":
    app.run(port=5000, threaded=True)
