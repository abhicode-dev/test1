from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session
from ..database import get_db
from ..schemas import ChatRequest
from ..services.ai_service import respond, run_genai_suite

router = APIRouter(prefix="/api/ai", tags=["AI"])

@router.post("/chat")
def chat(payload: ChatRequest, db: Session = Depends(get_db)):
    return respond(payload.message, payload.history, db, payload.customer_id)

@router.post("/test-suite")
def test_suite(db: Session = Depends(get_db)):
    return run_genai_suite(db)
