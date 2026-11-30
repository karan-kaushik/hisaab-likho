"""Database tables, defined with SQLModel.

Kept deliberately small and flat. The LLM only ever fills these fields in as
JSON — all arithmetic (totals, balances) happens in Python elsewhere.
"""

from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import Column, JSON
from sqlmodel import Field, SQLModel


def _utcnow() -> datetime:
    """Timezone-aware UTC now (SQLModel requires tz-aware datetimes)."""
    return datetime.now(timezone.utc)


class Customer(SQLModel, table=True):
    __tablename__ = "customer"

    id: Optional[int] = Field(default=None, primary_key=True)
    name: str
    phone: Optional[str] = None
    created_at: datetime = Field(default_factory=_utcnow)


class Product(SQLModel, table=True):
    __tablename__ = "products"

    id: Optional[int] = Field(default=None, primary_key=True)
    name: str
    price: float = 0.0
    created_at: datetime = Field(default_factory=_utcnow)


class Order(SQLModel, table=True):
    __tablename__ = "order"

    id: Optional[int] = Field(default=None, primary_key=True)
    customer_id: Optional[int] = Field(default=None, foreign_key="customer.id")
    product_id: Optional[int] = Field(default=None, foreign_key="products.id")
    quantity: int = 1
    unit_price: float = 0.0
    customizations: Optional[dict] = Field(default=None, sa_column=Column(JSON))
    status: str = "pending"  # pending | completed (delivered) | cancelled
    # When the order is promised. Timezone-aware UTC (date at midnight); the
    # LLM only ever gives a phrase — Python resolves it to this date.
    delivery_date: Optional[datetime] = Field(default=None)
    created_at: datetime = Field(default_factory=_utcnow)


class Payment(SQLModel, table=True):
    __tablename__ = "payment"

    id: Optional[int] = Field(default=None, primary_key=True)
    order_id: Optional[int] = Field(default=None, foreign_key="order.id")
    direction: str  # "in" (received) | "out" (paid)
    amount: float = 0.0
    mode: str = "cash"  # cash | upi | card | bank
    created_at: datetime = Field(default_factory=_utcnow)


class Purchase(SQLModel, table=True):
    __tablename__ = "purchases"

    id: Optional[int] = Field(default=None, primary_key=True)
    item: str
    quantity: int = 1
    amount: float = 0.0  # total spent on this purchase
    created_at: datetime = Field(default_factory=_utcnow)


class EntryLog(SQLModel, table=True):
    """One row per voice entry: what was said, what was extracted, who answered."""

    __tablename__ = "entry_log"

    id: Optional[int] = Field(default=None, primary_key=True)
    transcript: str
    extracted: Optional[dict] = Field(default=None, sa_column=Column(JSON))
    model: Optional[str] = None  # which model produced the extraction
    language: str = "hi-IN"  # the entry's language (drives the spoken readback)
    created_at: datetime = Field(default_factory=_utcnow)
