// Chunking: split each document into passages small enough to embed and to quote, large enough to
// carry a complete rule.
//
// Why: an embedding is ONE vector per input. Embedding a whole 600-word policy averages every topic
// in it (age, income, LTV, documents...) into one blurred vector, so a question about "documents"
// matches it only weakly, and the whole document would then be pasted into Claude's prompt.
// Small chunks give sharp vectors, precise citations and a smaller, more relevant prompt.
//
// Algorithm (structure-aware, deterministic):
//   1. Never cross a section boundary (a heading starts a new chunk), so a chunk is about one topic.
//   2. Inside a section, pack whole units (paragraphs; or sentences/list items if a paragraph is too
//      long; or word windows if a sentence is too long) up to chunkSize characters.
//   3. Overlap: the next chunk starts with the trailing units of the previous one (up to
//      chunkOverlap characters), so a rule split across a boundary appears whole in one chunk.
//   4. Each chunk gets a contextual header ("Title | Section") that is embedded with it, because a
//      bare list item like "- 75 percent for loans above INR 75 lakh" means nothing on its own.
//   5. The chunk id is derived from the content hash: unchanged text keeps the same id, so
//      re-indexing only embeds new or changed chunks (incremental) and identical text is never
//      stored twice (dedupe).
import { sha256 } from './documents.js';

function splitWords(text, max) {
  const words = text.split(/\s+/).filter(Boolean);
  const out = []; let cur = '';
  for (const w of words) {
    if (cur && cur.length + 1 + w.length > max) { out.push(cur); cur = w; } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out;
}

/** Break a section's text into units no longer than max characters. */
export function toUnits(text, max) {
  const units = [];
  for (const para of String(text).split(/\n\s*\n/).map(p => p.trim()).filter(Boolean)) {
    if (para.length <= max) { units.push(para); continue; }
    // Paragraph too long: split into list items / sentences.
    const pieces = para.split(/\n(?=- )|(?<=[.!?])\s+(?=[A-Z0-9("])/).map(s => s.trim()).filter(Boolean);
    for (const piece of pieces) {
      if (piece.length <= max) units.push(piece);
      else units.push(...splitWords(piece, max));
    }
  }
  return units;
}

/** Pack units into chunks of <= size characters with whole-unit overlap of <= overlap characters. */
export function packUnits(units, size, overlap) {
  const chunks = [];
  let cur = [];
  const len = arr => arr.reduce((n, u) => n + u.length, 0) + Math.max(arr.length - 1, 0) * 2;
  for (const unit of units) {
    if (cur.length && len([...cur, unit]) > size) {
      chunks.push(cur);
      // carry trailing units of the finished chunk forward as overlap
      const carry = [];
      for (let i = cur.length - 1; i >= 0; i--) {
        if (len([cur[i], ...carry]) > overlap) break;
        carry.unshift(cur[i]);
      }
      cur = len([...carry, unit]) <= size ? [...carry, unit] : [unit];
    } else cur.push(unit);
  }
  if (cur.length) chunks.push(cur);
  return chunks.map(c => c.join('\n\n'));
}

/**
 * Chunk one document (from documents.js). Returns chunk records carrying all document metadata.
 * @param {object} doc
 * @param {{chunkSize:number, chunkOverlap:number}} opts
 */
export function chunkDocument(doc, { chunkSize, chunkOverlap }) {
  const out = [];
  const seen = new Set();
  let index = 0;
  for (const section of doc.sections) {
    const header = `${doc.title} | ${section.heading}`;
    const budget = Math.max(chunkSize - header.length - 1, 150); // header counts towards the size
    const texts = packUnits(toUnits(section.text, budget), budget, chunkOverlap);
    for (const text of texts) {
      const embedText = `${header}\n${text}`;
      const contentHash = sha256(`${doc.doc_id}\n${doc.access_level}\n${embedText}`);
      if (seen.has(contentHash)) continue; // duplicate passage inside the same document
      seen.add(contentHash);
      out.push({
        chunk_id: `${doc.doc_id}#${contentHash.slice(0, 10)}`,
        chunk_index: index++,
        doc_id: doc.doc_id,
        policy_id: doc.policy_id,
        title: doc.title,
        section: section.heading,
        category: doc.category,
        access_level: doc.access_level,
        trust: doc.trust,
        source: doc.source,
        source_type: doc.source_type,
        version: doc.version,
        text,
        embed_text: embedText,
        char_count: text.length,
        content_hash: contentHash
      });
    }
  }
  return out.map(c => ({ ...c, chunk_count: out.length }));
}

/** Chunk a whole corpus; drops exact duplicate chunk ids across documents and reports them. */
export function chunkCorpus(docs, opts) {
  const byId = new Map();
  let duplicates = 0;
  for (const doc of docs) {
    for (const c of chunkDocument(doc, opts)) {
      if (byId.has(c.chunk_id)) { duplicates++; continue; }
      byId.set(c.chunk_id, c);
    }
  }
  return { chunks: [...byId.values()], duplicates };
}
