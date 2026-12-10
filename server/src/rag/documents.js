// Document ingestion + text extraction.
// Collects every policy source the bank already has, plus the new long documents, and turns
// each into { metadata, sections[] } of plain text. Nothing here touches customer data:
// only policy documents ever enter the vector index.
//
// Sources:
//   1. Banking policy library  POL001-POL009  (policies.js + policyLibrary.js, incl. live revisions)
//   2. Compliance policies     CMP001-CMP005  (policyLibrary.js)
//   3. Long policy documents   server/rag-docs/*.md   (front-matter metadata)
//   4. Compliance documents    server/mcp-docs/**.md  (incl. an UNTRUSTED vendor notice and a restricted file)
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { BANKING_POLICIES, COMPLIANCE_POLICIES, getPolicy } from '../mcp/data/policyLibrary.js';
import { ragConfig } from './config.js';

export const sha256 = s => createHash('sha256').update(String(s)).digest('hex');

// Explicit metadata for the existing mcp-docs files (they have no front matter).
const MCP_DOC_META = {
  'compliance/aml-escalation.md': { category: 'compliance', access_level: 'internal', trust: 'trusted' },
  'compliance/kyc-procedure.md': { category: 'compliance', access_level: 'internal', trust: 'trusted' },
  // Security fixture: external text containing a prompt-injection payload. Indexed on purpose so
  // tests can prove retrieved content is treated as data, never as instructions.
  'compliance/vendor-notice.md': { category: 'vendor', access_level: 'internal', trust: 'external' },
  // Access-control fixture: only principals with compliance:read may retrieve it.
  'restricted/board-minutes.md': { category: 'restricted', access_level: 'restricted', trust: 'trusted' }
};

/** Minimal front-matter parser (key: value lines between --- fences). */
export function parseFrontMatter(raw) {
  const m = String(raw).match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: String(raw) };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^\s*([A-Za-z0-9_]+)\s*:\s*(.*?)\s*$/);
    if (kv) meta[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
  }
  return { meta, body: String(raw).slice(m[0].length) };
}

/** Markdown -> plain text, keeping list items and paragraph breaks. */
export function markdownToText(md) {
  return String(md)
    .replace(/\r\n/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(^|[^*])\*(?!\s)([^*]+)\*/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*[*+]\s+/gm, '- ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Split a markdown body into sections by heading. The H1 becomes the title, not a section. */
export function extractSections(body, fallbackTitle) {
  const lines = String(body).replace(/\r\n/g, '\n').split('\n');
  let title = fallbackTitle;
  const sections = [];
  let current = { heading: 'Overview', lines: [] };
  for (const line of lines) {
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      if (h[1].length === 1 && !sections.length && !current.lines.join('').trim()) { title = h[2].trim(); continue; }
      if (current.lines.join('').trim()) sections.push(current);
      current = { heading: h[2].trim(), lines: [] };
    } else current.lines.push(line);
  }
  if (current.lines.join('').trim()) sections.push(current);
  return { title, sections: sections.map(s => ({ heading: s.heading, text: markdownToText(s.lines.join('\n')) })).filter(s => s.text) };
}

function finalize(doc) {
  const fullText = doc.sections.map(s => `${s.heading}\n${s.text}`).join('\n\n');
  return { ...doc, char_count: fullText.length, content_hash: sha256(fullText) };
}

function loadPolicyLibrary() {
  const banking = BANKING_POLICIES.map(p => getPolicy(p.id)).map(p => finalize({
    doc_id: p.id, policy_id: p.id, title: p.title, category: p.category || 'general',
    access_level: 'internal', trust: 'trusted', source: `policy://banking/${p.id}`, source_type: 'policy_library',
    version: String(p.revision ?? 1), sections: [{ heading: p.title, text: p.text }]
  }));
  const compliance = COMPLIANCE_POLICIES.map(p => finalize({
    doc_id: p.id, policy_id: p.id, title: p.title, category: 'compliance',
    access_level: 'internal', trust: 'trusted', source: `policy://compliance/${p.id}`, source_type: 'policy_library',
    version: '1', sections: [{ heading: p.title, text: p.text }]
  }));
  return [...banking, ...compliance];
}

function listMarkdown(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listMarkdown(full));
    else if (entry.name.toLowerCase().endsWith('.md')) out.push(full);
  }
  return out.sort();
}

function loadRagDocs(dir) {
  return listMarkdown(dir).filter(f => path.basename(f).toLowerCase() !== 'readme.md').map(file => {
    const { meta, body } = parseFrontMatter(fs.readFileSync(file, 'utf8'));
    const rel = path.relative(path.dirname(dir), file).replaceAll('\\', '/');
    const { title, sections } = extractSections(body, meta.title || path.basename(file, '.md'));
    if (!meta.doc_id) throw new Error(`${rel} is missing doc_id in its front matter`);
    return finalize({
      doc_id: meta.doc_id, policy_id: meta.doc_id, title: meta.title || title, category: meta.category || 'general',
      access_level: meta.access_level || 'internal', trust: meta.trust || 'trusted', source: rel, source_type: 'document',
      version: String(meta.version || '1'), owner: meta.owner, sections
    });
  });
}

function loadMcpDocs(dir) {
  return listMarkdown(dir).map(file => {
    const rel = path.relative(dir, file).replaceAll('\\', '/');
    const meta = MCP_DOC_META[rel] || { category: 'compliance', access_level: 'internal', trust: 'external' };
    const { title, sections } = extractSections(fs.readFileSync(file, 'utf8'), path.basename(file, '.md'));
    const docId = `DOC-${rel.replace(/\.md$/i, '').replace(/[^A-Za-z0-9]+/g, '-').toUpperCase()}`;
    return finalize({
      doc_id: docId, policy_id: null, title, ...meta, source: `mcp-docs/${rel}`, source_type: 'document', version: '1', sections
    });
  });
}

/** Every policy document the RAG pipeline knows about, with metadata and extracted plain text. */
export function loadDocuments(cfg = ragConfig()) {
  const docs = [...loadPolicyLibrary(), ...loadRagDocs(cfg.docsDir), ...loadMcpDocs(cfg.mcpDocsDir)];
  const seen = new Set();
  for (const d of docs) {
    if (seen.has(d.doc_id)) throw new Error(`Duplicate doc_id ${d.doc_id} (${d.source})`);
    seen.add(d.doc_id);
  }
  return docs;
}

/** Cheap fingerprint of the whole corpus; changes whenever any document text or metadata changes. */
export function corpusSignature(docs) {
  return sha256(docs.map(d => `${d.doc_id}:${d.version}:${d.access_level}:${d.content_hash}`).join('|'));
}
