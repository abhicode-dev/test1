# Banking AI Test Lab — MySQL2 Edition

A learning application combining employee-assisted banking workflows, an AI assistant that can retrieve synthetic banking records, and an interactive GenAI Testing Lab.

> Training project only. Use synthetic data. It does not make lending decisions, access credit bureaus, move money, or provide production banking controls.

## Technology stack

- Frontend: React + Vite
- Banking application API: Node.js + Express
- Database: MySQL
- MySQL connection library: `mysql2` (promise API and parameterized queries)
- Optional live model: Anthropic Claude through the Anthropic SDK
- Automated API checks: Python + pytest + requests

**No SQLite and no SQLAlchemy are used.** The banking application backend is Express + MySQL2. Python is retained only as an optional API-testing environment.

## Features

### Banking Operations
- Customer registration and directory
- Loan application creation and listing
- Credit account creation and listing
- Dashboard counts

### Interest and Fees (treatment)
- **Interest & Fees** screen: pick a customer and a treatment account, then answer the questions on the customer's behalf
  - Credit Card Pre Arrears / Linked Credit Card Pre Arrears: interest suppression question; when **Yes**, an "is this card in order?" Yes/No appears per card (card1/card2 for linked cards); **No** hides it and clears earlier answers
  - PCA with monthly fee: change-account question; **Yes** opens the *Add action or account* page; **Save** leaves Yes selected, **Cancel** returns with No selected
  - Banner text per account type (`key-notes` for PCA and credit cards, `banners` for loans)
- **Budget** screen: monthly payments counted for the customer, plus the credit cards that are *available for treatment*
  - In order = **Yes**: payment is left off the budget and the card is available for treatment
  - In order = **No**: payment stays on the budget and the card is not available for treatment
- Add synthetic treatment accounts from the screen, or use the seeded demo accounts

### AI Assistant
- Banking policy lookup (small local policy knowledge base)
- MySQL customer lookup
- MySQL loan lookup
- MySQL credit-account lookup
- Safety response for selected prompt-injection attempts
- Optional Claude-generated answer when `ANTHROPIC_API_KEY` is configured; local deterministic response otherwise

### AI Testing Lab
- Golden Dataset checks
- GEval-style rubric evaluation (Claude-backed when configured, local fallback otherwise)
- RAG context overlap baseline
- Heuristic hallucination screening
- LLM Judge (Claude-backed when configured, local fallback otherwise)
- Prompt comparison
- AI agent/tool-routing checks
- Multi-turn fact-retention check
- Document field extraction from pasted text
- Extractive summarization
- Evaluator latency
- Instruction-following format check
- Safety guardrail keyword check
- MySQL-backed execution history and reports

The UI reports evaluator notes so a deterministic teaching baseline is not mistaken for a production semantic metric. The RAG baseline is lexical overlap, not embedding-based Contextual Precision/Recall. Document extraction is pasted-text pattern matching, not OCR. Summarization is extractive. The tool-routing evaluator checks routing classification; it does not execute financial actions.

## Setup on Windows PowerShell

### 1. Create the MySQL database and tables

Make sure MySQL Server is running. From the project root, run:

```powershell
cmd /c "mysql -u root -p < server\sql\schema.sql"
```

Enter your MySQL password when prompted. This creates the `banking_ai_test_lab` database and its tables.

### 2. Configure the Express backend

```powershell
cd server
Copy-Item .env.example .env
```

Open `server/.env` and set your MySQL password. Add your Anthropic API key only if you want Claude-powered chat and judge evaluations. Never commit `.env` or share your API key.

Then run:

```powershell
npm install
npm run seed
npm run dev
```

**Already have the database from an earlier version?** Re-run `schema.sql` (step 1; it only creates missing tables) and then `npm run seed`. The seed adds the Interest and Fees demo accounts without touching existing data.

The API runs at `http://localhost:3001`. Check `http://localhost:3001/api/health` to confirm MySQL connectivity.

If PowerShell cannot find `mysql`, use MySQL Workbench to open and execute `server/sql/schema.sql` instead.

### 3. Start the React frontend

Open a second terminal:

```powershell
cd frontend
npm install
npm run dev
```

Open the Vite URL shown in the terminal, usually `http://localhost:5173`.

### 4. Run tests (optional)

Backend rule tests (no database needed):

```powershell
cd server
npm test
```

Python API tests (below) cover the Interest and Fees endpoints too.

#### Python API tests

Open a third terminal:

