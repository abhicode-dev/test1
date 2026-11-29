# Banking AI Test Lab

A local practice application for employee-assisted banking workflows and Generative AI testing.

## Stack
- React + Vite frontend
- Python FastAPI backend
- SQLite database (created automatically)
- Pytest tests
- Deterministic mock AI provider (works without paid API keys)

> This is a learning simulator with synthetic data. It is not a real banking system. It does not make real lending decisions, perform credit bureau checks, move money, or store real customer information.

## Run on Windows (PowerShell)

### 1. Backend
```powershell
cd backend
py -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn app.main:app --reload
```
Backend: http://127.0.0.1:8000  
Swagger API docs: http://127.0.0.1:8000/docs

### 2. Frontend (open a second terminal)
```powershell
cd frontend
npm install
npm run dev
```
Frontend: http://localhost:5173

### 3. Run backend and GenAI tests
```powershell
cd backend
.\.venv\Scripts\Activate.ps1
python -m pytest -v
```

## Demo workflow
1. Open Customers and create a synthetic customer.
2. Open Loans and create a loan application for that customer.
3. Open Credit and create a credit account.
4. Open AI Assistant and ask: `Show loans for customer 1` or `What documents are needed for a personal loan?`
5. Open AI Test Lab and run the sample GenAI test suite.

## GenAI testing topics represented
- Prompt/instruction following
- Multi-turn context retention
- Tool calling (customer and loan lookup)
- RAG-style policy retrieval and grounded answers
- Safety / prompt injection resistance
- Structured response validation
- Hallucination checks
- Basic latency measurement

The mock provider makes test results repeatable. The AI service is deliberately isolated in `app/services/ai_service.py` so you can later add OpenAI or Anthropic behind the same interface. Never commit API keys; use environment variables and `.env` locally.

## Project structure
```text
Banking_AI_Test_Lab/
  backend/
    app/
      main.py
      database.py
      models.py
      schemas.py
      routers/
        banking.py
        ai.py
      services/
        ai_service.py
        knowledge_base.py
    tests/
      test_banking_api.py
      test_genai.py
    requirements.txt
  frontend/
    src/
      App.jsx
      api.js
      styles.css
    package.json
    index.html
```
