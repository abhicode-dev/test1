
import 'dotenv/config';
import express from 'express';
import cors from 'cors';

import { answerInterestFeesQuestion } from './interestFeesAgent.js';

import { pool, query } from './db.js';
import { answerBankingQuestion } from './ai.js';

import {
  modules,
  runModule,
  getReports
} from './aiLab.js';

import { createTreatmentService } from './treatment.js';
import { mysqlTreatmentRepo } from './treatmentRepo.js';
import { createTreatmentRouter } from './treatmentRoutes.js';

import {
  getAgentRun,
  getAllAgentRuns
} from './agentTesting.js';

// MCP Testing Lab (Streamable HTTP MCP endpoint + /api/mcp lab API)
import { mountMcp, shutdownMcp } from './mcp/routes.js';
import { runMcpAgent, llmAvailable as mcpLlmAvailable } from './mcp/agent/mcpAgent.js';

// Vector RAG (Qdrant + embeddings) - /api/rag/* and policy retrieval for the assistants
import { mountRag } from './rag/routes.js';

// Optional MCP path for the existing chat endpoints (body: use_mcp: true, mcp_mode: 'llm'|'planner').
// Without use_mcp the original agents run exactly as before.
const mcpModeFor = requested =>
  requested === 'planner' || !mcpLlmAvailable() ? 'planner' : 'llm';

// ==========================================
// EXPRESS APPLICATION
// ==========================================

const app = express();

app.use(cors({
  origin: process.env.FRONTEND_ORIGIN || 'http://localhost:5173'
}));

app.use(express.json({ limit: '2mb' }));

const asyncRoute = fn =>
  (req, res, next) =>
    Promise.resolve(fn(req, res, next)).catch(next);

// ==========================================
// HEALTH CHECK
// ==========================================

app.get('/api/health', asyncRoute(async (req, res) => {
  await query('SELECT 1');

  res.json({
    status: 'ok',
    database: 'mysql',
    message: 'Express API and MySQL are connected.'
  });
}));

// ==========================================
// DASHBOARD
// ==========================================

app.get('/api/dashboard', asyncRoute(async (req, res) => {
  const [c] = await query(
    'SELECT COUNT(*) count FROM customers'
  );

  const [l] = await query(
    'SELECT COUNT(*) count FROM loans'
  );

  const [cr] = await query(
    'SELECT COUNT(*) count FROM credit_accounts'
  );

  res.json({
    customers: c.count,
    loans: l.count,
    credits: cr.count
  });
}));

// ==========================================
// CUSTOMER APIs
// ==========================================

app.get('/api/customers', asyncRoute(async (req, res) => {
  res.json(
    await query('SELECT * FROM customers ORDER BY id DESC')
  );
}));

app.post('/api/customers', asyncRoute(async (req, res) => {
  const {
    full_name,
    email,
    phone,
    created_by = 'Demo Employee'
  } = req.body;

  if (!full_name || !email || !phone) {
    return res.status(400).json({
      detail: 'full_name, email and phone are required.'
    });
  }

  const result = await query(
    `INSERT INTO customers
     (full_name, email, phone, created_by)
     VALUES (?, ?, ?, ?)`,
    [full_name, email, phone, created_by]
  );

  res.status(201).json({
    id: result.insertId,
    full_name,
    email,
    phone,
    created_by
  });
}));

// ==========================================
// LOAN APIs
// ==========================================

app.get('/api/loans', asyncRoute(async (req, res) => {
  res.json(
    await query('SELECT * FROM loans ORDER BY id DESC')
  );
}));

app.post('/api/loans', asyncRoute(async (req, res) => {
  const {
    customer_id,
    loan_type,
    amount,
    term_months,
    purpose = ''
  } = req.body;

  if (
    !customer_id ||
    !loan_type ||
    !(Number(amount) > 0) ||
    !(Number(term_months) > 0)
  ) {
    return res.status(400).json({
      detail: 'Valid customer_id, loan_type, amount and term_months are required.'
    });
  }

  const result = await query(
    `INSERT INTO loans
     (customer_id, loan_type, amount, term_months, purpose)
     VALUES (?, ?, ?, ?, ?)`,
    [customer_id, loan_type, amount, term_months, purpose]
  );

  res.status(201).json({
    id: result.insertId,
    customer_id,
    loan_type,
    amount: Number(amount),
    term_months: Number(term_months),
    purpose,
    status: 'SUBMITTED'
  });
}));

// ==========================================
// CREDIT APIs
// ==========================================

app.get('/api/credits', asyncRoute(async (req, res) => {
  res.json(
    await query('SELECT * FROM credit_accounts ORDER BY id DESC')
  );
}));