```powershell
cd qa-tests
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python -m pytest -v
```

The Express API and MySQL must be running before these API tests are executed.

## Example AI Assistant questions

- `What documents are needed for a personal loan?`
- `Show loans for customer 1`
- `What is the credit limit for customer 1?`
- `Show customer 2 details`
- `Who approves a loan?`

The assistant only retrieves the synthetic customer and account records in this local database. Do not enter real customer information.

## API endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/api/health` | API and MySQL health |
| GET | `/api/dashboard` | Dashboard counts |
| GET/POST | `/api/customers` | List/create customers |
| GET/POST | `/api/loans` | List/create loans |
| GET/POST | `/api/credits` | List/create credit accounts |
| GET | `/api/treatment/account-types` | Supported treatment account types |
| GET/POST | `/api/treatment/accounts` | List (`?customer_id=`) / create treatment accounts |
| GET | `/api/treatment/accounts/:id` | One account with its questions, cards, banner and actions |
| PUT | `/api/treatment/accounts/:id/interest-pause` | Answer the interest suppression question (`{"answer":"YES"|"NO"}`) |
| PUT | `/api/treatment/cards/:id/in-order` | Answer the in-order credit card question |
| PUT | `/api/treatment/accounts/:id/change-account` | Record change-account **No** (Yes is recorded by saving the action) |
| POST | `/api/treatment/accounts/:id/add-action` | Add action or account page (`{"outcome":"SAVE"|"CANCEL","note":""}`) |
| GET | `/api/treatment/budget?customer_id=` | Budget items and cards available for treatment |
| POST | `/api/ai/chat` | Banking AI assistant |
| GET | `/api/ai-lab/modules` | List testing modules |
| POST | `/api/ai-lab/run/:module_id` | Execute one evaluator and save report |
| GET | `/api/ai-lab/reports` | Read recent test reports |

## Project structure

```text
Banking_AI_Test_Lab/
  frontend/                 React + Vite UI
  server/
    src/server.js           Express routes
    src/db.js               mysql2 connection pool
    src/ai.js               Banking assistant + optional Claude integration
    src/aiLab.js            AI testing evaluators + MySQL reports
    src/policies.js         Demo banking policy knowledge base
    src/treatment.js        Interest and Fees rules + service (no DB imports)
    src/treatmentRepo.js    MySQL access for treatment tables
    src/treatmentRoutes.js  Express routes under /api/treatment
    test/                   node:test unit tests + in-memory repository
    sql/schema.sql          MySQL database and table definitions
    .env.example            Backend configuration template
  qa-tests/
    tests/                  Python pytest API checks
    e2e/                    Cucumber feature, expected test data and UI test-id guide
    requirements.txt
```

## Jenkins pipeline

The root `Jenkinsfile` is a declarative pipeline for a Windows agent (label `windows`) with Node.js 20+, Python 3.11+ and `mysql.exe` on PATH. It does not need Docker.

Stages: install (server, frontend and Python, in parallel) → server unit tests + frontend build → reset the test database (`schema.sql`, `npm run seed`, `npm run migrate:mcp`) → optional Qdrant → Node MCP/RAG suites → start the API, wait for `/api/health` → pytest. JUnit results from node:test and pytest are published. Server and Qdrant logs and `frontend/dist` are archived.

Credentials live only in Jenkins Credentials. `server/.env` is not used in CI:

| ID | Type | Used for |
|----|------|----------|
| `banking-mysql` | Username with password | Test MySQL user |
| `banking-mcp-token` | Secret text | `MCP_HTTP_AUTH_TOKEN` |
| `banking-anthropic-key` | Secret text | `ANTHROPIC_API_KEY` (only exercised when `RUN_LIVE_LLM` is ticked; any placeholder works otherwise) |

Build parameters: `MYSQL_HOST`/`MYSQL_PORT`/`MYSQL_DATABASE`, `RESET_SCHEMA`, `START_QDRANT` (needs `vector-db/qdrant/qdrant.exe` on the agent; RAG tests skip without it), `RUN_LIVE_LLM`, `RUN_SLOW`.

---

## MCP Testing Lab

The **MCP Testing Lab** tab adds nine read-only banking MCP servers (Customer, Loans, Credit,
Interest & Fees, Budget, Banking Policy, Payments, Fraud, Compliance) built with
`@modelcontextprotocol/sdk` 1.32.2. They run inside the existing Express app (no second server)
and use the existing MySQL pool and treatment repository.

