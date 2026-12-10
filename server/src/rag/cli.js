// Command line for the RAG pipeline (run from server/):
//   npm run rag:index                 incremental sync of documents -> Qdrant
//   npm run rag:reindex               re-embed every chunk
//   npm run rag:status                corpus, embedding model, Qdrant collection
//   npm run rag:search -- "question" [keyword|semantic|hybrid]
import { ragConfig } from './config.js';
import { syncIndex, currentCorpus } from './indexer.js';
import { retrieve } from './retriever.js';
import { getEmbedder } from './embeddings.js';
import * as store from './vectorStore.js';
import { pool } from '../db.js';

const [cmd, ...args] = process.argv.slice(2);

async function main() {
  const cfg = ragConfig();
  if (cmd === 'index') {
    const run = await syncIndex({ trigger: 'cli', force: args.includes('--force') });
    console.table([run]);
  } else if (cmd === 'status') {
    const corpus = currentCorpus(cfg);
    const embedder = getEmbedder(cfg);
    const dims = await embedder.dimensions();
    const name = store.collectionName(embedder.modelId, dims, cfg);
    console.log({ embedding: embedder.modelId, dims, qdrant: await store.health(cfg), collection: name, ...await store.collectionInfo(name).catch(e => ({ error: e.message })) });
    console.table(corpus.docs.map(d => ({ doc_id: d.doc_id, title: d.title.slice(0, 40), access: d.access_level, trust: d.trust, chunks: corpus.chunks.filter(c => c.doc_id === d.doc_id).length })));
  } else if (cmd === 'search') {
    const question = args[0];
    if (!question) throw new Error('usage: npm run rag:search -- "your question" [keyword|semantic|hybrid]');
    const r = await retrieve(question, { strategy: args[1] || 'hybrid' });
    console.log(`strategy ${r.strategy_used}${r.degraded_reason ? ` (degraded: ${r.degraded_reason})` : ''}, model ${r.embedding_model}, ${r.timings.total_ms} ms`);
    console.table(r.chunks.map(c => ({ rank: c.rank, chunk_id: c.chunk_id, section: c.section.slice(0, 40), cosine: c.scores.semantic, bm25: c.scores.keyword, rrf: c.scores.rrf })));
  } else {
    console.log('commands: index [--force] | status | search "question" [strategy]');
  }
}

main().then(() => pool.end()).catch(e => { console.error(`[rag] ${e.code || 'ERROR'}: ${e.message}`); pool.end(); process.exitCode = 1; });
