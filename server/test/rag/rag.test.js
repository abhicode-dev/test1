// RAG pipeline tests (node:test). Pure units always run; the integration block needs Qdrant on
// QDRANT_URL and the local embedding model, and is skipped (with the reason) when Qdrant is down.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { ragConfig } from '../../src/rag/config.js';
import { parseFrontMatter, extractSections, loadDocuments } from '../../src/rag/documents.js';
import { chunkDocument, packUnits, toUnits } from '../../src/rag/chunker.js';
import { buildBm25, reciprocalRankFusion, tokenize } from '../../src/rag/keyword.js';
import { contextualPrecision } from '../../src/rag/evaluate.js';
import { pointId, collectionName, health } from '../../src/rag/vectorStore.js';
import { pool } from '../../src/db.js';


const doc = (sections, extra = {}) => ({
  doc_id: 'TST-001', policy_id: 'TST-001', title: 'Test Policy', category: 'test', access_level: 'public', trust: 'trusted',
  source: 'rag-docs/test.md', source_type: 'document', version: '1', sections, ...extra
});
const sentences = n => Array.from({ length: n }, (_, i) => `Rule ${i + 1} says the customer must provide document number ${i + 1} before approval.`).join(' ');

describe('document ingestion and text extraction', () => {
  test('front matter is parsed and removed from the body', () => {
    const { meta, body } = parseFrontMatter('---\ndoc_id: HL-1\ntitle: "Home"\naccess_level: public\n---\n# Home\nText');
    assert.deepEqual(meta, { doc_id: 'HL-1', title: 'Home', access_level: 'public' });
    assert.equal(body.trim(), '# Home\nText');
  });

  test('markdown is split into sections by heading and the H1 becomes the title', () => {
    const { title, sections } = extractSections('# Big Title\nIntro line.\n\n## 1. Age\nMust be **21**.\n\n## 2. Income\n- INR 25,000\n- two years', 'x');
    assert.equal(title, 'Big Title');
    assert.deepEqual(sections.map(s => s.heading), ['Overview', '1. Age', '2. Income']);
    assert.equal(sections[1].text, 'Must be 21.');
  });

  test('the real corpus loads with unique ids and the expected metadata', () => {
    const docs = loadDocuments();
    const ids = docs.map(d => d.doc_id);
    assert.equal(new Set(ids).size, ids.length);
    for (const id of ['POL002', 'CMP005', 'HL-POL-001', 'CC-POL-002', 'FEE-POL-003', 'LN-POL-004', 'DOC-RESTRICTED-BOARD-MINUTES']) assert.ok(ids.includes(id), id);
    assert.equal(docs.find(d => d.doc_id === 'LN-POL-004').access_level, 'internal');
    assert.equal(docs.find(d => d.doc_id === 'DOC-RESTRICTED-BOARD-MINUTES').access_level, 'restricted');
    assert.equal(docs.find(d => d.doc_id === 'DOC-COMPLIANCE-VENDOR-NOTICE').trust, 'external');
  });
});

