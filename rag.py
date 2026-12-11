"""RAG (Retrieval-Augmented Generation): find answers inside uploaded reports.

Part 1, once per report: text -> chunk by tokens -> vectors -> vector database
Part 2, per question:    question -> vector -> find the most similar chunks

The browser reads the file (static/files.js), and the Analyst in agent.py writes
the answer. The free web host is too small for vectors, so there the chunks are
searched by their words instead.
"""

import math
import re
import uuid
from collections import Counter
from pathlib import Path

try:
    import chromadb
    from chromadb.utils.embedding_functions import ONNXMiniLM_L6_V2
    from tokenizers import Tokenizer
except ImportError:
    chromadb = None  # Online: search by words

DB_FOLDER = Path(__file__).parent / "vector_db"
CHUNK_TOKENS = 200   # The embedding model reads at most 256 tokens at a time
OVERLAP_TOKENS = 40  # Shared by neighbouring chunks, so no sentence is lost
TOP_CHUNKS = 6       # How many chunks to give the LLM
BATCH = 64           # How many chunks to turn into vectors at a time
SUMMARY_CHUNKS = 30  # A summary reads a whole report up to this many chunks...
SUMMARY_TOPICS = [   # ...and for a longer one, the best chunks for each of these
    "company overview and business", "total revenue and sales",
    "net profit and loss", "expenses and costs", "growth compared with last year",
    "assets, liabilities, debt and cash flow", "segment results", "risks and concerns",
]
MAX_REPORTS = 10     # Online, most reports kept at once (oldest go first)

# A small free model that runs on your computer. It turns text into a vector:
# 384 numbers that capture the meaning. It downloads (80 MB) on first use.
embedder = ONNXMiniLM_L6_V2() if chromadb else None

# Online only: {report_id: [(place, chunk), ...]}. Lost when the website restarts.
word_reports = {}


def get_collection():
    """Open the vector database (a folder on your computer)."""
    client = chromadb.PersistentClient(
        str(DB_FOLDER), chromadb.Settings(anonymized_telemetry=False)
    )
    # "cosine" compares the direction of two vectors: closer = more similar.
    return client.get_or_create_collection(
        "documents",
        embedding_function=None,  # We make the vectors ourselves, to see how
        configuration={"hnsw": {"space": "cosine"}},
    )


def word_tokens(text):
    """The simplest tokenizer: every word is one token."""
    return [match.span() for match in re.finditer(r"\S+", text)]


def get_tokenizer():
    """A function giving where each token starts and ends in a text."""
    if not chromadb:
        return word_tokens
    # The embedding model's own tokenizer, without its 256-token cut-off.
    embedder(["download the model if needed"])
    tokenizer = Tokenizer.from_str(embedder.tokenizer.to_str())
    tokenizer.no_truncation()
    tokenizer.no_padding()
    return lambda text: tokenizer.encode(text, add_special_tokens=False).offsets


def make_chunks(text, tokenize):
    """Tokenize the text and cut it into overlapping pieces."""
    offsets = tokenize(text)
    step = CHUNK_TOKENS - OVERLAP_TOKENS
    chunks = []
    for start in range(0, len(offsets), step):
        piece = offsets[start:start + CHUNK_TOKENS]
        chunks.append(text[piece[0][0]:piece[-1][1]])
        if start + CHUNK_TOKENS >= len(offsets):
            break
    return chunks


