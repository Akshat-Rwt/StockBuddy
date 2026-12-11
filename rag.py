"""RAG (Retrieval-Augmented Generation): find answers inside annual report PDFs.

Part 1, once per PDF:   load -> chunk by tokens -> vectors -> vector database
Part 2, per question:   question -> vector -> find the most similar chunks
The last step, writing the answer, is done by the Analyst in agent.py.
"""

from pathlib import Path

import chromadb
from chromadb.utils.embedding_functions import ONNXMiniLM_L6_V2
from pypdf import PdfReader
from tokenizers import Tokenizer

DB_FOLDER = Path(__file__).parent / "vector_db"
CHUNK_TOKENS = 200   # The embedding model reads at most 256 tokens at a time
OVERLAP_TOKENS = 40  # Shared by neighbouring chunks, so no sentence is lost
TOP_CHUNKS = 4       # How many chunks to give the LLM

# A small free model that runs on your computer. It turns text into a vector:
# 384 numbers that capture the meaning. It downloads (80 MB) on first use.
embedder = ONNXMiniLM_L6_V2()


def get_collection():
    """Open the vector database (a folder on your computer)."""
    client = chromadb.PersistentClient(
        str(DB_FOLDER), chromadb.Settings(anonymized_telemetry=False)
    )
    # "cosine" compares the direction of two vectors: closer = more similar.
    return client.get_or_create_collection(
        "reports",
        embedding_function=None,  # We make the vectors ourselves, to see how
        configuration={"hnsw": {"space": "cosine"}},
    )


def get_tokenizer():
    """The embedding model's own tokenizer, without its 256-token cut-off."""
    embedder(["download the model if needed"])
    tokenizer = Tokenizer.from_str(embedder.tokenizer.to_str())
    tokenizer.no_truncation()
    tokenizer.no_padding()
    return tokenizer


def make_chunks(text, tokenizer):
    """Tokenize the text and cut it into overlapping pieces."""
    # offsets says where each token starts and ends in the original text.
    offsets = tokenizer.encode(text, add_special_tokens=False).offsets
    step = CHUNK_TOKENS - OVERLAP_TOKENS
    chunks = []
    for start in range(0, len(offsets), step):
        piece = offsets[start:start + CHUNK_TOKENS]
        chunks.append(text[piece[0][0]:piece[-1][1]])
        if start + CHUNK_TOKENS >= len(offsets):
            break
    return chunks


def add_report(ticker, pdf_file):
    """Part 1: put one PDF into the vector database. Returns simple statistics."""
    # 1. Load the PDF, one page at a time.
    pages = PdfReader(pdf_file).pages

    # 2. Tokenize and chunk each page, remembering its page number.
    tokenizer = get_tokenizer()
    chunks, details = [], []
    for number, page in enumerate(pages, start=1):
        # encode/decode drops broken characters that some PDFs contain.
        text = (page.extract_text() or "").encode("utf-8", "ignore").decode()
        for chunk in make_chunks(text, tokenizer):
            chunks.append(chunk)
            details.append({"ticker": ticker, "page": number})
    if not chunks:
        raise ValueError("No text found. It may be a scanned PDF (pictures of pages).")

    # 3. Vectorize: turn every chunk into 384 numbers.
    vectors = embedder(chunks)

    # 4. Store, replacing any older report for this company.
    collection = get_collection()
    collection.delete(where={"ticker": ticker})
    for i in range(0, len(chunks), 1000):  # The database accepts limited batches
        collection.add(
            ids=[f"{ticker}-{n}" for n in range(i, min(i + 1000, len(chunks)))],
            documents=chunks[i:i + 1000],
            embeddings=vectors[i:i + 1000],
            metadatas=details[i:i + 1000],
        )
    return {"pages": len(pages), "chunks": len(chunks)}


def search_report(ticker, query):
    """Part 2: find the chunks of one company's report closest to the query."""
    collection = get_collection()
    if not collection.get(where={"ticker": ticker}, limit=1)["ids"]:
        raise ValueError(
            f"No annual report uploaded for {ticker}. Upload its PDF on the AI Agent page."
        )

    # 5. Vectorize the query with the same model, then find similar vectors.
    found = collection.query(
        query_embeddings=embedder([query]),
        n_results=TOP_CHUNKS,
        where={"ticker": ticker},
    )
    return [
        {"pdf_page": detail["page"], "similarity": round(1 - distance, 2), "text": text}
        for text, detail, distance in zip(
            found["documents"][0], found["metadatas"][0], found["distances"][0]
        )
    ]
