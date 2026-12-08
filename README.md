# library-mcp

**Lets an AI assistant such as Claude or ChatGPT search your documents, but only after you sign in and choose what it may see.**

## In plain words

- **The problem.** AI assistants are more useful when they can look things up in your own documents. But you should decide what they can see, and be able to take that access back.
- **What this does.** It puts a sign-in and permission screen in front of a document library. You tick what the assistant may do (search only, or also read full pages). You can cancel the access at any time.
- **How well the search works.** On 60 test questions, I checked whether the right passage shows up in the top 5 results. It does for **77%** of them, against 60% for plain keyword search. If a later change makes search worse, an automatic check fails.
- **Why I built it.** At work I built the same thing for [Thinker](https://thinker.aristai.io), a live product whose code is private. This is a from-scratch version on public data that anyone can read and run. It contains nothing from work.

## What it looks like

**1. The assistant asks, and you decide.** This is the screen you see when an assistant tries to connect:

<img src="docs/consent.png" alt="Permission screen: Example AI Assistant wants to connect, with a checkbox for searching the library and a checkbox for reading full passages, a password field, and Allow and Deny buttons" width="480">

**2. The assistant searches, and every result says where it came from.** A real result from the running server, shortened:

> **Question:** How much added sugar is okay for a toddler?
>
> **Chapter 2: Infants and Toddlers, page 75.** "Toddler milks and toddler drinks are drinks supplemented with nutrients, and typically contain added sugars. A variety of nutrient-dense complementary foods and beverages without added sugars should be emphasized…"
>
> **Chapter 1: Nutrition and Health Across the Lifespan, page 55.** "Individuals who need 2,800 calories per day or less have less than 8 percent of calories available for added sugars…"

The documents it ships with are the *Dietary Guidelines for Americans, 2020-2025* (a U.S. government work in the public domain): 164 pages, 592 passages.

Everything below is for engineers.

## Technical summary

A remote [MCP](https://modelcontextprotocol.io) server with two parts:

- **OAuth 2.1 for an MCP server**: discovery, dynamic client registration, a consent screen, PKCE, scoped tokens, refresh-token rotation and revocation.
- **Retrieval you can measure**: keyword, vector and hybrid search over the same corpus, scored on a 60-question golden set, with a gate that fails when retrieval gets worse.

## Quick start

```bash
npm install
OWNER_PASSWORD=choose-one npm run dev      # http://localhost:3000/mcp
npx @modelcontextprotocol/inspector        # connect to http://localhost:3000/mcp and sign in
```

Needs Node 20 or later. No API keys: embeddings run locally (`all-MiniLM-L6-v2` through transformers.js, about 23 MB on first use).

```bash
npm test            # 25 tests: OAuth flow, tools, ranking, index freshness
npm run eval        # retrieval eval table
npm run eval:gate   # fails if hybrid recall drops below the baseline
npm run check       # typecheck + tests + eval gate: run before every push
npm run index       # rebuild data/index after changing the corpus or chunking
```

## What the model can do

| Tool | Needs scope | Returns |
|---|---|---|
| `get_library_summary` | `library:search` | Sections and passage counts |
| `search_library` | `library:search` | Up to 10 snippets with ids, sections and page numbers |
| `read_source` | `library:read` | One full passage with its citation |

Search returns snippets and reading returns full text on purpose. The owner can allow search without allowing full-text reads, and each tool checks the token's scopes itself.

## How sign-in works

```
client                         library-mcp                          owner's browser
  │  POST /mcp (no token)          │
  │ ─────────────────────────────► │
  │  401 + resource_metadata URL   │
  │ ◄───────────────────────────── │
  │  GET /.well-known/oauth-protected-resource/mcp, /.well-known/oauth-authorization-server
  │  POST /register                │
  │  open /authorize?code_challenge=…&scope=…&resource=…  ───────────────► consent screen
  │                                │ ◄── POST /consent (password, ticked scopes)
  │  redirect back with ?code=…    │
  │  POST /token (code + PKCE verifier)
  │  POST /mcp  Authorization: Bearer …
```

What the server enforces, each covered by a test in [`tests/oauth.test.ts`](tests/oauth.test.ts):

- **Consent is explicit and can be narrowed.** The owner sees the client's name, where they will be sent back to, and each requested scope with a checkbox. They can grant less than was asked, never more.
- **PKCE (S256) is required.** A wrong verifier fails, and a code works once and for one minute.
- **Tokens are bound to this resource** ([RFC 8707](https://www.rfc-editor.org/rfc/rfc8707)). A token issued for another resource is refused.
- **Tokens are opaque and stored hashed.** Access tokens last one hour.
- **Refresh tokens rotate.** Replaying an old one revokes every token from that grant, which is the signal that a refresh token leaked.
- **Revocation** ([RFC 7009](https://www.rfc-editor.org/rfc/rfc7009)): revoking a refresh token ends the grant.
- **The consent form cannot be used to guess the password.** Five wrong guesses close the request.
- **Client-supplied text is escaped** on the consent screen, which is served with a strict Content-Security-Policy.

The OAuth endpoints and metadata come from the official TypeScript SDK's `mcpAuthRouter`. The part written here is the provider behind it ([`src/oauth/provider.ts`](src/oauth/provider.ts), about 200 lines): consent, codes, tokens, rotation and revocation.

## Retrieval eval

`npm run eval` runs 60 questions through three search modes and checks whether a passage containing the question's gold phrase is in the top 5.

| Mode | recall@1 | recall@3 | recall@5 | MRR |
|---|---|---|---|---|
| keyword (BM25) | 40.0% | 56.7% | 60.0% | 0.482 |
| vector (MiniLM) | 45.0% | 70.0% | 75.0% | 0.566 |
| hybrid (reciprocal-rank fusion) | 48.3% | 66.7% | 76.7% | 0.582 |

Per-question ranks are in [`evals/RESULTS.md`](evals/RESULTS.md).

**What this shows.** Hybrid search is best at rank 1 and rank 5 and has the best MRR, but vector search alone is better at rank 3 (70.0% against 66.7%). Fusion pulls in keyword matches that help on exact terms ("cassava", "CACFP") and sometimes pushes a good semantic match down a place or two. On 60 questions a 3-point gap is two questions, so the honest reading is: hybrid and vector are close here, and both clearly beat keyword search. The server uses hybrid because exact-term questions are common in real use and it wins on the top result.

**The gate.** [`evals/baseline.json`](evals/baseline.json) sets a floor for hybrid recall@3 and recall@5. `npm run check` runs the type check, the tests and this gate, and exits non-zero below the floor, so a change to chunking, tokenizing or fusion cannot quietly make search worse. Query embeddings are cached in the repo, so the gate needs no model download, no network and no keys, and gives the same numbers every run. It runs locally by design: the repository has no hosted automation.

**Limits of this eval.**

- The questions were written with AI assistance from passages sampled across the document, then phrased the way a reader would ask. Every question is answerable, so this set does not measure how the system handles questions the library cannot answer.
- Each question has one gold phrase. The document repeats some facts in several chapters, so a few "misses" are cases where search returned a different passage that also answers the question. The real recall is somewhat higher than the table says, and I have not measured by how much.
- It measures retrieval only. Whether a model then answers correctly from the passages is a separate eval.

## Design choices

- **Stateless MCP endpoint.** Each request gets a fresh server and transport, so any instance can answer any call and nothing is lost on restart except in-memory auth state.
- **In-memory auth state.** Clients, codes and tokens live in four maps inside the provider. That is right for a single-owner demo and wrong for a shared deployment; the maps are private to one file so they can move behind a database without touching anything else.
- **One owner, one password.** There are no user accounts. Adding them means replacing the password check in `completeConsent` with a session lookup.
- **Local embeddings.** A small model keeps the project free to run and the eval reproducible. A larger hosted model would likely score higher; the eval is how you would find out.
- **Falls back to keyword search** if the embeddings are missing or stale, rather than failing.

## Layout

```
src/library/   chunking, BM25, embeddings, hybrid retrieval, index loading
src/oauth/     authorization provider and consent screen
src/mcp/       the three tools
src/app.ts     HTTP wiring
evals/         golden set, runner, baseline, results
data/          the corpus (extracted page text) and the committed index
tests/         25 tests
```

## Source and license

Code: MIT. Corpus: *Dietary Guidelines for Americans, 2020-2025*, U.S. Department of Agriculture and U.S. Department of Health and Human Services, [DietaryGuidelines.gov](https://www.dietaryguidelines.gov), public domain. Text was extracted from the official PDF with `scripts/extract_pdf.py`; extraction leaves some artifacts (split words, figure labels) that the retrieval has to cope with.

Built by Jingwen Hu with an AI-assisted workflow (Claude Code).