app.post('/api/credits', asyncRoute(async (req, res) => {
  const {
    customer_id,
    credit_limit
  } = req.body;

  if (
    !customer_id ||
    !(Number(credit_limit) > 0)
  ) {
    return res.status(400).json({
      detail: 'Valid customer_id and credit_limit are required.'
    });
  }

  const result = await query(
    `INSERT INTO credit_accounts
     (customer_id, credit_limit, available_credit)
     VALUES (?, ?, ?)`,
    [customer_id, credit_limit, credit_limit]
  );

  res.status(201).json({
    id: result.insertId,
    customer_id,
    credit_limit: Number(credit_limit),
    available_credit: Number(credit_limit),
    status: 'ACTIVE'
  });
}));

// ==========================================
// AI CHAT API
// ==========================================

app.post('/api/ai/chat', asyncRoute(async (req, res) => {
  const {
    message,
    history = [],
    session_id = 'demo-session'
  } = req.body;

  if (!message?.trim()) {
    return res.status(400).json({
      detail: 'message is required.'
    });
  }

  if (req.body.rag_strategy !== undefined && !['keyword', 'semantic', 'hybrid'].includes(req.body.rag_strategy)) {
    return res.status(400).json({
      detail: 'rag_strategy must be keyword, semantic or hybrid.'
    });
  }

  await query(
    `INSERT INTO chat_history
     (session_id, role, message)
     VALUES (?, ?, ?)`,
    [session_id, 'user', message]
  );

  const result = req.body.use_mcp
    ? await runMcpAgent(message, { agent: 'banking_assistant', mode: mcpModeFor(req.body.mcp_mode), history })
    : await answerBankingQuestion(
      message,
      history,
      // optional: rag_strategy 'keyword' | 'semantic' | 'hybrid', top_k (defaults from .env)
      { rag_strategy: req.body.rag_strategy, top_k: req.body.top_k }
    );

  await query(
    `INSERT INTO chat_history
     (session_id, role, message)
     VALUES (?, ?, ?)`,
    [session_id, 'assistant', result.answer]
  );

  res.json(result);
}));

// ==========================================
// AGENT TESTING APIs
// ==========================================
app.post('/api/interest-fees-agent/chat', async (req, res, next) => {
  try {
    const { message, history = [] } = req.body;

    if (!message || !message.trim()) {
      return res.status(400).json({
        error: 'Message is required'
      });
    }

    const result = req.body.use_mcp
      ? await runMcpAgent(message, { agent: 'interest_fees_agent', mode: mcpModeFor(req.body.mcp_mode), history })
      : await answerInterestFeesQuestion(message, history);

    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Retrieve all agent execution records
app.get(
  '/api/agent-testing/runs',
  (req, res) => {
    try {
      res.json({
        success: true,
        runs: getAllAgentRuns()
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }
);

// Retrieve one agent execution with all steps
app.get(
  '/api/agent-testing/runs/:runId',
  (req, res) => {
    try {
      const run = getAgentRun(req.params.runId);

      if (!run) {
        return res.status(404).json({
          success: false,
          error: 'Agent run not found'
        });
      }

      res.json({
        success: true,
        run
      });
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error.message
      });
    }
  }
);

// ==========================================
// AI TEST LAB APIs
// ==========================================

app.get('/api/ai-lab/modules', (req, res) => {
  res.json({ modules });
});

app.post(
  '/api/ai-lab/run/:module_id',
  asyncRoute(async (req, res) => {
    res.json(
      await runModule(
        req.params.module_id,
        req.body.payload || {}
      )
    );
  })
);

app.get(
  '/api/ai-lab/reports',
  asyncRoute(async (req, res) => {
    res.json(await getReports());
  })
);

// ==========================================
// TREATMENT APIs
// ==========================================

app.use(
  '/api/treatment',
  createTreatmentRouter(
    createTreatmentService(mysqlTreatmentRepo)
  )
);

// ==========================================
// MCP TESTING LAB  (/mcp/:serverId and /api/mcp/*)
// ==========================================

mountMcp(app);
mountRag(app);

// ==========================================
// GLOBAL ERROR HANDLER
// ==========================================

app.use((err, req, res, next) => {
  if (!err.status) {
    console.error(err);
  }

  const duplicate = err.code === 'ER_DUP_ENTRY';
  const fk = err.code === 'ER_NO_REFERENCED_ROW_2';

  res.status(
    err.status ||
    (duplicate ? 409 : fk ? 400 : 500)
  ).json({
    detail: err.status
      ? err.message
      : duplicate
        ? 'A customer with this email already exists.'
        : fk
          ? 'The selected customer does not exist.'
          : (
              process.env.NODE_ENV === 'production'
                ? 'Server error.'
                : err.message
            )
  });
});

// ==========================================
// START SERVER
// ==========================================

const port = Number(process.env.PORT || 3001);

const server = app.listen(port, () => {
  console.log(
    `Banking AI API listening on http://localhost:${port}`
  );
});

// ==========================================
// GRACEFUL SHUTDOWN
// ==========================================

async function shutdown() {
  server.close();
  try { await shutdownMcp(); } catch (error) { console.error('MCP shutdown error:', error.message); }
  await pool.end();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
