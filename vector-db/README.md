# vector-db

Standalone Qdrant (Windows binary, no Docker) used ONLY for policy-document embeddings.
MySQL remains the primary database for customers, loans, transactions and everything else.

- `qdrant/qdrant.exe`: downloaded from https://github.com/qdrant/qdrant/releases (v1.20.3, `qdrant-x86_64-pc-windows-msvc.zip`). Not committed to git.
- `qdrant/config/config.yaml`: binds to 127.0.0.1:6333 (HTTP) / 6334 (gRPC), telemetry off.
- `start-qdrant.ps1`: start script. Vector data goes to `%LOCALAPPDATA%\northstar-qdrant` (a short path, because Qdrant's nested segment folders exceed Windows' 260-character path limit when kept inside this project). It is safe to delete; `npm run rag:index` in `server/` rebuilds it.

Full setup instructions: `docs/RAG.md`.
