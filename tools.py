"""The four tools the agent can use.

These are ordinary Python functions. They know nothing about the LLM.
Every tool returns a dictionary. If something goes wrong, the dictionary
contains an "error" message, so the LLM can read it and react.
"""

import re
import time
from functools import lru_cache

import pandas as pd
import yfinance as yf

import rag

VALID_PERIODS = ["1mo", "3mo", "6mo", "1y"]

# One month is about 22 trading days. Sending a full year of rows to the LLM
# would be slow and costly, so fetch_stock_data returns only the newest rows.
MAX_ROWS_FOR_LLM = 30

LAST_PRICE_NOTE = (
    "If the market is open now, the newest row is a live price, not a final close."
)


# ---------- Small helpers (not tools: the LLM cannot call these) ----------

def check_ticker(ticker):
    """Clean the ticker, or raise ValueError if it is not an Indian ticker."""
    ticker = str(ticker).strip().upper()
    # .NS = National Stock Exchange, .BO = Bombay Stock Exchange
    if not re.fullmatch(r"[A-Z0-9&-]{1,20}\.(NS|BO)", ticker):
        raise ValueError(
            f"'{ticker}' is not a valid Indian ticker. "
            "It must end in .NS or .BO, for example RELIANCE.NS."
        )
    return ticker


def _rounded(number):
    return round(number, 2) if isinstance(number, (int, float)) else "Not available"


@lru_cache(maxsize=256)
def find_companies(words):
    """Suggest Indian tickers for a company name, as {ticker: name}."""
    found = yf.Search(words, max_results=10, news_count=0).quotes
    return {q["symbol"]: q.get("longname") or q.get("shortname") or q["symbol"]
            for q in found if q.get("symbol", "").endswith((".NS", ".BO"))}


def _retrieved_at():
    """Current date and time in India."""
    return pd.Timestamp.now(tz="Asia/Kolkata").strftime("%Y-%m-%d %H:%M IST")


@lru_cache(maxsize=64)
def _download(ticker, period, minute):
    """Ask Yahoo for prices. Remembered for a minute, to send fewer requests."""
    # auto_adjust=False gives the closing price as quoted on the exchange.
    # (The yfinance default lowers old prices to account for dividends.)
    return yf.Ticker(ticker).history(period=period, auto_adjust=False)


