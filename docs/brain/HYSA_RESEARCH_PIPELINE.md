# HYSA Research Pipeline

## Overview

When a request needs current information, HYSA runs a research pipeline that gathers, ranks, verifies, and summarises web sources before any code work begins.

## When to Search

Search is triggered when:
- The user explicitly asks for web information ("search the web for...")
- The task references current events, dates, prices, or API versions
- Arabic keywords like `ابحث`, `مصادر`, `أخبار`, `آخر` are present
- The OrchestrationPlan has `needsWebSearch: true`

## Pipeline Steps

### 1. Query formulation
The researcher worker receives the user's question and formulates 1-3 search queries.
- For English: use the user's exact words, possibly with a `site:` filter
- For Arabic: transliterate if the search engine performs poorly with Arabic script
- For code/project queries: include relevant tech keywords

### 2. Source retrieval
`src/tools/web-search.ts` executes the queries via SerpAPI (or configured fallback).

### 3. Source ranking
Each returned source is ranked on:
- **Relevance** — does the snippet directly answer the question?
- **Authority** — official docs > community posts > personal blogs
- **Recency** — for time-sensitive questions, newer sources rank higher
- **Specificity** — does it cite specific versions, numbers, or code?

Ranking formula (future):
```
score = 0.4 × relevance + 0.3 × authority + 0.2 × recency + 0.1 × specificity
```

### 4. Fake-source avoidance
HYSA does NOT accept unverifiable claims:
- Cross-reference facts across at least 2 independent sources
- Prefer primary sources (official docs, specification, repository) over secondary
- Discard sources that make claims without evidence
- If a claim cannot be verified, label it as `guess` in the evidence field
- Never fabricate URLs or citations

### 5. Source evidence summarisation
For each accepted source, the researcher produces:
```
{
  url: string;
  title: string;
  snippet: string;
  relevance: "high" | "medium" | "low";
  recency: Date | null;
  keyFacts: string[];
  isGuess: boolean;  // true if extrapolated, not directly stated
}
```

### 6. Fact vs guess separation
The researcher must explicitly separate:
- **Facts** — directly stated in a source, with quote and URL
- **Guesses** — inferred or extrapolated from partial information, labelled as such
- **Opinions** — attributed to the source author, not stated as fact

### 7. Citation / Source chip integration
The final_synthesizer attaches source chips to the answer:
- Each factual claim references its source index
- Sources are rendered as clickable chips in the chat UI
- Chips show title, domain, and a short snippet on hover
- The UI component for this already exists (`source-chips`, `msg-source-chip`)

## Source Cache

To avoid redundant searches:
- Cache search results per query for 5 minutes (in-memory)
- Key: `normalised_query + locale`
- Value: ranked sources + timestamp
- Invalidate when the user explicitly refreshes
