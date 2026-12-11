# StockBuddy: a mini agentic AI stock assistant

Ask a question about an Indian stock. A Planner makes a plan, an LLM decides which Python tools it needs,
Python runs them, the LLM explains the results, and a Reviewer checks the answer.
It can also answer from a report PDF you upload, using RAG.

For learning only. This is not investment advice.

## 1. Setup

You need Python 3.10 or newer. Run these in PowerShell, inside the `StockBuddy` folder.

```powershell
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt
```

**Add your OpenRouter API key**

1. Sign in at https://openrouter.ai and create a key at https://openrouter.ai/keys.
2. The default model is free, so you need no credit.
3. Open `.env` and replace the placeholder:

```
OPENROUTER_API_KEY=your_new_openrouter_api_key
```

Keep `.env` private. `.gitignore` stops it from being uploaded to GitHub.

**Run the app**

```powershell
.venv\Scripts\python app.py
```

Then open http://localhost:5000. It has four pages: Dashboard, Ask AI, Reports and About us.

**Put it online**

GitHub Pages cannot run Python, so GitHub holds the code and [Render](https://render.com) (free) runs it.

1. Upload this folder to a GitHub repository. Check that `.env` is **not** in it.
2. On Render choose New, Blueprint, and pick the repository. `render.yaml` holds the settings.
3. When Render asks for `OPENROUTER_API_KEY`, paste your key there.

Online, reports are searched by words instead of vectors, because Render's free plan has only
512 MB of memory, and an uploaded report is forgotten when the site restarts. All visitors share your key, so each gets about 3 questions and a summary a day, and everyone together about 10 questions.
Change `VISITOR_LIMIT` and `DAILY_LIMIT` in `app.py`. The site takes about a minute to wake after 15 quiet minutes.

**Test the code** (optional)

```powershell
.venv\Scripts\python test_agent.py
```

## 2. Choosing a model

The model is set by `MODEL` near the top of `agent.py`. The default is
`meta/muse-ember-1.1:free` (Meta Muse Ember 1.1), which is free and supports tool calling
(checked 10 December 2026). OpenRouter lists no open weights for it.

Free models have request limits and can be withdrawn. Alternatives:

| Model | Cost | Open weights |
|---|---|---|
| `google/gemma-4-31b-it:free` | Free | Yes |
| `qwen/qwen3-235b-a22b-2507` | From about $0.07 per million input tokens | Yes |

To change it, pick an ID from the
[tool-calling model list](https://openrouter.ai/models?supported_parameters=tools) and edit `MODEL`.
IDs ending in `:free` cost nothing.

## 3. What each file does

| File | Responsibility |
|---|---|
| `app.py` | The Flask website: the pages, the data they ask for, and the daily limits |
| `charts.py` | Checks every chart the AI asks for, so made-up figures are never drawn |
| `templates/` | The HTML of the pages |
| `static/` | The design and animations (CSS), and the chart and chat (JavaScript) |
| `agent.py` | The agent: talks to the LLM, runs the tools it requests, loops |
| `tools.py` | The four tools: fetches data and does the calculations |
| `rag.py` | RAG: tokenizes, vectorizes, stores and searches uploaded reports |
| `requirements.txt` | Python packages to install on your computer |
| `requirements-online.txt` | Packages for the online version (no vectors) |
| `render.yaml` | Settings for Render, the web host |
| `test_agent.py` | Quick tests that need no internet or API key |
| `vector_db/` | The vector database (created when you add a report) |
| `.env` | Your secret API key |
| `.env.example` | Template for `.env`, with no real key |

## 4. The five tools

| Tool | Inputs | Returns |
|---|---|---|
| `fetch_stock_data` | ticker, period | Daily open, high, low, close, volume (newest 30 rows at most) |
| `calculate_stock_metrics` | ticker, period | Average, highest and lowest close, % change, average volume |
| `get_company_information` | ticker | Name, sector, industry, market cap (in crore rupees) |
| `calculate_figures` | labels, values | Total, average, growth % and shares of figures found in a report |
| `search_report` | query | The 6 most relevant passages from the uploaded report, and where they are (only on the Reports page) |

Percentage change is `((last_close - first_close) / first_close) * 100`.

- Prices are exchange closing prices, not adjusted for dividends.
- While the market is open, the newest row is a live price and its volume is incomplete.
- Metrics always use every day in the period, even when `fetch_stock_data` shows only 30.

## 5. How the agent works

```
User question
     |
     v
  Planner  (writes a short plan)
     |
     v
Data Agent  (LLM with tools)  <------------------+
     |                                           |
     v                                           |
Does it request a tool?                          |
     |                                           |
     +-- Yes --> Python runs it; result is added +
     |                                           |
     No                                          |
     |                                           |
     v                                           |
  Analyst  (writes the answer)                   |
     |                                           |
     v                                           |
  Reviewer (checks it)                           |
     |                                           |
     +-- Rejected --> feedback is added ---------+
     |
  Approved
     |
     v
Final answer
```

Example: *"Analyse the historical performance of RELIANCE.NS over the last month."*
This is one possible run. The LLM may choose differently.

1. `app.py` passes your question to `run_agent()` in `agent.py`.
2. `make_plan()` asks the Planner for a short plan. Then `run_agent()` sends the question, the plan
   and the tool descriptions to the LLM.
3. The LLM replies with a request instead of an answer. It is only text:

   ```json
   {"id": "call_1", "function": {"name": "calculate_stock_metrics",
    "arguments": "{\"ticker\": \"RELIANCE.NS\", \"period\": \"1mo\"}"}}
   ```

4. `execute_tool()` checks that the name is on the whitelist and the arguments fit, then runs the function.
5. The result is added to the conversation, labelled with the same ID:

   ```json
   {"role": "tool", "tool_call_id": "call_1",
    "content": "{\"price_change_percent\": -1.91, ...}"}
   ```

6. The loop sends the whole conversation back. The LLM reads the result and either requests another tool or stops.
7. A reply with no tool request means the data is ready. `write_answer()` asks the Analyst to write the answer.
8. `review_answer()` sends that answer to the Reviewer.
9. If the Reviewer approves, you see it. If not, the feedback is added, the Data Agent can fetch more
   data, and the Analyst rewrites the answer.

The Data Agent makes at most `MAX_ITERATIONS` (6) LLM calls, and the Reviewer can send an answer back
`MAX_REVISIONS` (1) time. After that you still see the answer, with a warning.

### The Planner

The Planner is the same LLM with its own system prompt (`PLANNER_PROMPT`) and no tools. It breaks
your question into 1 to 5 steps before any tool runs. The plan is only a suggestion: the agent can
still change course after seeing the tool results. If planning fails, the agent works without a plan.

### The Data Agent and the Analyst

These are two specialists. The Data Agent has the tools and only collects data. The Analyst has no
tools and only writes the answer from that data. Together with the Planner and Reviewer, this makes
a small **multi-agent** system: one LLM playing four roles, each with its own system prompt.

### RAG

RAG means **Retrieval-Augmented Generation**: find the right text, give it to the LLM, let it answer.

To try it, open Reports and drop in a PDF, DOCX, XLSX, CSV or TXT file. A summary is written, then
you can ask, for example, *"What are the main risks?"* or *"Show the revenue growth in a chart"*.

| Step | What happens | Where in `rag.py` |
|---|---|---|
| 1. Load | Your browser reads the text from the file | `static/files.js` |
| 2. Tokenize and chunk | Split the text into tokens, then pieces of 200 tokens that overlap by 40 | `make_chunks()` |
| 3. Vectorize | Turn each chunk into 384 numbers that capture its meaning | `embedder()` |
| 4. Store | Save the vectors in ChromaDB, in the `vector_db` folder | `add_report()` |
| 5. Retrieve | Turn the query into a vector and find the 6 most similar chunks | `search_report()` |
| 6. Generate | The Analyst writes the answer from those chunks, with page numbers | `agent.py` |

Because the LLM decides when to search, and can search again with other words, this is **agentic RAG**.

- Scanned PDFs (pictures of pages) do not work, because they contain no text.
- Reports, summaries and chats are saved in your browser (IndexedDB). Other visitors cannot see them.
  If the server forgets a report, your browser sends its text again.
- The passages found are sent to OpenRouter.
- Online, step 3 is skipped and step 5 matches words (BM25) instead of meaning. The free host is
  too slow for vectors.

### Charts from the AI

1. The Analyst adds a block of JSON to its answer: the chart type, labels, figures and source.
2. `charts.py` checks it. Every figure must appear in the report, a tool result or your question.
   If one does not, the chart is left out. (This checks that the figure exists, not its label.)
3. `static/charts.js` draws it with Apache ECharts.

### Memory

The LLM forgets everything between calls, so your browser keeps the facts:

1. You say, for example, *"Remember that my favourite stocks are TCS and INFY."*
2. The Planner adds a line to its plan: `MEMORY: Favourite stocks are TCS.NS and INFY.NS`.
3. `split_plan()` finds that line, and `static/agent.js` saves it in the browser's `localStorage`.
4. The browser sends the saved facts with every later question, so you can ask
   *"How are my favourite stocks doing?"*

Each visitor's memory stays in their own browser. "Forget everything" clears it. No extra LLM call is needed.

### The Reviewer

The Reviewer is the same LLM with a different system prompt (`REVIEWER_PROMPT`) and no tools. It
compares the draft with the tool results and rejects unsupported numbers, missing dates or
investment advice. This is called **reflection**: the system checks and corrects its own work.

The Reviewer is an LLM too, so it can also make mistakes.

A typical question uses about five LLM calls: Planner, Data Agent (twice), Analyst and Reviewer.

**Try this:** open "How the team worked" under an answer and match each step to the list above.

## 6. Concepts

**1. What is an LLM?**
A large language model: a program trained on huge amounts of text to predict what comes next.
It writes well, but it has no live data and is unreliable at arithmetic.

**2. What is an AI agent?**
An LLM with a job, usually with tools and a loop. The LLM decides what to do, code does it, and the LLM sees the
result and decides again.

**3. What is a tool?**
An ordinary function the LLM is allowed to request. Here, the tool functions in `tools.py`.

**4. What is function calling?**
A standard format that lets an LLM reply with "please call this function with these arguments"
instead of normal text. It is also known as tool calling.

**5. How does the LLM decide which tool to call?**
It compares your question with each tool's name and description in `TOOL_SCHEMAS`. There are no
if/else rules choosing a tool in our code. Try making a description vague and watch it choose worse.

**6. How does Python execute the selected function?**
The LLM sends a name as text. `TOOL_FUNCTIONS` maps that text to a real function, and Python calls
it. A name that isn't in the dictionary is refused, so the LLM can't run any other code.

**7. How does the tool result return to the LLM?**
As a message with the role `tool`. Its `tool_call_id` says which request it answers, which matters
when the LLM asks for two tools at once.

**8. What is the agent execution loop?**
The `for` loop in `run_agent()`: ask the LLM, run the requested tools, add the results, repeat
until the answer is ready and reviewed.

**9. How is this different from a normal chatbot?**
A basic chatbot only writes text from what it learned in training. Asked for today's price, it may
be out of date or make one up. This agent fetches the real price first, then answers.

**10. What role does OpenRouter play?**
It is the go-between. We send one kind of request, and it passes it to a company running the model.

**11. What is the role of the OpenAI Python SDK?**
It is the library that sends our requests. OpenRouter accepts OpenAI's format, so we only change
`base_url`. No OpenAI model is used.

**12. What is the difference between an open-weight model and an API provider?**
The model is the "brain". Open-weight means anyone may download it. An API provider runs a model on
its own computers and lets you use it over the internet. Here, Muse Ember is the model and OpenRouter
is how we reach it. Qwen is an example of an open-weight model.

## 7. Test questions

The LLM makes its own choice, so the tools it calls can vary.

| # | Question | Tools to consider | Likely calls, and why | Expected output |
|---|---|---|---|---|
| 1 | Get the latest available stock information for RELIANCE.NS. | `fetch_stock_data`, perhaps `get_company_information` | `fetch_stock_data`, because it has the newest prices. "Information" may also prompt a company lookup. | Latest date, open, high, low, close, volume, retrieval date |
| 2 | Analyse the historical performance of TCS.NS. | `calculate_stock_metrics`, `fetch_stock_data` | `calculate_stock_metrics` for the summary, perhaps `fetch_stock_data` for daily detail | % change, average, highest and lowest close, period and dates |
| 3 | Calculate the average closing price of INFY.NS. | `calculate_stock_metrics` | Only this one, because Pandas computes the average | Average close in rupees, period, retrieval date |
| 4 | Tell me about HDFCBANK.NS. | `get_company_information` | Mainly this, because the question is about the company | Name, sector, industry, market cap |
| 5 | Compare the historical performance of RELIANCE.NS and TCS.NS. | `calculate_stock_metrics` | Called **twice**, once per ticker, with the same period | Side-by-side metrics, with any missing data explained |

In question 5 no comparison tool is needed, because every tool takes a ticker as an argument:

```
calculate_stock_metrics(ticker="RELIANCE.NS", period="1mo")
calculate_stock_metrics(ticker="TCS.NS",      period="1mo")
```

Also try `Analyse WRONGNAME.NS` to see how the agent handles a tool error.

## 8. Sample outputs

**Real tool output**, retrieved 10 December 2026 at 10:15 IST, with the market open:

```json
{"ticker": "RELIANCE.NS", "period": "1mo", "currency": "INR",
 "retrieved_at": "2026-12-10 10:15 IST", "start_date": "2026-11-11", "end_date": "2026-12-10",
 "trading_days": 21, "first_close_inr": 1335.4, "last_close_inr": 1309.9,
 "price_change_percent": -1.91, "average_close_inr": 1353.63, "highest_close_inr": 1396.2,
 "lowest_close_inr": 1309.9, "average_volume_shares": 16213595,
 "note": "If the market is open now, the newest row is a live price, not a final close."}
```

```json
{"ticker": "HDFCBANK.NS", "retrieved_at": "2026-12-10 10:15 IST",
 "company_name": "HDFC Bank Limited", "sector": "Financial Services",
 "industry": "Banks - Regional", "market_cap_crore_inr": 1334424.32}
```

**Illustrative final answer** (the numbers are real, but this wording was not produced by the model):

> **RELIANCE.NS vs TCS.NS, 1 month (11 Nov to 10 Dec 2026)**
>
> | | RELIANCE.NS | TCS.NS |
> |---|---|---|
> | Price change | -1.91% | +8.37% |
> | Average close | ₹1,353.63 | ₹2,519.97 |
> | Highest close | ₹1,396.20 | ₹2,693.00 |
> | Lowest close | ₹1,309.90 | ₹2,342.70 |
>
> TCS rose over the month while Reliance fell slightly. Data retrieved 10 December 2026.

## 9. Common problems

| Message | What to do |
|---|---|
| No API key found | Add your key to `.env` |
| OpenRouter error 401 | The key is wrong. Copy it again. |
| OpenRouter error 402 | Add credit, or use a `:free` model |
| OpenRouter error 404 | Choose another model in `agent.py` |
| OpenRouter error 429 | Wait a minute and retry |
| This report is no longer on the website | Upload the PDF again |
| No price data found | Check the ticker. It must end in `.NS` or `.BO`. |