def add_report(parts):
    """Part 1: store a report, given its parts as [{"label": ..., "text": ...}].

    The label says where the text is, such as "page 6" or "sheet Sales".

    Yields each stage as it happens, so the website can show the progress.
    """
    yield {"stage": "Split", "detail": "Cutting the text into pieces"}
    tokenize = get_tokenizer()
    chunks, places = [], []
    for part in parts:
        # encode/decode drops broken characters that some PDFs contain.
        for chunk in make_chunks(part["text"].encode("utf-8", "ignore").decode(), tokenize):
            chunks.append(chunk)
            places.append(part["label"])
    if not chunks:
        raise ValueError("No text found. It may be empty, or a scan (pictures of pages).")

    report_id = uuid.uuid4().hex  # Impossible to guess, so reports stay private
    if chromadb:
        collection = get_collection()
        for i in range(0, len(chunks), BATCH):
            yield {"stage": "Index",
                   "detail": f"Turning pieces into vectors: {i} of {len(chunks)}"}
            batch = chunks[i:i + BATCH]
            collection.add(
                ids=[f"{report_id}-{i + n}" for n in range(len(batch))],
                documents=batch,
                embeddings=embedder(batch),  # 384 numbers for every chunk
                metadatas=[{"report": report_id, "place": place, "number": i + n}
                           for n, place in enumerate(places[i:i + BATCH])],
            )
    else:
        yield {"stage": "Index", "detail": f"Storing {len(chunks)} pieces"}
        while len(word_reports) >= MAX_REPORTS:
            word_reports.pop(next(iter(word_reports)))
        word_reports[report_id] = list(zip(places, chunks))

    yield {"stage": "Ready", "detail": "Ready. Ask a question about the report",
           "report_id": report_id, "parts": len(parts), "chunks": len(chunks)}


def has_report(report_id):
    """Is this report still stored?"""
    if not chromadb:
        return report_id in word_reports
    return bool(get_collection().get(where={"report": report_id}, limit=1)["ids"])


def delete_report(report_id):
    """Remove a report that its visitor has deleted."""
    if chromadb:
        get_collection().delete(where={"report": report_id})
    else:
        word_reports.pop(report_id, None)


def search_report(report_id, query):
    """Part 2: find the chunks of one report closest to the query."""
    if not chromadb:
        return search_words(word_reports[report_id], query)
    # Vectorize the query with the same model, then find similar vectors.
    found = get_collection().query(
        query_embeddings=embedder([query]),
        n_results=TOP_CHUNKS,
        where={"report": report_id},
    )
    return [
        {"place": detail["place"], "similarity": round(1 - distance, 2), "text": text}
        for text, detail, distance in zip(
            found["documents"][0], found["metadatas"][0], found["distances"][0]
        )
    ]


def search_words(report, query):
    """Find the chunks that best match the query's words.

    This is BM25, the classic search formula: a word counts for more if it is rare
    in the report, and a chunk gains less from every repeat of the same word.
    """
    def words(text):
        return re.findall(r"\w+", text.lower())

    counts = [Counter(words(chunk)) for _, chunk in report]
    lengths = [sum(c.values()) for c in counts]
    average = sum(lengths) / len(lengths) or 1
    scores = [0] * len(report)
    for word in set(words(query)):
        containing = sum(word in c for c in counts)
        rarity = math.log(1 + (len(counts) - containing + 0.5) / (containing + 0.5))
        for i, c in enumerate(counts):
            scores[i] += rarity * c[word] * 2.2 / (
                c[word] + 1.2 * (0.25 + 0.75 * lengths[i] / average))

    best = sorted(range(len(report)), key=lambda i: -scores[i])[:TOP_CHUNKS]
    return [{"place": report[i][0], "text": report[i][1]} for i in best if scores[i]]


def passages_for_summary(report_id):
    """The parts of a report worth reading for a summary."""
    if chromadb:
        rows = get_collection().get(where={"report": report_id})
        chunks = sorted(zip(rows["metadatas"], rows["documents"]), key=lambda row: row[0]["number"])
        chunks = [(detail["place"], text) for detail, text in chunks]
    else:
        chunks = word_reports[report_id]
    passages = [{"place": place, "text": text} for place, text in chunks]
    if len(passages) <= SUMMARY_CHUNKS:
        return passages
    wanted = {found["text"] for topic in SUMMARY_TOPICS for found in search_report(report_id, topic)}
    return [passage for passage in passages if passage["text"] in wanted]
