from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from .database import Base, engine
from .routers import banking, ai

Base.metadata.create_all(bind=engine)
app = FastAPI(title="Banking AI Test Lab API", version="1.0.0", description="Synthetic banking workflow and GenAI testing simulator")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173"], allow_credentials=True, allow_methods=["*"], allow_headers=["*"])
app.include_router(banking.router)
app.include_router(ai.router)

@app.get("/")
def root():
    return {"message": "Banking AI Test Lab API is running"}
