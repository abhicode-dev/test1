-- MCP Testing Lab migration. Additive only: creates new tables, never alters or deletes
-- existing banking tables or rows. Safe to re-run (CREATE TABLE IF NOT EXISTS).
-- Run with:  cd server && npm run migrate:mcp
-- (or execute this file in MySQL Workbench after `USE banking_ai_test_lab;`)

-- Synthetic payment / card transactions used by the Payments and Fraud Investigation
-- MCP servers. No real money movement exists anywhere in this application.
CREATE TABLE IF NOT EXISTS payment_transactions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  reference VARCHAR(40) NOT NULL UNIQUE,
  customer_id BIGINT UNSIGNED NOT NULL,
  loan_id BIGINT UNSIGNED NULL,
  direction ENUM('DEBIT','CREDIT') NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  channel VARCHAR(30) NOT NULL,
  merchant VARCHAR(120) NOT NULL,
  memo VARCHAR(500) NOT NULL DEFAULT '',
  country CHAR(2) NOT NULL DEFAULT 'IN',
  status ENUM('PENDING','COMPLETED','FAILED','REVERSED') NOT NULL DEFAULT 'COMPLETED',
  risk_score DECIMAL(5,2) NOT NULL DEFAULT 0,
  flagged TINYINT(1) NOT NULL DEFAULT 0,
  is_test_fixture TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_payment_customer (customer_id, created_at),
  CONSTRAINT fk_payment_customer FOREIGN KEY (customer_id) REFERENCES customers(id)
);

-- Every MCP tool/resource/prompt invocation (arguments redacted). Read by the Compliance
-- MCP server's get_audit_information tool, so audit data is real, not hardcoded.
CREATE TABLE IF NOT EXISTS mcp_audit_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  trace_id VARCHAR(64) NULL,
  correlation_id VARCHAR(64) NULL,
  principal VARCHAR(60) NOT NULL,
  server_id VARCHAR(40) NOT NULL,
  operation VARCHAR(30) NOT NULL,
  target VARCHAR(200) NOT NULL,
  arguments_json JSON NULL,
  outcome ENUM('SUCCESS','DENIED','ERROR') NOT NULL,
  detail VARCHAR(500) NOT NULL DEFAULT '',
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  INDEX idx_audit_server (server_id, created_at),
  INDEX idx_audit_principal (principal, created_at)
);

-- Distributed tracing spans: user request -> agent -> MCP client -> MCP server -> tool -> DB.
CREATE TABLE IF NOT EXISTS mcp_trace_spans (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  trace_id VARCHAR(64) NOT NULL,
  span_id VARCHAR(32) NOT NULL,
  parent_span_id VARCHAR(32) NULL,
  correlation_id VARCHAR(64) NULL,
  name VARCHAR(160) NOT NULL,
  kind VARCHAR(20) NOT NULL,
  server_id VARCHAR(40) NULL,
  tool_name VARCHAR(80) NULL,
  status ENUM('OK','ERROR','RUNNING') NOT NULL,
  error VARCHAR(1000) NULL,
  start_time DATETIME(3) NOT NULL,
  end_time DATETIME(3) NULL,
  latency_ms DECIMAL(12,2) NULL,
  attributes_json JSON NULL,
  UNIQUE KEY uq_span (trace_id, span_id),
  INDEX idx_span_trace (trace_id),
  INDEX idx_span_start (start_time)
);

