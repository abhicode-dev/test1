from pydantic import BaseModel, Field, ConfigDict

class CustomerCreate(BaseModel):
    full_name: str = Field(min_length=2, max_length=120)
    email: str
    phone: str
    created_by: str = "Demo Employee"

class CustomerOut(CustomerCreate):
    id: int
    model_config = ConfigDict(from_attributes=True)

class LoanCreate(BaseModel):
    customer_id: int
    loan_type: str = "Personal Loan"
    amount: float = Field(gt=0, le=10000000)
    term_months: int = Field(gt=0, le=360)
    purpose: str = ""

class LoanOut(LoanCreate):
    id: int
    status: str
    model_config = ConfigDict(from_attributes=True)

class CreditCreate(BaseModel):
    customer_id: int
    credit_limit: float = Field(gt=0, le=5000000)

class CreditOut(CreditCreate):
    id: int
    available_credit: float
    status: str
    model_config = ConfigDict(from_attributes=True)

class ChatRequest(BaseModel):
    message: str
    history: list[dict] = []
    customer_id: int | None = None