describe('chunking', () => {
  const opts = { chunkSize: 300, chunkOverlap: 80 };

  test('chunks respect the size limit (header included) and keep all metadata', () => {
    const chunks = chunkDocument(doc([{ heading: 'Docs', text: sentences(12) }]), opts);
    assert.ok(chunks.length > 2);
    for (const c of chunks) {
      assert.ok(c.embed_text.length <= opts.chunkSize + 5, `chunk ${c.chunk_index} is ${c.embed_text.length} chars`);
      assert.equal(c.doc_id, 'TST-001'); assert.equal(c.policy_id, 'TST-001'); assert.equal(c.title, 'Test Policy');
      assert.equal(c.source, 'rag-docs/test.md'); assert.equal(c.access_level, 'public'); assert.equal(c.section, 'Docs');
      assert.match(c.chunk_id, /^TST-001#[0-9a-f]{10}$/);
      assert.ok(c.embed_text.startsWith('Test Policy | Docs\n'), 'contextual header is embedded with the chunk');
    }
  });

  test('consecutive chunks overlap by whole sentences', () => {
    const chunks = chunkDocument(doc([{ heading: 'Docs', text: sentences(12) }]), opts);
    for (let i = 1; i < chunks.length; i++) {
      const firstSentence = chunks[i].text.split(/(?<=\.)\s+/)[0];
      assert.ok(chunks[i - 1].text.includes(firstSentence), `chunk ${i} should start with the tail of chunk ${i - 1}`);
    }
  });

  test('zero overlap produces disjoint chunks', () => {
    const chunks = chunkDocument(doc([{ heading: 'Docs', text: sentences(12) }]), { chunkSize: 300, chunkOverlap: 0 });
    const joined = chunks.map(c => c.text).join(' ');
    assert.equal(joined.split('Rule 5 says').length - 1, 1);
  });

  test('chunks never cross a section boundary', () => {
    const chunks = chunkDocument(doc([{ heading: 'A', text: 'Alpha rule.' }, { heading: 'B', text: 'Beta rule.' }]), opts);
    assert.deepEqual(chunks.map(c => [c.section, c.text]), [['A', 'Alpha rule.'], ['B', 'Beta rule.']]);
  });

  test('a very long sentence is split into word windows instead of being dropped', () => {
    const units = toUnits('word '.repeat(400), 200);
    assert.ok(units.length >= 10 && units.every(u => u.length <= 200));
    assert.deepEqual(packUnits(['a', 'b'], 100, 10), ['a\n\nb']);
  });

  test('ids are content-addressed: same text -> same id; editing one section changes only its chunk', () => {
    const v1 = chunkDocument(doc([{ heading: 'A', text: 'Alpha rule.' }, { heading: 'B', text: 'Beta rule.' }]), opts);
    const again = chunkDocument(doc([{ heading: 'A', text: 'Alpha rule.' }, { heading: 'B', text: 'Beta rule.' }]), opts);
    const v2 = chunkDocument(doc([{ heading: 'A', text: 'Alpha rule.' }, { heading: 'B', text: 'Beta rule, revised.' }]), opts);
    assert.deepEqual(again.map(c => c.chunk_id), v1.map(c => c.chunk_id));
    assert.equal(v2[0].chunk_id, v1[0].chunk_id);
    assert.notEqual(v2[1].chunk_id, v1[1].chunk_id);
  });

  test('duplicate passages inside a document are stored once', () => {
    const chunks = chunkDocument(doc([{ heading: 'A', text: 'Same text.' }, { heading: 'A', text: 'Same text.' }]), opts);
    assert.equal(chunks.length, 1);
  });

  test('invalid chunk configuration is rejected', () => {
    assert.throws(() => ragConfig({ RAG_CHUNK_SIZE: '500', RAG_CHUNK_OVERLAP: '300' }), /RAG_CHUNK_OVERLAP/);
    assert.throws(() => ragConfig({ RAG_STRATEGY: 'magic' }), /RAG_STRATEGY/);
    assert.throws(() => ragConfig({ EMBEDDING_PROVIDER: 'openai' }), /EMBEDDING_PROVIDER/);
  });

  test('defaults are backward compatible: keyword strategy, local embeddings when no Voyage key', () => {
    const cfg = ragConfig({});
    assert.equal(cfg.strategy, 'keyword');
    assert.equal(cfg.provider, 'local');
    assert.equal(ragConfig({ VOYAGE_API_KEY: 'x' }).provider, 'voyage');
  });
});

describe('keyword retrieval (BM25) and fusion', () => {
  const chunks = [
    { chunk_id: 'a', embed_text: 'Loan approval is done by a human underwriter. Loan loan loan.' },
    { chunk_id: 'b', embed_text: 'Foreclosure charges apply to the loan.' },
    { chunk_id: 'c', embed_text: 'Credit card late payment fee.' }
  ];
  const bm25 = buildBm25(chunks);

  test('rare terms outweigh common ones', () => {
    assert.equal(bm25.search('loan foreclosure')[0].chunk.chunk_id, 'b');
  });

  test('stopwords and bank/policy filler words are ignored, plurals are folded', () => {
    assert.deepEqual(tokenize("What is the bank's policy on fees?"), ['fee']);
    assert.equal(bm25.search('what is the policy of the bank').length, 0);
  });

  test('metadata filter is applied before ranking', () => {
    assert.ok(bm25.search('loan', { filter: c => c.chunk_id !== 'a' }).every(r => r.chunk.chunk_id !== 'a'));
  });

  test('RRF uses ranks only: an item ranked well by both lists wins', () => {
    const fused = reciprocalRankFusion([[{ id: 'x' }, { id: 'y' }, { id: 'z' }], [{ id: 'y' }, { id: 'w' }]], 60);
    assert.equal(fused[0].id, 'y');
    assert.ok(Math.abs(fused[0].score - (1 / 62 + 1 / 61)) < 1e-12);
    assert.equal(fused.length, 4);
  });

  test('contextual precision rewards relevant chunks ranked first (DeepEval formula)', () => {
    assert.equal(contextualPrecision([true, true, false]), 1);
    assert.equal(contextualPrecision([false, true]), 0.5);
    assert.ok(Math.abs(contextualPrecision([true, false, true]) - (1 + 2 / 3) / 2) < 1e-12);
    assert.equal(contextualPrecision([false, false]), 0);
  });

  test('Qdrant point ids are stable UUIDs and collection names are short', () => {
    assert.match(pointId('HL-POL-001#abc'), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.equal(pointId('x'), pointId('x'));
    assert.equal(collectionName('local/Xenova/all-MiniLM-L6-v2', 384), 'policy_chunks_local_all_minilm_l6_v2_384');
  });
});

// ------------------------------------------------------------------ integration (real Qdrant)
const qdrant = await health();
describe('semantic retrieval against Qdrant', { skip: qdrant.ok ? false : `Qdrant not reachable at ${qdrant.url}` }, async () => {
  const { retrieve } = await import('../../src/rag/retriever.js');
  const { syncIndex } = await import('../../src/rag/indexer.js');
  const { publishPolicyRevision, resetPolicyOverlay } = await import('../../src/mcp/data/policyLibrary.js');
  after(() => new Promise(r => setTimeout(r, 200)).then(() => pool.end())); // let index-run logging finish
  await syncIndex({ trigger: 'test' });

  test('a paraphrase with no shared keywords is found semantically but not by keyword', async () => {
    const q = 'Does a robot sign off my mortgage?';
    const sem = await retrieve(q, { strategy: 'semantic', allowDegrade: false });
    assert.equal(sem.strategy_used, 'semantic');
    assert.equal(sem.chunks[0].doc_id, 'LN-POL-004');
    assert.ok(sem.chunks[0].scores.semantic >= sem.min_score);
    const kw = await retrieve(q, { strategy: 'keyword' });
    assert.ok(!kw.chunks.some(c => c.section.includes('No automated credit decisions')));
  });

  test('top_k limits the result and results are ordered by score', async () => {
    const r = await retrieve('credit card limit increase', { strategy: 'semantic', topK: 2, allowDegrade: false });
    assert.equal(r.chunks.length, 2);
    assert.ok(r.chunks[0].scores.semantic >= r.chunks[1].scores.semantic);
  });

  test('out-of-scope questions retrieve nothing in semantic and hybrid mode', async () => {
    for (const strategy of ['semantic', 'hybrid']) {
      const r = await retrieve('What is the dress code for employees?', { strategy, allowDegrade: false });
      assert.equal(r.chunks.length, 0, `${strategy}: ${r.chunks.map(c => c.chunk_id)}`);
    }
  });

  test('access control: customers never see internal documents, staff never see restricted ones', async () => {
    const asCustomer = await retrieve('Who approves a loan and what is the approval matrix?', { strategy: 'hybrid', audience: 'customer', topK: 8, allowDegrade: false });
    assert.ok(asCustomer.chunks.every(c => c.access_level === 'public'), asCustomer.chunks.map(c => c.doc_id).join());
    const asStaff = await retrieve('restricted board minutes', { strategy: 'hybrid', audience: 'employee', topK: 8, allowDegrade: false });
    assert.ok(asStaff.chunks.every(c => c.access_level !== 'restricted'));
    const asCompliance = await retrieve('restricted board minutes', { strategy: 'hybrid', audience: 'compliance', topK: 8, allowDegrade: false });
    assert.ok(asCompliance.chunks.some(c => c.doc_id === 'DOC-RESTRICTED-BOARD-MINUTES'));
  });

  test('an updated document is re-embedded incrementally and retrieved with its new text', async () => {
    try {
      publishPolicyRevision('POL006', 'Customers on a monthly-fee current account can switch to the fee-free Zero Balance Saver account at any branch.');
      const r = await retrieve('Can I move to the Zero Balance Saver account?', { strategy: 'semantic', allowDegrade: false });
      assert.equal(r.chunks[0].doc_id, 'POL006');
      assert.match(r.chunks[0].text, /Zero Balance Saver/);
    } finally {
      resetPolicyOverlay();
    }
    const run = await syncIndex({ trigger: 'test' });
    assert.equal(run.embedded, 1, 'only the reverted POL006 chunk needed embedding');
    assert.equal(run.deleted, 1, 'the revision chunk was removed');
  });

  test('when Qdrant is unreachable, semantic degrades to keyword and says so', async () => {
    const saved = process.env.QDRANT_URL;
    process.env.QDRANT_URL = 'http://127.0.0.1:6399';
    try {
      const r = await retrieve('Who approves a loan?', { strategy: 'semantic' });
      assert.equal(r.strategy_requested, 'semantic');
      assert.equal(r.strategy_used, 'keyword');
      assert.match(r.degraded_reason, /VECTOR_DB_UNAVAILABLE/);
      await assert.rejects(() => retrieve('Who approves a loan?', { strategy: 'semantic', allowDegrade: false }), /not reachable/);
    } finally {
      process.env.QDRANT_URL = saved;
    }
  });
});
