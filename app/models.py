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


class Ingredient(SQLModel, table=True):
    """A raw-material item ("Kaccha Maal") the hampers are built from.

    `unit` is the ingredient's own unit (kg, piece, packet, meter, …) that
    recipe quantities and the bought/used/left maths are expressed in.
    `latest_unit_cost` is the most recent per-unit price — Python updates it
    whenever a matching purchase is saved (never the LLM).
    """

    __tablename__ = "ingredients"

    id: Optional[int] = Field(default=None, primary_key=True)
    name: str
    unit: str = "unit"
    # one of: dry_fruits | chocolates | baked | packaging | other
    category: str = "other"
    latest_unit_cost: float = 0.0
    created_at: datetime = Field(default_factory=_utcnow)


class Recipe(SQLModel, table=True):
    """How much of one ingredient goes into one hamper of a product.

    `quantity` is per single hamper, in the ingredient's own unit. Total usage
    is order quantity × this — computed in Python on the Kaccha Maal screen.
    """

    __tablename__ = "recipe"

    id: Optional[int] = Field(default=None, primary_key=True)
    product_id: int = Field(foreign_key="products.id")
    ingredient_id: int = Field(foreign_key="ingredients.id")
    quantity: float = 0.0  # per hamper, in the ingredient's unit


class Purchase(SQLModel, table=True):
    __tablename__ = "purchases"

    id: Optional[int] = Field(default=None, primary_key=True)
    item: str
    quantity: float = 1.0  # in `unit` (or the linked ingredient's unit)
    unit: Optional[str] = None
    # Linked ingredient (matched / created in Python on save). Drives the
    # Kaccha Maal "kitna khareeda" totals.
    ingredient_id: Optional[int] = Field(default=None, foreign_key="ingredients.id")
    amount: float = 0.0  # total spent on this purchase
    created_at: datetime = Field(default_factory=_utcnow)


class Expense(SQLModel, table=True):
    """A business cost that is not raw-material stock: labour, delivery, misc.

    Raw material spend lives in `purchases` ("Kaccha Maal"); this table is for
    the other running costs the season report breaks out. `created_at` is the
    expense date (timezone-aware UTC) and drives the report's period filters.
    """

    __tablename__ = "expenses"

    id: Optional[int] = Field(default=None, primary_key=True)
    amount: float = 0.0
    category: str = "other"  # labor | delivery | other
    mode: str = "cash"       # cash | upi | bank | card
    note: Optional[str] = None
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