def download_prices(ticker, period):
    """Download prices as a Pandas DataFrame, or raise ValueError."""
    if period not in VALID_PERIODS:
        raise ValueError(f"Invalid period '{period}'. Use one of {VALID_PERIODS}.")

    data = _download(ticker, period, int(time.time() // 60))
    if data.empty:
        raise ValueError(
            f"No price data found for {ticker}. The ticker may be wrong or delisted."
        )

    # Drop incomplete days. We never fill in or guess missing prices.
    return data[["Open", "High", "Low", "Close", "Volume"]].dropna()


# ---------- Tool 1 ----------

def fetch_stock_data(ticker, period):
    """Fetch historical Open, High, Low, Close and Volume."""
    try:
        ticker = check_ticker(ticker)
        data = download_prices(ticker, period)

        rows = []
        for date, row in data.tail(MAX_ROWS_FOR_LLM).iterrows():
            rows.append({
                "date": date.strftime("%Y-%m-%d"),
                "open": round(float(row["Open"]), 2),
                "high": round(float(row["High"]), 2),
                "low": round(float(row["Low"]), 2),
                "close": round(float(row["Close"]), 2),
                "volume": int(row["Volume"]),
            })

        return {
            "ticker": ticker,
            "period": period,
            "currency": "INR",
            "retrieved_at": _retrieved_at(),
            "total_trading_days": len(data),
            "rows_shown": len(rows),
            "rows_note": f"Newest {MAX_ROWS_FOR_LLM} rows at most. "
                         "Use calculate_stock_metrics for full-period figures.",
            "note": LAST_PRICE_NOTE,
            "prices": rows,
        }
    except Exception as error:
        return {"error": f"Could not fetch stock data: {error}"}


# ---------- Tool 2 ----------

def calculate_stock_metrics(ticker, period):
    """Calculate performance metrics with Pandas."""
    try:
        ticker = check_ticker(ticker)
        data = download_prices(ticker, period)
        if len(data) < 2:
            raise ValueError(f"Not enough data for {ticker} to calculate metrics.")

        close = data["Close"]
        first_close = close.iloc[0]
        last_close = close.iloc[-1]
        change_percent = ((last_close - first_close) / first_close) * 100

        return {
            "ticker": ticker,
            "period": period,
            "currency": "INR",
            "retrieved_at": _retrieved_at(),
            "start_date": data.index[0].strftime("%Y-%m-%d"),
            "end_date": data.index[-1].strftime("%Y-%m-%d"),
            "trading_days": len(data),
            "first_close_inr": round(float(first_close), 2),
            "last_close_inr": round(float(last_close), 2),
            "price_change_percent": round(float(change_percent), 2),
            "average_close_inr": round(float(close.mean()), 2),
            "highest_close_inr": round(float(close.max()), 2),
            "lowest_close_inr": round(float(close.min()), 2),
            "average_volume_shares": int(data["Volume"].mean()),
            "note": LAST_PRICE_NOTE,
        }
    except Exception as error:
        return {"error": f"Could not calculate metrics: {error}"}


# ---------- Tool 3 ----------

def get_company_information(ticker):
    """Get the company's name, sector, industry and market capitalization."""
    try:
        ticker = check_ticker(ticker)
        info = yf.Ticker(ticker).info

        name = info.get("longName") or info.get("shortName")
        if not name:
            raise ValueError(f"No company found for {ticker}.")

        market_cap = info.get("marketCap")
        return {
            "ticker": ticker,
            "retrieved_at": _retrieved_at(),
            "company_name": name,
            "sector": info.get("sector") or "Not available",
            "industry": info.get("industry") or "Not available",
            # 1 crore = 10 million. Python converts, so the LLM does no maths.
            "market_cap_crore_inr": (
                round(market_cap / 10_000_000, 2) if market_cap else "Not available"
            ),
            "price_to_earnings": _rounded(info.get("trailingPE")),
            "highest_in_52_weeks_inr": _rounded(info.get("fiftyTwoWeekHigh")),
            "lowest_in_52_weeks_inr": _rounded(info.get("fiftyTwoWeekLow")),
            "market_is_open": info.get("marketState") == "REGULAR",
        }
    except Exception as error:
        return {"error": f"Could not get company information: {error}"}


# ---------- Tool 4 ----------

def search_report(report_id, query):
    """Find passages in the report a visitor uploaded (RAG)."""
    try:
        return {"passages": rag.search_report(report_id, str(query))}
    except Exception as error:
        return {"error": f"Could not search the report: {error}"}


# ---------- Tool 5 ----------

def calculate_figures(labels, values):
    """Work out growth, totals and shares for figures found in a report."""
    if len(labels) != len(values) or not 2 <= len(values) <= 60:
        return {"error": "Give 2 to 60 values, with one label for each."}

    def percent_change(old, new):
        # A percentage of zero or of a loss has no sensible meaning.
        return round((new - old) / old * 100, 2) if old > 0 else "Not meaningful"

    total = sum(values)
    result = {
        "total": round(total, 2),
        "average": round(total / len(values), 2),
        "highest": labels[values.index(max(values))],
        "lowest": labels[values.index(min(values))],
        "difference_first_to_last": round(values[-1] - values[0], 2),
        "change_percent_first_to_last": percent_change(values[0], values[-1]),
        "change_percent_at_each_step": [
            {"from": a, "to": b, "percent": percent_change(x, y)}
            for a, b, x, y in zip(labels, labels[1:], values, values[1:])
        ],
    }
    if total > 0 and min(values) >= 0:
        result["share_percent"] = [
            {"label": label, "percent": round(value / total * 100, 2)}
            for label, value in zip(labels, values)
        ]
    return result
