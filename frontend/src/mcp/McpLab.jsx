// MCP Testing Lab: one tab in the existing app, with its own sub-navigation.
import React, { useState } from 'react';
import './mcp.css';
import { Tabs } from './ui';
import { OverviewView, ServerManagementView, ToolsExplorerView, ResourcesExplorerView, PromptsExplorerView } from './ServerViews';
import { ProtocolTestingView, TransportTestingView, SecurityTestingView, FaultInjectionView, ContractTestingView, PerformanceTestingView } from './TestingViews';
import { OrchestrationView, ApprovalView, AgentMcpView, ChallengeArenaView } from './AgentViews';
import { ExecutionHistoryView, TestReportsView, GenAiEvalView } from './HistoryViews';

export const MCP_TABS = [
  'Overview', 'Server Management', 'Tools Explorer', 'Resources Explorer', 'Prompts Explorer',
  'Protocol Testing', 'Transport Testing', 'Security Testing', 'Fault Injection', 'Contract Testing',
  'Performance Testing', 'Multi-Server Orchestration', 'Human Approval', 'Agent + MCP Integration',
  'Challenge Arena', 'Execution History', 'Test Reports', 'GenAI Evaluation'
];

export default function McpLab() {
  const [tab, setTab] = useState('Overview');
  const [focusServer, setFocusServer] = useState('customer');
  const goTo = (t, serverId) => { if (serverId) setFocusServer(serverId); setTab(t); };
  return (
    <div className="mcp-lab">
      <div className="test-intro mcp-intro">
        <div>
          <span className="pill">MODEL CONTEXT PROTOCOL</span>
          <h2>MCP Testing Lab</h2>
          <p>Nine banking MCP servers (read-only, MySQL-backed) over Streamable HTTP and STDIO. Every result on these screens comes from a real protocol operation.</p>
        </div>
      </div>
      <Tabs tabs={MCP_TABS} value={tab} onChange={setTab} />
      <div className="mcp-body">
        {tab === 'Overview' && <OverviewView goTo={goTo} />}
        {tab === 'Server Management' && <ServerManagementView key={focusServer} initialServer={focusServer} />}
        {tab === 'Tools Explorer' && <ToolsExplorerView />}
        {tab === 'Resources Explorer' && <ResourcesExplorerView />}
        {tab === 'Prompts Explorer' && <PromptsExplorerView />}
        {tab === 'Protocol Testing' && <ProtocolTestingView />}
        {tab === 'Transport Testing' && <TransportTestingView />}
        {tab === 'Security Testing' && <SecurityTestingView />}
        {tab === 'Fault Injection' && <FaultInjectionView />}
        {tab === 'Contract Testing' && <ContractTestingView />}
        {tab === 'Performance Testing' && <PerformanceTestingView />}
        {tab === 'Multi-Server Orchestration' && <OrchestrationView />}
        {tab === 'Human Approval' && <ApprovalView />}
        {tab === 'Agent + MCP Integration' && <AgentMcpView />}
        {tab === 'Challenge Arena' && <ChallengeArenaView />}
        {tab === 'Execution History' && <ExecutionHistoryView />}
        {tab === 'Test Reports' && <TestReportsView />}
        {tab === 'GenAI Evaluation' && <GenAiEvalView />}
      </div>
    </div>
  );
}
