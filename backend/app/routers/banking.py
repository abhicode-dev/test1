from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from ..database import get_db
from .. import models, schemas

router = APIRouter(prefix="/api", tags=["Banking"])

@router.get("/dashboard")
def dashboard(db: Session = Depends(get_db)):
    return {"customers": db.query(models.Customer).count(), "loans": db.query(models.Loan).count(), "credits": db.query(models.CreditAccount).count()}

@router.post("/customers", response_model=schemas.CustomerOut)
def create_customer(payload: schemas.CustomerCreate, db: Session = Depends(get_db)):
    if db.query(models.Customer).filter(models.Customer.email == payload.email).first():
        raise HTTPException(409, "A customer with this email already exists")
    row = models.Customer(**payload.model_dump())
    db.add(row); db.commit(); db.refresh(row)
    return row

@router.get("/customers", response_model=list[schemas.CustomerOut])
def list_customers(db: Session = Depends(get_db)):
    return db.query(models.Customer).order_by(models.Customer.id.desc()).all()

@router.post("/loans", response_model=schemas.LoanOut)
def create_loan(payload: schemas.LoanCreate, db: Session = Depends(get_db)):
    if not db.query(models.Customer).filter(models.Customer.id == payload.customer_id).first():
        raise HTTPException(404, "Customer not found")
    row = models.Loan(**payload.model_dump(), status="Submitted")
    db.add(row); db.commit(); db.refresh(row)
    return row

@router.get("/loans", response_model=list[schemas.LoanOut])
def list_loans(db: Session = Depends(get_db)):
    return db.query(models.Loan).order_by(models.Loan.id.desc()).all()

@router.post("/credits", response_model=schemas.CreditOut)
def create_credit(payload: schemas.CreditCreate, db: Session = Depends(get_db)):
    if not db.query(models.Customer).filter(models.Customer.id == payload.customer_id).first():
        raise HTTPException(404, "Customer not found")
    row = models.CreditAccount(customer_id=payload.customer_id, credit_limit=payload.credit_limit, available_credit=payload.credit_limit, status="Active")
    db.add(row); db.commit(); db.refresh(row)
    return row

@router.get("/credits", response_model=list[schemas.CreditOut])
def list_credits(db: Session = Depends(get_db)):
    return db.query(models.CreditAccount).order_by(models.CreditAccount.id.desc()).all()
