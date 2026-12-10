// Keyword retrieval (lexical) over the same chunks the vector index holds, plus hybrid fusion.
//
// The original retrievers (policies.js retrievePolicy, policyLibrary.js searchPolicies) count how
// many words a policy and the question share. They are kept unchanged for existing callers. For the
// chunk corpus we use BM25, the standard refinement of that idea:
//   - rare words count more than common ones (IDF: "foreclosure" beats "loan"),
//   - repeating a word has diminishing returns (k1),
//   - long chunks don't win just by being long (b, length normalisation).
// Keyword search is exact and explainable but blind to meaning: "robot signs off my mortgage"
// shares no useful word with "no loan is approved automatically".

const STOPWORDS = new Set(('a an and are as at be been but by can could do does for from has have how i if in into is it its ' +
  'me my no not of on or our please should so than that the their them then there these they this to was we what when where ' +
  'which who why will with would you your about any also may must per such shall bank banks northstar policy policies tell ' +
  'there').split(/\s+/));

export function tokenize(text) {
  return String(text).toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/)
    .filter(t => t.length > 1 && !STOPWORDS.has(t))
    .map(t => (t.length > 4 && t.endsWith('ies') ? `${t.slice(0, -3)}y` : t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t));
}

/**
 * Build a BM25 index over chunks. Indexed text = section heading + chunk text. The document title is
 * deliberately left out: it is repeated in every chunk of a document, so its words would match all of
 * them equally and drown the terms that tell one section from another (found by DeepEval
 * ContextualPrecision on "credit card limit raised": every CC-POL-002 chunk matched "credit card limit").
 */
export const bm25Text = c => (c.section !== undefined ? `${c.section}\n${c.text}` : c.embed_text || c.text);

export function buildBm25(chunks, { k1 = 1.2, b = 0.75 } = {}) {
  const docs = chunks.map(c => { const toks = tokenize(bm25Text(c)); const tf = new Map(); for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1); return { chunk: c, tf, len: toks.length }; });
  const df = new Map();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const N = docs.length || 1;
  const avgLen = docs.reduce((s, d) => s + d.len, 0) / N || 1;
  const idf = t => Math.log(1 + (N - (df.get(t) || 0) + 0.5) / ((df.get(t) || 0) + 0.5));
  return {
    size: docs.length,
    search(query, { limit = 20, filter = () => true } = {}) {
      const terms = [...new Set(tokenize(query))];
      const results = [];
      for (const d of docs) {
        if (!filter(d.chunk)) continue;
        let score = 0; const matched = [];
        for (const t of terms) {
          const f = d.tf.get(t);
          if (!f) continue;
          matched.push(t);
          score += idf(t) * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.len / avgLen));
        }
        if (score > 0) results.push({ chunk: d.chunk, score, matched_terms: matched });
      }
      return results.sort((a, b2) => b2.score - a.score).slice(0, limit).map((r, i) => ({ ...r, rank: i + 1 }));
    }
  };
}

/**
 * Reciprocal Rank Fusion. BM25 scores (0..~15, unbounded) and cosine similarities (-1..1) are on
 * different scales, so adding them would be meaningless. RRF ignores the raw scores and uses only
 * each list's RANK: score(chunk) = sum over lists of 1 / (k + rank). A chunk ranked high by both
 * retrievers wins; one ranked first by only one retriever still scores well.
 * @param {Array<Array<{id:string}>>} rankedLists best-first lists
 */
export function reciprocalRankFusion(rankedLists, k = 60) {
  const scores = new Map();
  for (const list of rankedLists) {
    list.forEach((item, i) => scores.set(item.id, (scores.get(item.id) || 0) + 1 / (k + i + 1)));
  }
  return [...scores.entries()].map(([id, score]) => ({ id, score })).sort((a, b) => b.score - a.score);
}
