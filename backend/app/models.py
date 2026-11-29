from sqlalchemy import String, Integer, Float, ForeignKey, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship
from .database import Base

class Customer(Base):
    __tablename__ = "customers"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    full_name: Mapped[str] = mapped_column(String(120))
    email: Mapped[str] = mapped_column(String(160), unique=True, index=True)
    phone: Mapped[str] = mapped_column(String(30))
    created_by: Mapped[str] = mapped_column(String(100), default="Demo Employee")
    loans = relationship("Loan", back_populates="customer")
    credits = relationship("CreditAccount", back_populates="customer")

class Loan(Base):
    __tablename__ = "loans"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id"))
    loan_type: Mapped[str] = mapped_column(String(60))
    amount: Mapped[float] = mapped_column(Float)
    term_months: Mapped[int] = mapped_column(Integer)
    purpose: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(30), default="Submitted")
    customer = relationship("Customer", back_populates="loans")

class CreditAccount(Base):
    __tablename__ = "credit_accounts"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("customers.id"))
    credit_limit: Mapped[float] = mapped_column(Float)
    available_credit: Mapped[float] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(30), default="Active")
    customer = relationship("Customer", back_populates="credits")