-- Test runs and per-test results from the UI labs, node:test and pytest.
CREATE TABLE IF NOT EXISTS mcp_test_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_uuid VARCHAR(40) NOT NULL UNIQUE,
  suite VARCHAR(60) NOT NULL,
  source ENUM('ui','api','pytest','node') NOT NULL DEFAULT 'ui',
  total INT NOT NULL DEFAULT 0,
  passed INT NOT NULL DEFAULT 0,
  failed INT NOT NULL DEFAULT 0,
  skipped INT NOT NULL DEFAULT 0,
  duration_ms DECIMAL(12,2) NOT NULL DEFAULT 0,
  notes VARCHAR(500) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_runs_suite (suite, created_at)
);
CREATE TABLE IF NOT EXISTS mcp_test_results (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_id BIGINT UNSIGNED NOT NULL,
  test_id VARCHAR(80) NOT NULL,
  name VARCHAR(200) NOT NULL,
  category VARCHAR(40) NOT NULL,
  server_id VARCHAR(40) NULL,
  tool_name VARCHAR(80) NULL,
  status ENUM('PASS','FAIL','SKIP','NOT_TESTED') NOT NULL,
  severity ENUM('INFO','LOW','MEDIUM','HIGH','CRITICAL') NOT NULL DEFAULT 'INFO',
  latency_ms DECIMAL(12,2) NULL,
  expected TEXT NULL,
  actual TEXT NULL,
  evidence_json JSON NULL,
  trace_id VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_results_run (run_id),
  INDEX idx_results_category (category, created_at),
  CONSTRAINT fk_results_run FOREIGN KEY (run_id) REFERENCES mcp_test_runs(id) ON DELETE CASCADE
);

-- Contract baselines: a snapshot of each tool's discovered definition (via tools/list).
CREATE TABLE IF NOT EXISTS mcp_tool_registry (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  server_id VARCHAR(40) NOT NULL,
  tool_name VARCHAR(80) NOT NULL,
  schema_hash CHAR(64) NOT NULL,
  definition_json JSON NOT NULL,
  is_baseline TINYINT(1) NOT NULL DEFAULT 0,
  captured_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_registry_tool (server_id, tool_name, captured_at)
);

-- Checkpointed multi-server workflows.
CREATE TABLE IF NOT EXISTS mcp_workflow_runs (
  id VARCHAR(40) NOT NULL PRIMARY KEY,
  workflow VARCHAR(60) NOT NULL,
  input_json JSON NOT NULL,
  status ENUM('RUNNING','INTERRUPTED','COMPLETED','FAILED') NOT NULL,
  resume_count INT NOT NULL DEFAULT 0,
  last_error VARCHAR(1000) NULL,
  trace_id VARCHAR(64) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
);
CREATE TABLE IF NOT EXISTS mcp_workflow_steps (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_id VARCHAR(40) NOT NULL,
  step_key VARCHAR(60) NOT NULL,
  idempotency_key VARCHAR(120) NOT NULL,
  status ENUM('COMPLETED','FAILED') NOT NULL,
  attempts INT NOT NULL DEFAULT 1,
  output_json JSON NULL,
  error VARCHAR(1000) NULL,
  completed_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_step_idem (idempotency_key),
  INDEX idx_steps_run (run_id),
  CONSTRAINT fk_steps_run FOREIGN KEY (run_id) REFERENCES mcp_workflow_runs(id) ON DELETE CASCADE
);

-- Human-in-the-loop approval gate for simulated sensitive operations.
CREATE TABLE IF NOT EXISTS mcp_approval_requests (
  id VARCHAR(40) NOT NULL PRIMARY KEY,
  operation VARCHAR(60) NOT NULL,
  payload_json JSON NOT NULL,
  requested_by VARCHAR(60) NOT NULL,
  reason VARCHAR(500) NOT NULL DEFAULT '',
  status ENUM('PENDING','APPROVED','REJECTED','EXPIRED','CANCELLED','EXECUTED') NOT NULL DEFAULT 'PENDING',
  decided_by VARCHAR(60) NULL,
  decision_note VARCHAR(500) NULL,
  idempotency_key VARCHAR(120) NOT NULL UNIQUE,
  expires_at DATETIME(3) NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  decided_at DATETIME(3) NULL,
  executed_at DATETIME(3) NULL
);

-- Isolated sandbox where approved simulated operations are recorded. The real loans,
-- treatment and payment tables are never modified by approved operations.
CREATE TABLE IF NOT EXISTS mcp_sandbox_operations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  approval_id VARCHAR(40) NULL,
  operation VARCHAR(60) NOT NULL,
  idempotency_key VARCHAR(120) NOT NULL UNIQUE,
  payload_json JSON NOT NULL,
  executed_by VARCHAR(60) NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
);