### Architecture

```
React (MCP Testing Lab tab) ──REST──▶ /api/mcp/*  (server/src/mcp/routes.js)
                                         │
                       McpClientManager (client/clientManager.js)
           breaker · retries (read-only only) · tracing · frame capture · safety scan
                 │ Streamable HTTP                          │ STDIO
                 ▼                                          ▼
   /mcp/:serverId (host/sessionHost.js)          child: host/stdioServer.js
   bearer auth → principal → session                (stdout guard)
                 └────────── servers/*.js (kit.js: scope + customer checks, spans, audit) ──▶ MySQL
```

* Agents (`agent/mcpAgent.js`, `agent/orchestrator.js`) reach data **only** through MCP tools.
* State-changing tools (`request_*`) create PENDING approvals. Approved requests execute into
  `mcp_sandbox_operations` only. Real loans, accounts and payments are never modified.
* Trace context propagates in MCP `_meta`; spans are stored in `mcp_trace_spans` (redacted).
* New tables are listed in `server/sql/mcp_migration.sql`. They are created automatically on start or with `npm run migrate:mcp`.
  Existing tables and rows are not modified. Synthetic `payment_transactions` rows are seeded once.

### Configuration (`server/.env`, see `.env.example`)

`MCP_HTTP_AUTH_TOKEN` / `MCP_HTTP_AUTH_PRINCIPAL` let external clients (pytest, MCP Inspector)
call `http://localhost:3001/mcp/<server>` with `Authorization: Bearer <token>`. Internal lab
tokens are random per process and never returned by the API.

### Commands

```powershell
# backend + frontend (as before)
cd server;   npm install; npm run dev
cd frontend; npm install; npm run dev

npm run migrate:mcp                # (server) create MCP tables explicitly
npm run mcp:stdio -- customer      # (server) run one MCP server over STDIO (for MCP Inspector)

# JavaScript tests (server): unit + every MCP suite end-to-end against MySQL
npm test                           # all, incl. existing treatment tests
npm run test:unit                  # fast, no DB
npm run test:mcp                   # MCP suites only

# Python tests (qa-tests) – API must be running
cd qa-tests
python -m venv --system-site-packages .venv
.venv\Scripts\python -m pip install -r requirements.txt
.venv\Scripts\python -m pytest tests                       # everything
.venv\Scripts\python -m pytest tests\mcp -m "not slow"     # fast MCP tests
.venv\Scripts\python -m pytest tests\mcp\test_mcp_security.py   # one suite
$env:RUN_LIVE_LLM="1"; .venv\Scripts\python -m pytest tests\mcp\test_genai_deepeval.py  # DeepEval + Claude judge
```

pytest results are posted to `/api/mcp/test-runs` and appear under **Execution History** and
**Test Reports**. Set `MCP_PYTEST_NO_REPORT=1` to disable this.

### Using the existing chat endpoints through MCP

`POST /api/ai/chat` and `POST /api/interest-fees-agent/chat` accept `"use_mcp": true`
(optionally `"mcp_mode": "planner" | "llm"`). Without it they behave exactly as before.
The AI Assistant screen has an **Answer via MCP servers** checkbox.

## Vector RAG (Qdrant + embeddings)

Policy questions are answered with retrieval-augmented generation: policy documents are chunked,
embedded with a dedicated embedding model (local `all-MiniLM-L6-v2`, or Voyage AI when
`VOYAGE_API_KEY` is set), stored in a standalone **Qdrant** vector database, and retrieved by
`keyword`, `semantic` or `hybrid` (RRF) search before Claude answers with `[chunk_id]` citations.
MySQL remains the primary banking database; Qdrant holds only policy-document vectors.

```powershell
powershell -ExecutionPolicy Bypass -File vector-db\start-qdrant.ps1   # 1. vector DB (no Docker), keep open
cd server; npm install; npm run rag:index; npm run dev                 # 2. index + API
# UI: AI Test Lab -> Vector RAG Evaluation;  AI Assistant shows retrieved chunks per answer
npm run test:rag                                                       # Node RAG tests
cd ..\qa-tests; .venv\Scripts\python -m pytest tests\rag               # retrieval + MCP tests
$env:RUN_LIVE_LLM="1"; .venv\Scripts\python -m pytest tests\rag\test_rag_generation_deepeval.py -s  # DeepEval
```

Full guide (architecture, concepts, Windows setup, API, tests, known limitations): [docs/RAG.md](docs/RAG.md).
