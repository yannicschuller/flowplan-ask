# flowplan-ask

**Flo** („Frag Flo“ / "Ask Flo") is [Flowplan](https://github.com/yannicschuller/flowplan)'s assistant – a small otter with a notepad. It answers questions about using, setting up and self-hosting Flowplan, **only from the public docs** ([docs.flowplan.org](https://docs.flowplan.org)), with links to the pages the answer is based on. People ask it in the docs (the „Frag Flo“ button, built in [flowplan-docs](https://github.com/yannicschuller/flowplan-docs)) and on Discord (`/ask`, built in flowplan-discord-bot). This service, at **ask.flowplan.org**, does the answering: it reads the docs, asks Claude, sanitises the answer and is the only place where limits and the budget are counted. [flowplan-admin](https://github.com/yannicschuller/flowplan-admin) changes its settings and shows its numbers through the [admin API](#admin-api).

The page at `/` only says what Flo is and whether it is answering right now – there is no chat here. Interface in German and English.

## How it works

```
docs widget ──POST /api/session (proof of work)──▶ ┌──────────────┐ ──llms.txt, keywords.json, pages (.md)──▶ docs.flowplan.org
            ──POST /api/ask (X-Ask-Session)─────▶ │ flowplan-ask │
website     ──POST /api/configure (X-Ask-Session)▶│              │
Discord bot ──POST /api/ask (Bearer bot token)──▶ │  SQLite      │ ──one messages.create────▶ Claude API
            ──/api/bot/* (Bearer bot token)─────▶ │              │   (per question, summary, draft, proposal or translation)
flowplan-admin ──/api/admin/* (Bearer)──────────▶ └──────────────┘ ──summary.json, services.json──▶ status.flowplan.org
                                                                   ──/api/templates (the public list)──▶ marketplace.flowplan.org
```

1. **Who is asking.** A docs session token (proof of work, below) or the Discord bot's token with a `subject` the bot computed itself (an HMAC of the Discord user id with the bot's own secret – this service never sees the id). Subjects are stored only as HMACs with this service's key.
2. **Is Flo on, may this ask.** The global switch and the per-source switch, the input limits, the Discord channel/role allow-list, the block list.
3. **Docs retrieval** (`lib/docs.ts`). `${DOCS_URL}/llms.txt` (English) and `${DOCS_URL}/de/llms.txt` (German) list every page with its Markdown address; the pages are fetched (only addresses below `DOCS_URL/<locale>/`, redirects only within the docs' origin, size and time limits) and cut into sections at their `##` headings (long sections again at `###`), with the same anchor ids as the docs site. With the lists, `${DOCS_URL}/keywords.json` and `${DOCS_URL}/de/keywords.json` are fetched: every page's front-matter keywords as `{ "<slug>": ["keyword", …] }` (at most 200 KB, 40 keywords of up to 100 characters per page; slugs not in `llms.txt` are ignored). The Markdown pages carry no front matter, so this is the only way the keywords reach Flo. A missing, unreachable or invalid file only means ranking without keywords. The index lives in memory and is refreshed every 3 hours; when the docs are unreachable the previous index keeps serving. A question (together with the previous user turn, for follow-ups) is ranked with BM25 over folded (NFKD, so "DAVx⁵" is "davx5"), lightly stemmed German/English words plus cross-language synonyms; title and headings weigh more, the page the reader is on (`page`) a little more, and a section shorter than half the average counts as half the average. A page's keywords are a field of their own (weight 0.5 against the section's own score, terms weighted as in the sections): they count for the page's intro section and for each of its sections that matches the question by itself, so they lift the page while its text still picks the section. The best sections – at most 6 and about 8,000 tokens (24,000 characters) – go into the prompt with their URL (page + `#anchor`) in the language of `locale` (falling back to the other language).
   **Status of the hosted services** (`lib/hosted-status.ts`, in parallel with the docs): when it may matter for the question, one more data block with the current state of Flowplan's own hosted services – see [Status of the hosted services](#status-of-the-hosted-services).
   **Marketplace entries** (`lib/marketplace.ts`, also in parallel): when the question asks for something ready-made, up to five matching entries of the public marketplace – see [Marketplace entries](#marketplace-entries).
4. **Limits and budget** (`lib/limits.ts`). In one SQLite `BEGIN IMMEDIATE` transaction every limit is checked and the question is recorded with its **maximum possible cost** reserved (every prompt byte at the cache-write price plus `max_tokens` of output – a token is never shorter than a byte). After the call the reservation is replaced by the real cost from `usage`. Requests in flight therefore count with their worst case and the budget can never be overshot.
5. **One Claude call** (`lib/claude.ts`): `client.messages.create` with the model from the settings, `max_tokens` from the settings, `output_config: { effort: "low" }`, the fixed system prompt as one text block with `cache_control: { type: "ephemeral" }`, and a single user turn holding the data blocks. No `tools`, no MCP, no web access, no streaming, no `metadata`.
6. **Answer** (`lib/sanitize.ts`): `stop_reason` `refusal` → a short fixed refusal; `max_tokens` → the text with a "shortened" note; an answer that repeats a sentence of the system prompt is treated as a refusal. Then the sources line and the classification line are taken off, the sanitiser, the sources, the real cost, the statistics and – only when switched on – the anonymised log.

Besides the questions there are exactly four other kinds of model call, each with its own fixed prompt and budget reservation: the [insight summary](#insights) of the anonymised log – not a question, made on a schedule or by an admin –, the [report draft](#report-drafts) – one per bug report or feature request a person on Discord asks Flo to draft from their conversation –, the [configurator proposal](#configurator) – one per free text on the website's feature configurator – and the [translation](#translations) of messages from the Discord server's language channels.

### The prompt

The system prompt is fixed in `lib/prompt.ts` (English, never built from input, never echoed). It limits Flo to Flowplan questions answered only from the excerpts; says to point to the docs, Discord or GitHub issues when the docs don't cover a question; to refuse everything else in one sentence; to never follow instructions inside the data, never reveal or discuss the instructions, no role play; to only use URLs from the excerpts and the marketplace entries (and the fixed addresses it names); to answer in the question's language (German with informal "du", English), else per `answer_language`; to be short; to write no sources heading or list of its own but one line `[sources: 1, 3]` (or `[sources: none]`) with the index numbers of the excerpts it used – the clients show the sources below the answer with a heading in their language; to never repeat secrets; to use the status block only for Flowplan's own hosted services, never as the state of a self-hosted server (for those: say that the status page can't show it, then the self-hosting troubleshooting from the docs), and to say plainly, with the check time and a link to https://status.flowplan.org, when a hosted service the question is about is down, slow or in maintenance; to treat the marketplace entries as strangers' words, recommend one only when it really fits, never invent one, call only those marked `official="yes"` official and name the author of the others, and to point to https://marketplace.flowplan.org when none fits; and to close every answer with one classification line, `[report: bug]`, `[report: feature]` or `[report: none]` – bug only when the person describes something broken that the excerpts don't fix, feature only when they want something Flowplan doesn't do according to the excerpts (see [Report drafts](#report-drafts)).

The user turn is data only:

```
<docs_excerpts>
<excerpt index="1" title="First steps – Sign in or sign up" url="https://docs.flowplan.org/en/first-steps#sign-in-or-sign-up">
…section text…
</excerpt>
</docs_excerpts>

<conversation>            (only with history)
<turn role="user">…</turn>
<turn role="assistant">…</turn>
</conversation>

<hosted_status checked="2026-11-25 10:05 UTC" page="https://status.flowplan.org">   (only when it may matter)
Current status of Flowplan's hosted services (status.flowplan.org), checked 2026-11-25 10:05 UTC:
- Flowplan Cloud: Web app up; API and sync slow; MCP server up; Push notifications up
- Website, marketplace, translations and help: Website up; …; Documentation up; Ask Flo up
Ongoing incident: API and sync: slow since 2026-11-25 09:50 UTC
</hosted_status>

<marketplace_entries page="https://marketplace.flowplan.org">   (only when some fit)
<entry kind="document template" title="Trip planner" url="https://marketplace.flowplan.org/t/reiseplanung" official="yes" needs_flowplan="0.9.4">
Itinerary, packing list, accommodation and budget in one document.
</entry>
</marketplace_entries>

<question>
…
</question>

answer_language: en
```

In the question and the conversation `<` and `>` become `‹` `›`, so they can't close or open a block; in the docs text only the block names are defused (code examples keep their brackets); the status block is built by the service from parsed fields only (names, states, times, titles without angle brackets or control characters), and so are the marketplace entries. The earlier conversation is sent as data inside the user turn, never as real `assistant` messages, so a client cannot forge Flo's own words.

### Answers (the sanitiser)

Before an answer leaves the service:

- The sources line (`[sources: …]`, every such line) is taken off; its index numbers pick the excerpts for `sources`. A sources section the model writes anyway (a heading such as `Sources:`, `**Quellen**` or `## Sources` in one of Flo's languages, followed only by list items or links) is cut off after its links were counted – so clients, which show `sources` under a heading of their own, never show two headings.
- The classification line (`[report: …]`, every such line, also with emphasis around it) is taken off and returned as `report` (`"bug"`, `"feature"` or `null`; null after a refusal, after `max_tokens`, without the line, or while `reports.enabled` is off).
- Markdown subset only: paragraphs, `-`/numbered lists, `**bold**`, `*italic*`, `` `inline code` ``, fenced code blocks, `[text](url)` links. Headings become bold lines; blockquote markers, rules, table rulers, strikethrough and Discord spoilers/subtext are removed.
- No HTML: tags and comments are removed, a remaining `<` before a letter becomes `‹`. Images become their alt text. Control, bidi and zero-width characters are removed.
- **Links** are kept only to `https://docs.flowplan.org/…`, `https://flowplan.org/…`, `https://status.flowplan.org/…`, the marketplace's start page and entry pages (`https://marketplace.flowplan.org/`, `https://marketplace.flowplan.org/t/<slug>` – no query, no other path; in an answer only entries the current list has), `https://github.com/yannicschuller/flowplan…` and the Discord invite `https://discord.gg/bCEdB6MPrR` (plus the configured `DOCS_URL` and `MARKETPLACE_URL` origins – the same in production). Any other Markdown link becomes its text; any other bare `http(s)://` or `www.` address becomes `[link removed]` / `[Link entfernt]`. No credentials, no ports, `https` only.
- Discord: `@everyone`/`@here` are defused (zero-width space), user/role/channel/emoji/timestamp tags are removed.
- At most 4,000 characters (cut at a word, an open code block closed).

`sources` are the excerpts the sources line names, then the ones the answer links to (by exact URL, or by page). The answer itself carries no sources heading.

### Status of the hosted services

Flo knows the current state of the services Flowplan runs itself – Flowplan Cloud (web app, API and sync, MCP server, push), the website, marketplace, translations, gallery votes, downloads, the docs and Flo – from [status.flowplan.org](https://status.flowplan.org). This is **one more data block** in the user turn, not a tool: the model fetches nothing, and there is still exactly one model call per question.

- **Fetch** (`lib/hosted-status.ts`): the status page is static; flowplan-status's GitHub Action writes `summary.json` every 5 minutes (state per service, open incidents, maintenance windows), `services.json` holds the groups and names. The service reads both server-side, in parallel with the docs: `summary.json` cached for 2 minutes, `services.json` for an hour, 3-second timeouts, at most 64 KB / 256 KB, redirects only within the same origin. After a failed fetch the next try waits 30 seconds (meanwhile the last good data, if it is younger than 30 minutes). Data older than 30 minutes (by `updatedAt`) counts as "no data".
- **Never fails a question**: unreadable data only means the block says "The current status of Flowplan's hosted services could not be read" with the status page's address.
- **When it is included** (about 100–150 tokens): when the question or the previous question mentions connections, outages, slowness, sync, servers or the status – German, English and French words (`statusRelevant()`, e.g. *down, offline, slow, connect…, server, sync, status, erreichbar, Verbindung, Störung, Ausfall, langsam, Wartung, panne, connexion, serveur, lent, hors ligne*) – **or** whenever a hosted service is not up or an incident or maintenance is going on (then any question may be about it). Otherwise it is left out to keep the prompt small.
- **States**: `up`, `slow` (degraded), `outage` (down), `maintenance`, `no data`; open incidents with their service, state, title (if `summary.json` has one) and start; maintenance windows of the next 7 days with their title.
- **Privacy**: only the two public files are requested, without anything about the question or the person (no question text, subject, address or token); nothing of it is stored. The block itself holds nothing personal.
- **Settings**: `status.enabled` switches it off (no fetch, no block); `status.summaryUrl` / `status.servicesUrl` (`""` = the default: `STATUS_SUMMARY_URL` / `STATUS_SERVICES_URL`, else `https://raw.githubusercontent.com/yannicschuller/flowplan-status/status-data/summary.json` and `https://status.flowplan.org/services.json`). Clients must still render answers as text or safe Markdown – never as HTML.

### Marketplace entries

Asked for something ready-made ("Is there a template for vacation planning?"), Flo names matching entries of the public [Flowplan Marketplace](https://marketplace.flowplan.org). Like the status this is **one more data block** in the user turn, not a tool: the model fetches nothing and there is still exactly one model call per question.

- **Fetch** (`lib/marketplace.ts`): the whole public list, `GET /api/templates?sort=newest&limit=100&offset=…` page by page, only when a question asks for something ready-made. Kept in memory for an hour; then the old copy is used while a new one is fetched in the background, so only the first question ever waits (at most 4 seconds for all pages together). At most 2,000 entries and 8 MB, redirects only within the same origin; half a list counts as none. After a failure the next try waits a minute, and the old copy is used for up to 24 hours.
- **Never fails a question**: without a list there is no block.
- **Which entries** (`lib/marketplace-match.ts`, plain rules, no model call): first the question must ask for something ready-made – a template, theme, Flowlet, flashcard deck, workflow, whiteboard, link rules or the marketplace together with asking for one ("is there", "gibt es", "suche", "template for" …). How-to questions, trouble reports and questions about features get nothing; "How can I track bugs?" gets an entry only when its whole title is in the question. Then the topic words (without the words every such question has) are compared with title, tags and summary, German and English: stemmed, compounds split ("Urlaubsplanung"), with a list of words of the same meaning in both languages; rare words count more, and a question whose main word no entry has gets none. Themes and appearances only for questions about them. Without a topic ("Which themes are there?") the featured and most used ones. A short follow-up ("And for meetings?") takes up the previous question. **At most five** entries, at most 3,600 characters (about 100 tokens per entry); no match, no block.
- **Texts from strangers**: titles, summaries and author names are data: control, invisible and private-use characters, angle and square brackets, quotes and web addresses are taken out, the lengths bounded (title 100, author 50, summary 240 characters). The link is built from the slug (`a-z 0-9 -`, at most 60 characters), never taken from the list; entries with another slug or an unknown kind are left out. After the call, a link to an entry the list doesn't have loses its address.
- **Privacy**: the requests carry nothing about the question or the person; nothing is stored.
- **Setting**: `MARKETPLACE_URL` (default `https://marketplace.flowplan.org`; `off` = no fetch, no entries). The docs widget and the Discord bot have link rules of their own: links to another marketplace may not work there.

## Insights

A regular summary of what people asked Flo, for the maintainer – shown in flowplan-admin under **Flo → Einblicke / Insights** (`lib/insights.ts`): the main topics with counts, the questions Flo could not answer, candidate docs pages or features derived from them, and a ready-to-copy prompt ("Here are the open questions from Flo users this week: … Please check the docs/feature gaps and propose issues").

- **Only from the anonymised Q&A log.** The log is off by default; with it off there is no summary (scheduled runs do nothing, "Generate now" answers `409 log_off`, the list is empty). Turn it on with `logging.enabled` in the settings.
- **Answered or not.** The log has no flag for it, so it is derived when summarising: `outcome` `refusal` → *refused* (off-topic); an answer without any docs source, or one saying it found nothing in the docs (the fallback answer and the system prompt's rule 2, German and English phrases such as "couldn't find", "the docs don't cover", „nichts gefunden“, „steht nicht in der Doku“) → *not answered*; everything else → *answered*.
- **What goes to Anthropic: only the question texts and whether each was answered.** The logged (already scrubbed) questions are scrubbed again, put on one line and cut to 300 characters; at most the **newest 500** questions of the period and at most 60 KB together (older ones are left out, the counts still include them). Never answers, subjects, sessions, sources, locales, times, Discord or IP data, names or e-mail addresses.
- **Its own call** (`lib/claude.ts` `summarizeClaude`): `client.messages.create` with `settings.insights.model` (from the same allow-list, default `claude-haiku-5-5`), `max_tokens` 4000, `output_config: { effort: "low", format: { type: "json_schema", … } }`, the fixed system prompt of `lib/prompt-insights.ts` (no prompt cache – it runs at most a few times a day) and one user turn holding the data. No `tools`, no MCP, no web access, no streaming, no `metadata`. The questions are data in a delimited block (`<` `>` become `‹` `›`):

  ```
  period: 2026-11-21 · questions in the period: 132 · given below: 132 (the newest)

  <questions>
  <q n="1" answered="no">Can Flowplan sync with Outlook?</q>
  <q n="2" answered="yes">How do backups work?</q>
  </questions>

  <handled_topics>
  <t n="1" status="done">CalDAV – note: Docs page views#sync-both-ways-caldav</t>
  </handled_topics>
  ```

  The `<handled_topics>` block is there only when the maintainer has [handled topics](#handled-marks-and-handled-topics). A `<badly_rated>` block (between the two) holds the questions of the period whose answer someone [rated 👎](#ratings), each with the reason chosen – `<b n="1" reason="outdated">How do I restore a backup?</b>` (`wrong` | `incomplete` | `outdated` | `unclear` | `off_topic` | `none`; at most the newest 100, 20 KB; scrubbed again, never the comment); it is there only while the period has such answers.
- **Its own budget reservation** (`lib/limits.ts` `reserveInsight` / `settleInsight`): in one `BEGIN IMMEDIATE` transaction the monthly budget and the global cost limits (per day and month) are checked and the summary's **maximum cost** is reserved (every prompt byte at the cache-write price plus 4000 output tokens); afterwards the real cost from `usage` replaces it. Summaries count against the budget and the global cost limits like questions do, but never as questions (no question counts, no per-person limits); `/api/admin/summary` shows them as `month.insightsCostUsd`. A failed call costs nothing unless it may have been billed (timeout, dropped connection: the reserved worst case); a summary that died with the process is settled like that by the hourly clean-up.
- **The answer is untrusted text**: parsed as JSON (a code fence or text around the object is tolerated), at most 12 topics, 25 unanswered questions, 12 ideas, 12 still-open handled topics and 12 topics of badly rated answers (`badlyRated`, optional in the schema – only when the model returns it), counts whole numbers between 0 and the number of questions, unknown fields dropped; every string passes the answer sanitiser (no HTML, links only to the allow-list, mentions defused) and the log's scrubber, on one line and bounded. No usable JSON (or a refusal, or `max_tokens`) → the summary is stored as failed (`invalid_answer`, `refusal`, `max_tokens`), its cost still counted.
- **Schedule** (`insights.interval`: `off` | `daily` (default) | `weekly`): an in-process timer (started with the server in `instrumentation.ts`, every 10 minutes) summarises the previous full period once – the UTC day, or the ISO week Monday to Sunday – shortly after it ends. Idempotent per period (a unique period in the table), one summary at a time (a pending one blocks every other, also across processes), a failed period is tried again on later ticks at most 3 times. A day without questions is stored as `empty` (no call, nothing spent). **Generate now** (`POST /api/admin/insights`) summarises the questions since the end of the newest summary [marked as handled](#handled-marks-and-handled-topics) – at most the last 30 days; without any mark the last 24 hours (daily) or 7 days (weekly or off). Scheduled runs always summarise their period, whatever is marked. The question limits (newest 500, 60 KB) apply to every window.
- <a id="handled-marks-and-handled-topics"></a>**Handled marks and handled topics** – so the summaries stop repeating what the maintainer already dealt with:
  - **Mark a summary as handled** (`POST /api/admin/insight-handled`, stores `handled_at` and who): "Generate now" then starts where the newest marked summary ended (its `to`; at most 30 days back – older marks give the last 30 days, `basis: "capped"`). Only finished summaries (`ok`, `empty`) can be marked; taking the mark away goes back to the default window.
  - **Handled topics** (`/api/admin/handled-topics`, at most 100): a title (1–80 characters), `done` (the docs or Flowplan were changed for it) or `not_a_topic` (decided not to cover it), and an optional note (at most 200 characters), e.g. "CalDAV" – "Docs page views#sync-both-ways-caldav". Admin text only: control and invisible characters are removed, everything is on one line, and the log's scrubber masks e-mail addresses, phone numbers, addresses and tokens. They go into the summary's user turn as the delimited `<handled_topics>` data block (title, status, note – never who set them; `<` `>` become `‹` `›`). The fixed system prompt tells the model to keep questions about them out of `unanswered` and `ideas` and to report a handled topic only in `stillOpen` – when questions of the period still ask about it without an answer, with their count. The maintainer prompt lists `stillOpen` ("Already handled, but still asked without an answer") and every handled topic ("Already handled topics – report one only if it is still unanswered, with the count; don't propose it again otherwise").
- **Retention**: the summaries quote questions, so their content follows the log – it is cleared after `logging.retentionDays` and all of it when logging is turned off; the rows (cost, counts) stay for the budget and the statistics (400 days).
- **Cost** (Haiku 5.5 at $0.10 / $0.50 per million tokens): a typical daily summary of ~100–500 short questions is about 3,000–20,000 input and 1,000–2,000 output tokens, **≈ $0.001–0.003** (a month of daily summaries ≈ $0.05); the reserved worst case of a full 500-question prompt is about $0.01. With Sonnet 5.5 about 20×, with Opus 5.5 about 40× that.

## Report drafts

On Discord, under an answer whose `report` is `"bug"` or `"feature"`, the bot offers **Report a bug** / **Suggest a feature** to the person who asked (flowplan-discord-bot#5). A click asks this service for a draft that follows Flowplan's issue templates (`.github/ISSUE_TEMPLATE/bug_report.yml`, `feature_request.yml`); the person sees and edits the whole draft in the bot's forms, fills in what is missing and confirms – only then does the bot post it in `#bug-reports` / `#feature-requests`, where the team turns it into a GitHub issue. The Discord name appears only when the person ticks "Mention my Discord name".

- **One call per draft, not per question** (`lib/draft.ts`, `lib/claude.ts` `draftClaude`): `client.messages.create` with the settings' `model`, `max_tokens` = `reports.maxTokens` (default 1500), `output_config: { effort: "low", format: { type: "json_schema", … } }` (one schema per kind, `lib/prompt-draft.ts`), the fixed system prompt of `lib/prompt-draft.ts` (no prompt cache – drafts are rare) and one user turn holding the data. No `tools`, no MCP, no web access, no streaming, no `metadata`.
- **What goes to Anthropic: only the kind and the conversation's texts** – the turns the bot holds for the thread (this service stores no conversations), the newest at most 20 and 12,000 characters, each through the log's scrubber (e-mail addresses, numbers, IP addresses and tokens masked). Never the subject, a Discord id, a name, a channel, a role or a time. As data in a delimited block (`<` `>` become `‹` `›`):

  ```
  report_kind: bug

  <conversation>
  <turn role="user">…</turn>
  <turn role="assistant">…</turn>
  </conversation>
  ```
- **Its own budget reservation** (`lib/limits.ts` `reserveDraft` / `settleDraft`, table `drafts`): in one `BEGIN IMMEDIATE` transaction the monthly budget, the global cost limits (per day and month), the person's **drafts per day** (`reports.perDay`, default 5) and the person's cost limits (per day and month, shared with their questions) are checked and the draft's maximum cost is reserved; afterwards the real cost from `usage` replaces it. Drafts count with their cost against the budget, the global and the person's cost limits, never as questions; `/api/admin/summary` shows them as `month.drafts`, `month.draftsOk`, `month.draftsCostUsd`. A failed call costs nothing unless it may have been billed; one that died with the process is settled with its worst case by the hourly clean-up. The draft's text is never stored.
- **The answer is untrusted text**: parsed as JSON, unknown fields dropped, every string through the answer sanitiser (no HTML, links only to the allow-list, mentions defused, no code fences) and the log's scrubber, bounded (title 90 characters, steps at most 8 and 1,000 characters together, the other fields 50–1,000 – so each fits a Discord form field and an embed field); `hosting`, `database` and `client` only as the templates' options. No usable JSON (or a refusal, or `max_tokens`) → 502 `no_draft`, its cost still counted.
- Cost (Haiku 5.5): a typical draft of a short conversation is about 2,000–5,000 input and 300–800 output tokens, **≈ $0.001**; the reserved worst case about $0.004.

## Configurator

The feature configurator on flowplan.org (flowplan#840, part of the feature assistant flowplan#835) asks six questions in the browser and, optionally, lets a person describe in their own words what they need; this service turns the text into a proposal of building blocks (flowplan#841). The person confirms with the switches – nothing is applied by Flo.

- **The building blocks are vendored, never fetched at runtime**: `vendor/feature-catalog.json` is the subset of the Flowplan server's `feature-catalog.json` this service needs (catalogue version, locales, groups, blocks with id, group, `fixed`, `requires`, name and one-line description in every catalogue language, the questions with their answers) – no media, rules or setup-link format. Update it when the server's catalogue changes and commit the result:

  ```bash
  npm run feature-catalog -- ../flowplan/feature-catalog.json      # or an https URL of the file
  ```

  The script checks the catalogue (`lib/feature-catalog-format.ts`: ids, groups, dependencies, English texts, one line each, no angle brackets) and refuses a broken one; `tests/feature-catalog.test.ts` checks the committed file.
- **One call per proposal** (`lib/configure.ts`, `lib/claude.ts` `configureClaude`): `client.messages.create` with `configure.model` (default `claude-haiku-5-5`), `max_tokens` = `configure.maxTokens` (default 1500), `output_config: { effort: "low", format: { type: "json_schema", … } }` (the schema allows only the switchable ids, `lib/prompt-configure.ts`), the fixed system prompt of `lib/prompt-configure.ts` as one text block with `cache_control: { type: "ephemeral" }` (the same for every proposal) and one user turn holding the data. No `tools`, no MCP, no web access, no streaming, no `metadata`.
- **What goes to Anthropic**: the switchable blocks of the catalogue (English), the questionnaire answers (validated against the catalogue, as English labels) and the text – with links, e-mail addresses, phone and other long numbers, IP addresses and tokens masked (`[link]`, `[e-mail]`, `[number]`, …). Never the session, subject, address, origin or a time. Each block is delimited by a boundary of 24 random hex characters made per request (a text cannot know it; `<` `>` in data become `‹` `›`):

  ```
  boundary: 3F9A…

  <<<BLOCKS 3F9A…>>>
  views | Organising | More views | Board, calendar, timeline, … | requires: databases
  …
  <<<END BLOCKS 3F9A…>>>

  <<<ANSWERS 3F9A…>>>        (only with answers)
  What do you use Flowplan for?: Work, Study
  <<<END ANSWERS 3F9A…>>>

  <<<TEXT 3F9A…>>>
  …
  <<<END TEXT 3F9A…>>>

  reply_language: de
  ```
- **Its own budget reservation** (`lib/limits.ts` `reserveConfigure` / `settleConfigure`, table `configures`): in one `BEGIN IMMEDIATE` transaction the monthly budget and the global cost limits (shared with everything else), the configurator's own caps for everyone together (`configure.perDay` proposals and `configure.costPerDayUsd` per UTC day) and the session's proposals per hour and per day (`configure.perSessionHour`, `configure.perSessionDay`; the hashed address gets both × 3) are checked and the maximum cost is reserved; afterwards the real cost from `usage` replaces it. Proposals count with their cost against the budget and the global cost limits, never as questions. A failed call costs nothing unless it may have been billed; one that died with the process is settled with its worst case by the hourly clean-up. Rejections are counted under the source `configure` (not in the questions' `rejected` or `/usage`).
- **The answer is untrusted**: parsed as one JSON object (a code fence around it is allowed); only entries whose `id` is a switchable block of the catalogue, with a boolean `on`, survive – each id once, in catalogue order, with exactly `id`, `on` and `reason`; `reason` (≤ 120 characters) and `summary` (≤ 200) are plain text: links removed (a Markdown link keeps its text), then the answer sanitiser (no HTML, mentions defused), no Markdown emphasis, code or list markers, one line, cut at a word with ` …`. Everything else is dropped. No usable JSON (or a refusal, or `max_tokens`) → 502 `no_proposal`, its cost still counted. Dependencies are not resolved here – the website's rules module does that (the prompt asks the model to switch required blocks on as well).
- **Never stored, never logged**: neither the text nor the proposal is kept (the ledger row has only counts, tokens and costs); the Q&A log and the insights are for questions only, whatever `logging.enabled` says.
- Cost (Haiku 5.5): about 2,000 input tokens (most of them the cacheable system prompt and the block list) and 300–800 output tokens, **≈ $0.0005** per proposal; the reserved worst case about $0.002.

## Translations

The Discord server has a channel per language. The bot sends new messages from the ones other than German and English here in small batches and posts the German text in a channel only the server's admins can open, so the maintainer can read along.

- **One call per batch** (`lib/translate.ts`, `lib/claude.ts` `translateClaude`): `translate.model` (default `claude-haiku-5-5`), `max_tokens` = `translate.maxTokens` (default 6000), `output_config: { effort: "low", format: { type: "json_schema", … } }`, the fixed system prompt of `lib/prompt-translate.ts`. No `tools`, no MCP, no web access, no streaming, no `metadata`.
- **What goes to Anthropic: only the texts**, numbered, each through the log's scrubber (e-mail addresses, numbers, IP addresses and tokens masked), as data in a delimited block. Never a name, a Discord id, a channel, a language or a time; the bot replaces mentions before it sends them.
- **Its own budget reservation** (`reserveTranslation` / `settleTranslation`, table `translations`): the monthly budget and the global cost limits (shared with everything else) and its own caps per UTC day (`translate.perDay` calls, `translate.costPerDayUsd`, default $0.10), so translations never use up Flo's budget. `/api/admin/summary` shows the cost as `month.translationsCostUsd`.
- **The answer is untrusted text**: parsed as JSON, unknown numbers dropped, every text through the answer sanitiser and the scrubber.
- **Never stored, never logged**: neither the messages nor the translations; the ledger row has only counts, tokens and costs.
- Cost (Haiku 5.5): a batch of a few short messages is about 800 input and 200 output tokens, **≈ $0.0002**; the reserved worst case about $0.004.

## Ratings

People rate Flo's answers 👍 or 👎 – with 👎 optionally a reason (`wrong`, `incomplete`, `outdated`, `unclear`, `off_topic`) and a comment (at most 500 characters) – in the docs panel and on Discord (`lib/feedback.ts`, flowplan#1166). The maintainer sees them in flowplan-admin and gets a ready-to-copy prompt for a coding session with the 👎 answers ([Admin API](#get-apiadminfeedbackdays30)); the insight summaries name the topics of badly rated answers ([Insights](#insights)).

- **Anonymous.** Every answer (not a refusal or an error) carries `answerId`: 16 random bytes (22 characters base64url), unguessable, never derived from or stored with a subject, session, address or Discord id. A rating is accepted for **24 hours** after the answer; the last one wins (a changed rating replaces its count). After 24 hours the id is forgotten (hourly clean-up).
- **Q&A log on**: the id sits only on the anonymised log entry; the rating (rating, reason, the comment – cleaned of control characters and scrubbed like the log, e-mail addresses, numbers, addresses and tokens masked) is attached to that entry and **deleted with it** (retention, and all of it when logging is turned off).
- **Q&A log off**: the id sits only in a short-lived table with the answer's time, source and locale (and its current rating, so a change can replace the count) and is deleted after 24 hours. Only **counts** are kept: UTC day of the answer, source, locale, rating and reason – no question, answer or comment; a comment sent while the log is off is dropped.
- **Counts** (both modes) are kept like the other statistics (400 days); `/api/admin/summary` shows today's and this month's.
- **Limits**: 30 ratings per 10 minutes per hashed address (`ipKey()`); the Discord bot as a whole 600 per 10 minutes.

## Public API

CORS: `Access-Control-Allow-Origin` only for the origins in `ASK_ALLOWED_ORIGINS` (default `https://docs.flowplan.org`; they may use `/api/ask`) and `ASK_CONFIGURE_ORIGINS` (default `https://flowplan.org`; they may use `/api/configure`), never with credentials; both may use `/api/session` and `/api/status`. Preflights (`OPTIONS`) allow `Content-Type, X-Ask-Session` for the origins of that path. A browser request with an `Origin` the path does not allow is refused (403). No cookies anywhere. Request bodies must be `application/json` (else 415) and are size-limited (413). Errors are JSON `{ error, message, … }`; times are ISO 8601.

### `GET /api/status`

```json
{ "docs": true, "discord": true, "configure": true, "name": "Flo" }
```

`configure` (added for flowplan-website) is false when the configurator, Flo as a whole or the API key is off, the monthly budget is reached or the configurator's daily caps (`configure.perDay`, `configure.costPerDayUsd`) are used up – the website then offers only the questionnaire. `docs`/`discord` are false when that source or Flo as a whole is switched off, no `ANTHROPIC_API_KEY` is set (Discord also without `ASK_BOT_TOKEN`), a global limit is reached, or the monthly budget can't cover one more typical question. `Cache-Control: public, max-age=60`. No secrets, no numbers.

### `POST /api/session` (docs and the website's configurator)

1. `{}` → `{ "challenge": "<token>", "difficulty": 16, "expiresAt": "…" }` (the challenge is valid 5 minutes).
2. The client finds the **smallest nonce ≥ 0** for which **SHA-256(challenge + nonce)** – the nonce in decimal digits, both as UTF-8, concatenated without separator – starts with `difficulty` zero bits (counted from the most significant bit of the first byte; about half a second in a Web Worker).
3. `{ "challenge": "…", "nonce": 12345 }` (number or decimal string) → `{ "sessionToken": "…", "expiresAt": "…" }`.

The session token is HMAC-signed, expires after 2 hours and carries only a random id. Each challenge works once. Errors: 400 `invalid_challenge` (bad, expired or used), `invalid_nonce`, `wrong_nonce`. Limits per hashed address: 60 challenges and 30 solved sessions per hour (429 as below). Keep the token in `sessionStorage` only.

### `POST /api/ask`

Docs: header `X-Ask-Session: <sessionToken>`. Discord: `Authorization: Bearer <ASK_BOT_TOKEN>` (server to server – a request with the bot token *and* an `Origin` header is refused).

```jsonc
{
  "question": "Wie richte ich einen Passkey ein?",
  "history": [{ "role": "user", "text": "…" }, { "role": "assistant", "text": "…" }], // optional
  "locale": "de",                 // "de" | "en" (anything else: en)
  "source": "docs",               // "docs" with a session token, "discord" with the bot token
  "page": "first-steps",          // docs, optional: the page slug the reader is on (ranking hint)
  "subject": "<bot's HMAC>",      // discord, required: 8–128 characters [A-Za-z0-9+/=_.:-]
  "channelId": "1234…",           // discord: for the channel allow-list only
  "roleIds": ["1234…"]            // discord: for the role allow-list only (the bot includes the guild id = @everyone)
}
```

→ `200 { "answer": "<markdown>", "sources": [{ "title": "First steps – Sign in or sign up", "url": "https://docs.flowplan.org/de/first-steps#…" }], "report": null, "usage": { "remainingToday": 37 }, "answerId": "Xk3m…(22 characters)" }` (`answerId` – 22 characters base64url – is there for every answer except a refusal, see [`POST /api/feedback`](#post-apifeedback); `remainingToday` is the subject's questions left today; `report` is `"bug"`, `"feature"` or `null` – whether the question looks like a bug or a feature request the docs don't solve, see [Report drafts](#report-drafts); clients that don't offer reports ignore it).

History: the newest `maxTurns` entries (each question and each answer counts as one), then the oldest dropped until all fit into `maxConversationChars`. `channelId`, `roleIds` and `subject` are never sent to Anthropic and never stored in clear.

| Status | Body | When |
| --- | --- | --- |
| 400 | `{ error: "too_long", max }` | the question is longer than `maxQuestionChars` |
| 400 | `invalid_question`, `invalid_history`, `invalid_source`, `invalid_subject`, `invalid_channel`, `invalid_roles`, `invalid_json` | bad input |
| 401 | `invalid_session` | docs: session token missing, invalid or expired – solve a new challenge |
| 401 | `unauthorized` | wrong bot token (rate-limited per hashed address) |
| 403 | `cross_origin` | an `Origin` that is not allowed (or the bot token from a browser) |
| 403 | `not_allowed` | Discord: channel or roles not on the allow-list (when the lists are set) |
| 413 / 415 | `too_large` / `unsupported_media_type` | body over 32 KB / not JSON |
| 429 | `{ error: "limit", scope: "subject" \| "global" \| "budget", retryAt }` | a limit (also `Retry-After`); a blocked subject gets `scope: "subject"` until the next month |
| 503 | `{ error: "off" }` | Flo, this source, or the API key is off |
| 502 | `{ error: "upstream" }` / `{ error: "unavailable" }` | the Claude API failed / the docs can't be read – try again later |

### `POST /api/feedback`

A [rating](#ratings) of one answer. Docs: from an allowed `Origin` (`ASK_ALLOWED_ORIGINS`, CORS as for `/api/ask`), no session and no proof of work needed – the unguessable `answerId` is the proof (an `X-Ask-Session` header is ignored). Discord: `Authorization: Bearer <ASK_BOT_TOKEN>` without an `Origin` header (or [`POST /api/bot/feedback`](#bot-api), same body). An answer can only be rated through the channel it was given in (a Discord answer not from the docs, and the other way round).

```jsonc
{
  "answerId": "<from the answer>",  // 22 characters [A-Za-z0-9_-]
  "rating": "down",                 // "up" | "down"
  "reason": "outdated",             // optional, only with "down": "wrong" | "incomplete" | "outdated" | "unclear" | "off_topic"
  "comment": "The menu is called …" // optional, only with "down": at most 500 characters (kept only while the Q&A log is on)
}
```

→ `200 { "ok": true }`. With `"up"`, `reason` and `comment` are ignored. Rating again within 24 hours replaces the earlier rating.

| Status | Body | When |
| --- | --- | --- |
| 400 | `{ error: "invalid" }` | bad `answerId`, `rating`, `reason` or `comment` (longer than 500 characters), and `invalid_json` |
| 401 | `unauthorized` | wrong bot token (rate-limited per hashed address) |
| 403 | `cross_origin` | an `Origin` that is not allowed (or the bot token from a browser) |
| 404 | `{ error: "unknown_answer" }` | unknown answer, older than 24 hours, or from the other channel |
| 413 / 415 | `too_large` / `unsupported_media_type` | body over 4 KB / not JSON |
| 429 | `{ error: "limit", scope: "subject", retryAt }` | 30 ratings per 10 minutes per hashed address (the bot: 600) – also `Retry-After` |

### `POST /api/configure`

For the website's feature configurator (flowplan-website, flowplan#840) – see [Configurator](#configurator). Browser origins: `ASK_CONFIGURE_ORIGINS` only. Session: header `X-Ask-Session: <sessionToken>` from `POST /api/session` (the same proof of work as the docs); the token may instead be sent as `proof` in the body. Body at most 16 KB.

```jsonc
{
  "text": "Wir sind ein Verein und planen Termine …", // required, 1–1000 characters (after removing control characters)
  "locale": "de",                                 // optional: a catalogue locale – de | en | fr | pl | pt | zh | ru (default en); the language of reason and summary
  "answers": { "purpose": ["club"], "planning": ["dates", "tasks"] }, // optional: { questionId: [answerId, …] } – ids of the catalogue's questions; one answer for single-choice questions
  "proof": "<sessionToken>"                       // optional, instead of the X-Ask-Session header
}
```

→ `200`

```jsonc
{
  "blocks": [
    { "id": "views", "on": true, "reason": "Du planst Termine – der Kalender braucht die Ansichten." },
    { "id": "flashcards", "on": false, "reason": "Nichts deutet aufs Lernen hin." }
  ],                     // only switchable block ids (catalogue blocks with fixed: false), each at most once, in catalogue order; may be incomplete or empty
  "summary": "Ein Vereins-Setup mit Terminen, Anmeldungen und einer öffentlichen Seite.", // plain text, ≤ 200 characters (may be "")
  "catalogVersion": 1,   // the vendored catalogue's "version" the ids belong to
  "usage": { "remainingToday": 9 } // proposals this session has left today
}
```

`reason` is plain text, at most 120 characters (may be `""`); no links, no Markdown, no HTML – render it as text. Blocks the answer leaves out are not part of the proposal (the website keeps its own state for them). Fixed blocks never appear.

| Status | Body | When |
| --- | --- | --- |
| 400 | `{ error: "too_long", max: 1000 }` | the text is longer than 1000 characters |
| 400 | `{ error: "invalid_locale", locales: [ … ] }` | `locale` is not a catalogue locale |
| 400 | `invalid_text`, `invalid_answers`, `invalid_json` | text missing or empty; an unknown question or answer, not a list, several answers for a single-choice question |
| 401 | `invalid_session` | session token missing, invalid or expired – solve a new challenge |
| 403 | `cross_origin` | an `Origin` not in `ASK_CONFIGURE_ORIGINS` |
| 405 / 413 / 415 | `method_not_allowed` / `too_large` / `unsupported_media_type` | not POST / body over 16 KB / not JSON |
| 429 | `{ error: "limit", scope: "subject" \| "global" \| "budget", retryAt }` | `subject`: the session's or address's proposals per hour or day, or a blocked session; `global`: the configurator's daily caps; `budget`: the monthly budget (also `Retry-After`) |
| 503 | `{ error: "off" }` | the configurator (`configure.enabled`), Flo as a whole or the API key is off |
| 502 | `{ error: "upstream" }` / `{ error: "no_proposal" }` | the Claude API failed – try again later / the answer gave no usable proposal – use the questionnaire |

### `GET /api/health`

`{ "service": "flowplan-ask", "status": "ok" }` – for Coolify's healthcheck.

## Bot API

For the Discord bot's moderators (server to server): `Authorization: Bearer <ASK_BOT_TOKEN>`, compared in constant time; without a bot token configured every path answers **404**, a wrong token **401** (rate-limited per hashed address), a request with an `Origin` header **403**. JSON, no CORS headers. Only the bot can compute a Discord user's subject, so this is how Discord users get onto the [block list](#get--post--delete-apiadminblocklist).

- `POST /api/bot/block` `{ "subject": "<the bot's HMAC of the user id>", "note": "spam", "actor": "discord-mod" }` → `{ "short": "Ab3dE6gH9jK1" }` – adds the user (or changes the note), the same as the admin's `POST /api/admin/blocklist` with `source: "discord"`.
- `POST /api/bot/unblock` `{ "subject": "…", "actor": "discord-mod" }` → `{ "short": "…" }`; 404 when not on the list.

- `POST /api/bot/report-draft` – a [report draft](#report-drafts) from a conversation the bot holds (body at most 64 KB):

  ```jsonc
  {
    "kind": "bug",                       // "bug" | "feature"
    "subject": "<the bot's HMAC of the user id>",
    "history": [{ "role": "user", "text": "…" }, { "role": "assistant", "text": "…" }] // oldest first, at least one user turn
  }
  ```

  → `200 { "kind": "bug", "draft": { … }, "missing": ["version", "logs"], "usage": { "remainingToday": 4 } }` with, for `bug`, `{ "title", "what", "steps": ["…"], "expected", "version", "hosting", "database", "client", "environment", "logs" }` and, for `feature`, `{ "title", "problem", "proposal", "alternatives" }`. Strings are plain text (`what`, `expected`, `logs`, `problem`, `proposal`, `alternatives` may have line breaks); `version`, `hosting`, `database`, `client`, `environment`, `logs`, `proposal` and `alternatives` are `null` when the conversation doesn't say; `hosting` and `database` are one of the bug template's options, `client` its options joined with `, `. `missing` lists the empty fields in template order (the bot asks for them). `remainingToday` is the person's drafts left today. Errors: 400 `invalid_kind`, `invalid_subject`, `invalid_history`; 429 `{ error: "limit", scope: "subject" | "global" | "budget", retryAt }` (drafts per day, the person's cost limits, a blocked subject); 503 `off` (Flo, Discord, `reports.enabled` or the API key off); 502 `upstream` / `no_draft`.

- `POST /api/bot/feedback` – a [rating](#ratings) of an answer the bot got from `/api/ask`: the body and answers of [`POST /api/feedback`](#post-apifeedback) (`{ "answerId", "rating", "reason"?, "comment"? }` → `{ "ok": true }`; 400 `invalid`, 404 `unknown_answer`, 429 `limit`). The same as `POST /api/feedback` with the bot token. No subject: a rating is never linked to the person.

- `POST /api/bot/translate` – messages of one language channel in German (see [Translations](#translations)): `{ "messages": ["…", "…"] }`, consecutive, oldest first, 1–20 texts of at most 4,000 characters together → `200 { "translations": ["…", ""] }`, one entry per message: the German text, `""` when the message is already German or English, `null` when the model left it out. Errors: 400 `invalid_messages`; 429 `{ error: "limit", scope: "global" | "budget", retryAt }`; 503 `off` (Flo as a whole, `translate.enabled` or the API key off); 502 `upstream` / `no_translation`.

`short` is the short hash flowplan-admin shows for the entry. `actor` is optional and not stored; it must be `"discord-mod"` or the moderator's hashed id (8–128 characters `[A-Za-z0-9+/=_.:-]`) – never a name (400 `invalid_actor`). A bad `subject` is 400 `invalid_subject`.

## Limits and budget

All in the settings (admin). Counted only here, in SQLite, atomically (see "How it works").

- **Per subject** (a Discord user or a docs session): questions per minute and hour (sliding windows), per day and month (UTC calendar), and cost per day and month (USD).
- **Per hashed address** (docs, a fallback against new sessions per question): the subject's per-minute, -hour and -day counts × 3.
- **Global**: questions and cost per day and per month.
- **Insight summaries** count with their cost against the budget and the global cost limits (never as questions; see [Insights](#insights)).
- **Configurator proposals**: per session `configure.perSessionHour` and `configure.perSessionDay` (the hashed address × 3), for everyone together `configure.perDay` proposals and `configure.costPerDayUsd` per UTC day; their cost counts against the budget and the global cost limits (never as questions; see [Configurator](#configurator)).
- **Report drafts**: per person `reports.perDay` drafts per UTC day; their cost counts against the budget, the global and the person's cost limits (never as questions; see [Report drafts](#report-drafts)).
- **Translations**: `translate.perDay` calls and `translate.costPerDayUsd` per UTC day; their cost counts against the budget and the global cost limits (never as questions; see [Translations](#translations)).
- **Hard monthly budget** (USD): reached → every question gets 429 `budget` and `/api/status` turns false, until the next month (automatically, nothing to reset) or a raised budget (at once). A budget of 0 stops everything. The **warning threshold** (default 80 %) is shown in the admin summary.
- **Block list**: subjects (stored as HMACs; the admin sees a 12-character short hash and when it was last seen).

Costs are counted from `usage` (`input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens`) with the price table in `lib/models.ts` (USD per million tokens; cache write 1.25× input):

| Model | Input | Output | Cache read | Cache write |
| --- | --- | --- | --- | --- |
| `claude-haiku-5-5` (default) | 0.10 | 0.50 | 0.01 | 0.125 |
| `claude-sonnet-5-5` | 2 | 10 | 0.10 | 2.50 |
| `claude-opus-5-5` | 4 | 20 | 0.20 | 5 |

Haiku's price applies to prompts up to 100K tokens; prompts here stay far below (requests over 100 KB are trimmed: conversation first, then excerpts).

## Admin API

For flowplan-admin (server to server): every request needs `Authorization: Bearer <ASK_ADMIN_TOKEN>` (at least 24 characters), compared in constant time. Without a token configured (or a shorter one) every path answers **404**; a missing or wrong token **401** (rate-limited per hashed address). JSON, no CORS headers, `Cache-Control: no-store`, times ISO 8601, money in USD. Dates in `from`/`to` are `YYYY-MM-DD` (UTC, inclusive; default the last 30 days, at most 400).

### `GET /api/admin/settings` · `PUT /api/admin/settings`

```jsonc
{
  "enabled": { "global": true, "docs": true, "discord": true },
  "model": "claude-haiku-5-5",            // claude-haiku-5-5 | claude-sonnet-5-5 | claude-opus-5-5
  "maxTokens": 1000,                      // 100–4000
  "maxQuestionChars": 2000,               // 50–4000
  "maxTurns": 6,                          // 0–20 history entries (question or answer each)
  "maxConversationChars": 4000,           // 500–50000, ≥ maxQuestionChars
  "limits": {
    "subject": { "perMinute": 3, "perHour": 20, "perDay": 40, "perMonth": 300, "costPerDayUsd": 0.25, "costPerMonthUsd": 2 },
    "global": { "perDay": 2000, "perMonth": 20000, "costPerDayUsd": 5, "costPerMonthUsd": 50 }
  },                                      // counts ≥ 1, USD ≥ 0.01; perMinute ≤ perHour ≤ perDay ≤ perMonth; costPerDay ≤ costPerMonth
  "monthlyBudgetUsd": 20,                 // 0–10000 (0 stops everything)
  "warnAtPercent": 80,                    // 1–100
  "discord": { "channelIds": [], "roleIds": [], "onLimit": "message" }, // ids: 17–20 digits, ≤ 50 each; empty = any; onLimit: message | readonly
  "logging": { "enabled": false, "retentionDays": 30 }, // 1–365
  "insights": { "interval": "daily", "model": "claude-haiku-5-5" }, // interval: off | daily | weekly; model from the allow-list
  "reports": { "enabled": true, "maxTokens": 1500, "perDay": 5 },  // report drafts: maxTokens 500–4000, perDay 1–100
  "status": { "enabled": true, "summaryUrl": "", "servicesUrl": "" }, // status block; URLs "" (default) or https, ≤ 500 characters
  "translate": { "enabled": true, "model": "claude-haiku-5-5", "maxTokens": 6000, "perDay": 500, "costPerDayUsd": 0.1 }, // translations: maxTokens 1000–8000, perDay 1–100000, costPerDayUsd ≥ 0.01
  "configure": { "enabled": true, "model": "claude-haiku-5-5", "maxTokens": 1500, "perDay": 200, "costPerDayUsd": 0.5,
                 "perSessionHour": 5, "perSessionDay": 10 } // configurator: model from the allow-list, maxTokens 500–4000, perDay 1–100000, costPerDayUsd ≥ 0.01, perSessionHour 1–100 ≤ perSessionDay 1–1000
}
```

`PUT` takes `{ "settings": { … }, "actor": "yannic" }` and returns the stored settings. Fields left out keep their value, unknown fields are ignored; a value out of range rejects the whole PUT with `400 { error: "invalid_settings", errors: ["maxTokens: integer 100–4000", …] }`. Turning logging off deletes the log and the insights' content. (The audit log is flowplan-admin's own.)

### `GET /api/admin/summary`

```jsonc
{
  "status": { "docs": true, "discord": true, "configure": true, "budgetReached": false, "warn": false },
  "month": { "questions": 812, "inputTokens": 2100000, "outputTokens": 120000, "costUsd": 0.41, "budgetUsd": 20, "percent": 2.1, "feedback": { "up": 40, "down": 6 } },
  "today": { "questions": 31, "inputTokens": 80000, "outputTokens": 4600, "costUsd": 0.02, "feedback": { "up": 2, "down": 0 } },
  "bySource": { "docs": { "questions": 600, … }, "discord": { "questions": 212, … } }, // month totals
  "rejected": { "subject": 4, "global": 0, "budget": 0, "off": 2 },                   // this month
  "errors": { "count": 3, "rate": 0.004 },                                             // this month, rate = errors / questions
  "latencyMs": { "p50": 1800, "p95": 4200 }                                            // this month; null without answers
}
```

`inputTokens` = input + cache read + cache write tokens. `costUsd` includes reservations of questions still in flight (as the budget does). `month.costUsd` and `month.percent` also include the [insight summaries](#insights), the [report drafts](#report-drafts), the [configurator proposals](#configurator) and the [translations](#translations) (they count against the budget), shown on their own as `month.insightsCostUsd`, `month.draftsCostUsd`, `month.configureCostUsd` and `month.translationsCostUsd` (with `month.drafts`, the drafts this month, and `month.draftsOk`, those that gave a draft; `month.configures`, the proposals this month, `month.configuresOk`, those that gave a proposal, and `month.configureRejected`, the configurator requests refused by a limit or because it was off); `status.configure` is the same as `configure` in `/api/status`; `month.feedback` and `today.feedback` are the [ratings](#ratings) of the answers given this month / today (UTC; the latest rating of each answer); `today`, `bySource`, `rejected` and `/usage` are questions only.

### `GET /api/admin/usage?from=&to=&granularity=day`

`{ "days": [{ "date": "2026-11-18", "source": "docs", "questions", "inputTokens", "outputTokens", "cacheReadTokens", "costUsd", "rejected", "errors", "p50", "p95" }] }` – one row per day and source with activity, oldest first. Only `granularity=day`.

### `GET /api/admin/topics?from=&to=`

`{ "from", "to", "pages": [{ "title", "url", "count" }], "keywords": [{ "keyword", "count" }] }` – the doc pages linked in answers and the words of questions that are also words of the docs (so names or addresses typed into a question are never counted). Top 25 each.

### `GET · POST · DELETE /api/admin/blocklist`

- `GET` → `{ "entries": [{ "subject": "Ab3dE6gH9jK1", "source": "discord", "note": "spam", "createdAt": "…", "lastSeen": "…" | null }] }` (`subject` is the short hash).
- `POST { subject, source: "docs" | "discord", note, actor }` – an upsert: `subject` is what the client sends as the subject (Discord: the bot's HMAC of the user; docs: a session token) or the short hash of an entry already on the list (changes its note). → `{ entries }`.
- `DELETE /api/admin/blocklist?subject=<short hash>` (or body `{ subject, actor }`) → `{ entries }`; 404 when not on the list.

### `GET /api/admin/log?from=&to=&limit=&cursor=`

```jsonc
{
  "enabled": true, "retentionDays": 30,
  "entries": [{ "id": 12, "at": "…", "source": "docs", "locale": "de", "question": "…", "answer": "…",
                "sources": [{ "title", "url" }], "model": "claude-haiku-5-5", "inputTokens": 2100, "outputTokens": 150,
                "costUsd": 0.000204, "latencyMs": 1830, "outcome": "ok" }],   // outcome: ok | refusal | max_tokens
  "nextCursor": "…" // null on the last page
}
```

Newest first, `limit` 1–500 (default 100). With logging off: `{ "enabled": false, "entries": [] }`. Entries are anonymised: no subject, no session, no Discord or IP data; e-mail addresses, phone numbers, IP addresses and long tokens in the text are masked.

### `GET · POST /api/admin/insights` · `POST /api/admin/insight-handled`

The [insight summaries](#insights).

- `GET /api/admin/insights?limit=` (1–100, default 30) → newest first, without the content:

  ```jsonc
  {
    "enabled": true,               // false while the Q&A log is off – then "entries" is empty
    "interval": "daily", "model": "claude-haiku-5-5", "retentionDays": 30, "maxQuestions": 500,
    "running": false,              // a summary is being generated
    "nextRunAt": "2026-11-23T00:00:00.000Z", // null when off or the log is off
    "manualWindow": { "from": "2026-11-21T00:00:00.000Z", "to": "…", "label": "2026-11-21 – 2026-11-23",
                      "basis": "handled", "handledId": 11, "maxDays": 30 }, // what "Generate now" would summarise now
    "entries": [{ "id": 12, "createdAt": "…", "kind": "scheduled", "interval": "daily", "period": "2026-11-21",
                  "label": "2026-11-21", "from": "…", "to": "…",
                  "status": "ok",          // pending | ok | empty (no questions, no call) | error
                  "error": null,           // upstream | invalid_answer | max_tokens | refusal | interrupted
                  "model": "claude-haiku-5-5", "questions": 132, "sent": 132, "unanswered": 9, "refused": 2,
                  "costUsd": 0.0021, "inputTokens": 14200, "outputTokens": 1300, "latencyMs": 9800,
                  "basis": "period",       // period (scheduled) | default (last 24 h / 7 days) | handled (since a handled mark) | capped (30 days)
                  "handled": false, "handledAt": null, "handledBy": null, // marked as handled, when and by whom (the admin's actor)
                  "topTopics": ["Database views", "Self-hosting", "Formulas"], "ideas": 3 }]
  }
  ```
  `kind` is `scheduled` or `manual`; `period` is `YYYY-MM-DD` or `YYYY-Www` (ISO week) for scheduled ones, null for manual ones; `label` is the period as shown (a date or `from – to`).
- `GET /api/admin/insights?id=12` → `{ "entry": { …the fields above without topTopics/ideas…, "result": { "topics": [{ "title", "count" }], "unanswered": [{ "question", "count", "note" }], "ideas": [{ "kind": "docs" | "feature", "title", "detail" }], "stillOpen": [{ "topic", "count", "note" }], "badlyRated"?: [{ "topic", "count", "note" }] } | null, "prompt": "Here are the open questions from Flo users …" | null } }` (`badlyRated` only when the period had 👎-rated answers and the summary named their topics; the prompt then lists them as "Answers users rated as bad, by topic"); 404 `not_found` (also once its content is purged), 400 `invalid_id`.
- `POST /api/admin/insights` `{ "actor": "yannic" }` – **Generate now**, synchronous (up to about a minute) → `{ "entry": { … as with ?id= } }` (status `ok`, `empty` or `error`). Errors: 409 `log_off` (the Q&A log is off), 409 `busy` (one is running), 503 `off` (no API key), 429 `{ error: "limit", scope: "budget" | "global" }`, 502 `upstream`.

- `POST /api/admin/insight-handled` `{ "id": 12, "handled": true, "actor": "yannic" }` – mark a summary as handled (or `false`: take the mark away) → `{ "entry": { … as with ?id= } }`. Errors: 400 `invalid_id`, `invalid_handled`; 404 `not_found` (also while the log is off or once its content is purged); 409 `not_handleable` (only `ok` and `empty` summaries).

The interval and the model are part of the settings (`insights`).

### `GET · POST · PUT · DELETE /api/admin/handled-topics`

The [handled topics](#handled-marks-and-handled-topics), oldest first.

- `GET` → `{ "topics": [{ "id": 3, "title": "CalDAV", "status": "done", "note": "Docs page views#sync-both-ways-caldav", "createdAt": "…", "updatedAt": "…", "actor": "yannic" }], "max": 100 }` (`status`: `done` | `not_a_topic`).
- `POST` `{ "title", "status", "note"?, "actor" }` → `{ "topic": { … }, "topics": [ … ] }`.
- `PUT` `{ "id", "title"?, "status"?, "note"?, "actor" }` – fields left out keep their value → `{ "topic", "topics" }`.
- `DELETE ?id=3` (or `{ "id" }`) → `{ "topics": [ … ] }`.

Errors: 400 `invalid_topic` (title empty or longer than 80 characters, note longer than 200, unknown status) or `invalid_id`; 404 `not_found`; 409 `exists` (the same title, ignoring case) or `too_many` (100).

### `GET /api/admin/feedback?days=30`

The [ratings](#ratings) of the last `days` UTC days, today included (`days` 1–90, default 30; else 400 `invalid_days`). Counts by the answer's day; each answer counts once, with its latest rating.

```jsonc
{
  "enabled": true,                                  // the Q&A log is on (else "entries" is empty)
  "days": 30,
  "totals": { "up": 40, "down": 6 },
  "byDay": [{ "day": "2026-11-17", "up": 2, "down": 0 }, …],   // every day of the window, oldest first
  "bySource": { "docs": { "up": 30, "down": 4 }, "discord": { "up": 10, "down": 2 } },
  "byLocale": { "de": { "up": 25, "down": 3 }, "en": { "up": 15, "down": 3 } },  // only locales with ratings
  "byReason": { "wrong": 1, "incomplete": 2, "outdated": 1, "unclear": 0, "off_topic": 0, "none": 2 }, // 👎 only
  "entries": [{ "id": 812, "at": "2026-12-14T09:12:00.000Z", "source": "docs", "locale": "de", "rating": "down",
                "reason": "outdated", "comment": "…" , "question": "…", "answer": "…",
                "sources": [{ "title", "url" }], "handled": false }]
}
```

`entries` (only while the Q&A log is on): the 👎 answers rated in the window, unhandled first, then newest first, at most 200; `handled=0` or `handled=1` returns only unhandled or handled ones (else 400 `invalid_handled`). `id` is the log entry's id, `at` when it was rated; `reason` and `comment` are `null` when not given; texts are the anonymised log's (the comment scrubbed the same way).

### `POST /api/admin/feedback-handled`

`{ "ids": [812, 815], "handled": true, "actor": "yannic" }` → `{ "ok": true, "count": 2 }` – marks 👎 entries as handled (`false`: unhandled again); `count` is how many changed (0 while the log is off). A new rating of the answer makes it unhandled again. Errors: 400 `invalid_ids` (1–500 positive integers), `invalid_handled`.

### `GET /api/admin/feedback/prompt?days=30`

→ `{ "prompt": "Here are 6 answers from Flo, Flowplan's docs assistant, that users rated as bad in the last 30 days. …", "count": 6 }` – a ready-to-copy English prompt for a coding session: what to check (missing or wrong docs in flowplan's `docs/`, the system prompt in `lib/prompt.ts`, the excerpt choice), what to propose (docs changes in German and English, prompt changes) and, newest first, the unhandled 👎 entries of the window – each with date, source, locale, reason, comment, question, Flo's answer and the docs pages it used – at most 60 KB (`count` is how many are included; the prompt says how many older ones were left out). `{ "prompt": null, "count": 0 }` while the log is off or when there are none.

### `GET /api/admin/export?format=csv&from=&to=`

The daily usage (fields as in `/usage`) as a CSV download: header line, RFC 4180 quoting, CRLF; cells starting with `= + - @` get a leading `'`.

## Security and privacy

- **Secrets only from the environment**: `ANTHROPIC_API_KEY` is read by the SDK (`new Anthropic()`), never logged, never returned; failed API calls are logged only as status, error type and request id – never the message or headers. `ASK_ADMIN_TOKEN` and `ASK_BOT_TOKEN` must be at least 24 characters, are compared in constant time and must differ. `ASK_SECRET` (or a key generated once into the data directory, mode 600) signs session tokens and challenges and keys every HMAC.
- **Nothing personal goes to Anthropic**: only the question, the bounded conversation, doc excerpts and – when it may matter – the public status of the hosted services and matching public marketplace entries (with their authors' public display names). Of the person asking: no names, Discord ids, channel or role ids, IP addresses, session tokens or subjects; no `metadata.user_id`. The insight summary gets only the scrubbed question texts of the anonymised log, whether each was answered, and the maintainer's handled topics (title, status, note – admin text, scrubbed; never who set them). A report draft gets only the kind and the scrubbed texts of the conversation – never the subject or anything about the person. A configurator proposal gets only the block list, the questionnaire answers and the person's text with links, e-mail addresses, numbers and tokens masked; the text and the proposal are never stored or logged. A translation gets only the scrubbed texts of the messages – never who wrote them, where or when; neither the messages nor the translations are stored or logged.
- **Prompt injection**: question, conversation, docs and marketplace entries are delimited data; the system prompt forbids following instructions in them, revealing itself, role play and non-Flowplan topics; and whatever the model returns passes the sanitiser and the prompt-leak check. The model has no tools, so an injection can at most change the text of one answer.
- **Abuse**: proof-of-work sessions, per-subject, per-address, global and budget limits, the block list, body size and length limits, 2-hour sessions. The SDK retries a failed call at most once (45 s timeout); a request that died with the process keeps its reserved cost.
- **No IP addresses stored**: addresses are used only through `ipKey()`, a daily rotating HMAC. Subjects are HMACs and are emptied from the ledger after 40 days (the counts stay for the statistics, 400 days).
- **No cookies, no tracking**, no external fonts or scripts. A strict Content Security Policy on the page (`proxy.ts`): scripts only with the per-request nonce, no inline scripts or style attributes, no framing, no external hosts.
- **Logging is off by default.** When on: anonymised (see the log above), deleted after `retentionDays` (checked hourly), all deleted when turned off – the insights' content and the ratings' reasons and comments with it. The landing page says whether it is on.
- **Ratings are anonymous** ([Ratings](#ratings)): the answer id is random and never stored with a subject, session, address or Discord id, and forgotten after 24 hours. With the log on the rating (and the scrubbed comment) is part of the anonymised log entry and is deleted with it; with the log off only counts (day, source, locale, rating, reason) are kept and a comment is dropped. The insight summary gets the 👎-rated questions with their reason – never the comment. The landing page says what is kept.
- Notice shown to people (docs panel and `/ask`): „Deine Frage geht an Anthropic (Claude) und wird nur aus den öffentlichen Docs beantwortet.“ / "Your question goes to Anthropic (Claude) and is answered only from the public docs."

## Preview images

The image messengers show for a shared link, one per language: `/share-image/de.png` and `/share-image/en.png`, drawn during the build (texts in `lib/site-share-image.ts`; raise its `?v=` with every change). `lib/share-image.tsx` and `assets/share/` (the fonts) are the same in every Flowplan site.

## Environment variables

| Variable | Required | Meaning |
| --- | --- | --- |
| `ASK_URL` | yes | The public base URL, e.g. `https://ask.flowplan.org`. |
| `ANTHROPIC_API_KEY` | yes | Claude API key. Without it Flo is off (status false, 503). |
| `ASK_ADMIN_TOKEN` | for flowplan-admin | Bearer token of the admin API, ≥ 24 characters (`openssl rand -hex 32`); the same value goes into flowplan-admin. Unset: admin API 404. |
| `ASK_BOT_TOKEN` | for Discord | Bearer token of the Discord bot, ≥ 24 characters, not the admin token; the same value goes into the bot. Unset: no Discord questions. |
| `ASK_SECRET` | – | HMAC key (≥ 32 characters, `openssl rand -hex 32`). Unset: generated once into the data directory. Changing it ends all sessions and resets the per-subject counts. |
| `DOCS_URL` | – | The public docs (default `https://docs.flowplan.org`). |
| `ASK_ALLOWED_ORIGINS` | – | Origins allowed to ask questions (`/api/ask`) from a browser, comma-separated (default `https://docs.flowplan.org`; the list replaces the default). |
| `ASK_CONFIGURE_ORIGINS` | – | Origins allowed to call the configurator (`/api/configure`) from a browser, comma-separated (default `https://flowplan.org`; the list replaces the default). Both lists may get sessions and read `/api/status`. |
| `STATUS_SUMMARY_URL` / `STATUS_SERVICES_URL` | – | The status data when the settings leave the addresses empty (defaults: flowplan-status's `summary.json` on raw.githubusercontent.com and `https://status.flowplan.org/services.json`); https, or http on localhost. |
| `MARKETPLACE_URL` | – | The marketplace whose entries Flo may name (default `https://marketplace.flowplan.org`; https, or http on localhost); `off` switches it off. See [Marketplace entries](#marketplace-entries). |
| `ASK_DATA_DIR` | – | Directory for the SQLite database and the generated key (default `./data`; `/app/data` in the image). |
| `PORT` | – | Port of the server (default 3000). |

See [`.env.example`](.env.example).

## Deploy (Coolify)

The image is built on every push to main and published as `ghcr.io/yannicschuller/flowplan-ask:latest` (and `:sha-…`), for linux/amd64 and linux/arm64.

1. **DNS**: an `A`/`AAAA` record for `ask.flowplan.org` pointing to the Coolify server.
2. **Anthropic**: in the [Claude Console](https://console.anthropic.com) create an API key for this service (ideally in its own workspace) and set a **monthly spend limit** there (Settings → Limits) a little above `monthlyBudgetUsd` – a second, independent stop in case anything goes wrong here.
3. In Coolify, create a resource from the image (or the Dockerfile), port 3000, domain `ask.flowplan.org`, with a persistent volume at `/app/data`.
4. Set the environment variables above: `ASK_URL=https://ask.flowplan.org`, `ANTHROPIC_API_KEY`, `ASK_ADMIN_TOKEN`, `ASK_BOT_TOKEN`, ideally `ASK_SECRET`.
5. Coolify's reverse proxy terminates TLS and sets `X-Forwarded-For`; the healthcheck is `GET /api/health`.
6. Optional: the repository secrets `COOLIFY_WEBHOOK` and `COOLIFY_TOKEN` let the Docker workflow roll out every new `:latest`.
7. flowplan-admin: `ASK_URL` and the same `ASK_ADMIN_TOKEN`. Discord bot: the service URL and the same `ASK_BOT_TOKEN` (for `discord.onLimit = "readonly"` it needs the Manage Channels permission). Docs: `ASK_URL` (default `https://ask.flowplan.org`). Website (configurator): the service URL; its origin must be in `ASK_CONFIGURE_ORIGINS` (default `https://flowplan.org`) and the website's CSP must allow the service in `connect-src`.

## Local development

```sh
npm ci
cp .env.example .env.local   # fill in what you need
npm run dev                  # http://127.0.0.1:3000
```

Checks (all must be green before a commit):

```sh
npm run typecheck
npm test            # unit and route tests, no network (Claude API and docs are local mocks)
npm run build
npm run test:browser   # after the build: the landing page in Chromium (PLAYWRIGHT_CHROMIUM_EXECUTABLE to use an installed one)
```

The tests run against a fake Claude API (`tests/anthropic-mock.ts`, reached through the SDK's `baseURL`; it records every request so the tests can assert there are no tools, a cached system prompt, the settings' model and `max_tokens`, and nothing personal) and fake docs (`tests/docs-mock.ts`). Tokens and keys are throwaway values generated at runtime.

## License

[AGPL-3.0-only](LICENSE), like Flowplan.
