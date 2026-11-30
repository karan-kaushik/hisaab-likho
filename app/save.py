"""Persisting a confirmed entry to the database.

This is business logic, so it lives in Python. The extraction step gives us
structured fields; here we match them to existing customers/products (creating
them when needed) and write the rows. The payment rule — "reduce the customer's
oldest unpaid order balance" — runs inside a single transaction.
"""

from __future__ import annotations

from datetime import datetime, time, timezone
from typing import Optional

from sqlmodel import Session, select

from app.extract import NewOrder, PaymentEntry, PurchaseEntry
from app.models import Customer, Order, Payment, Product, Purchase


# ---------------------------------------------------------------------------
# Fuzzy name matching — "Sharma ji" should still find "Priya Sharma".
# ---------------------------------------------------------------------------

_STOP = {"ji", "ko", "se", "bhai", "madam", "sir"}


def _tokens(name: str) -> set[str]:
    return {t for t in name.lower().split() if t not in _STOP}


def _best_match(name: Optional[str], rows, attr: str = "name"):
    """Pick the row whose name best overlaps `name` (token overlap)."""
    if not name:
        return None
    wanted = _tokens(name)
    if not wanted:
        return None
    best, best_score = None, 0
    for row in rows:
        overlap = len(wanted & _tokens(getattr(row, attr)))
        if overlap > best_score:
            best, best_score = row, overlap
    return best


def find_or_create_customer(session: Session, name: Optional[str]) -> Customer:
    name = (name or "Anonymous").strip() or "Anonymous"
    match = _best_match(name, session.exec(select(Customer)).all())
    if match:
        return match
    customer = Customer(name=name)
    session.add(customer)
    session.flush()  # assign an id without ending the transaction
    return customer


def find_or_create_product(
    session: Session, name: Optional[str], unit_price: Optional[float]
) -> Product:
    name = (name or "Item").strip() or "Item"
    match = _best_match(name, session.exec(select(Product)).all())
    if match:
        return match
    product = Product(name=name, price=unit_price or 0.0)
    session.add(product)
    session.flush()
    return product


# ---------------------------------------------------------------------------
# Order balance — the same Python arithmetic the home screen uses.
# ---------------------------------------------------------------------------

def _order_balance(session: Session, order: Order) -> float:
    paid = sum(
        p.amount
        for p in session.exec(
            select(Payment).where(
                Payment.order_id == order.id, Payment.direction == "in"
            )
        ).all()
    )
    return order.quantity * order.unit_price - paid


def oldest_unpaid_order(session: Session, customer: Customer) -> Optional[Order]:
    """The customer's oldest order that still has money owing on it."""
    orders = session.exec(
        select(Order)
        .where(Order.customer_id == customer.id)
        .order_by(Order.created_at)
    ).all()
    for order in orders:
        if order.status == "cancelled":
            continue
        if _order_balance(session, order) > 0:
            return order
    return None


# ---------------------------------------------------------------------------
# Save entry points — each returns a short confirmation message for the UI.
# ---------------------------------------------------------------------------

def save_order(session: Session, order: NewOrder) -> str:
    customer = find_or_create_customer(session, order.customer)
    product = find_or_create_product(session, order.product, order.unit_price)
    unit_price = order.unit_price if order.unit_price is not None else product.price

    customizations = None
    if order.customizations_add or order.customizations_remove:
        customizations = {
            "add": order.customizations_add,
            "remove": order.customizations_remove,
        }

    # Store the resolved delivery date (Python resolved it; the LLM only gave a
    # phrase) as a timezone-aware UTC datetime at midnight.
    delivery_dt = None
    if order.delivery_date is not None:
        delivery_dt = datetime.combine(
            order.delivery_date, time.min, tzinfo=timezone.utc
        )

    row = Order(
        customer_id=customer.id,
        product_id=product.id,
        quantity=order.quantity,
        unit_price=unit_price or 0.0,
        customizations=customizations,
        delivery_date=delivery_dt,
        status="pending",
    )
    session.add(row)
    session.flush()

    # An advance paid now is money received against this new order.
    if order.advance and order.advance > 0:
        session.add(
            Payment(
                order_id=row.id,
                direction="in",
                amount=order.advance,
                mode=order.payment_mode or "cash",
            )
        )

    session.commit()
    return f"Order saved — {customer.name}, {order.quantity} × {product.name}"


def save_payment(session: Session, payment: PaymentEntry) -> str:
    """Record a payment. For money received, reduce the customer's oldest unpaid
    order balance — all in one transaction (nothing commits until the end)."""
    customer = find_or_create_customer(session, payment.customer)

    linked: Optional[Order] = None
    if payment.direction == "in":
        linked = oldest_unpaid_order(session, customer)

    session.add(
        Payment(
            order_id=linked.id if linked else None,
            direction=payment.direction,
            amount=payment.amount,
            mode=payment.mode or "cash",
        )
    )
    session.commit()  # single commit -> customer + payment land atomically

    verb = "received from" if payment.direction == "in" else "paid to"
    where = f" (order #{linked.id})" if linked else ""
    return f"₹{payment.amount:,.0f} {verb} {customer.name}{where}"


def mark_delivered(session: Session, order_id: int) -> bool:
    """Mark an order as delivered (completed). Returns True if it changed."""
    order = session.get(Order, order_id)
    if order is None or order.status == "completed":
        return False
    order.status = "completed"
    session.add(order)
    session.commit()
    return True


def save_purchase(session: Session, purchase: PurchaseEntry) -> str:
    # Purchase has no unit column, so fold the unit into the item name.
    item = (purchase.item or "Item").strip() or "Item"
    if purchase.unit:
        item = f"{item} ({purchase.unit})"
    session.add(
        Purchase(
            item=item,
            quantity=int(purchase.quantity or 1),
            amount=purchase.cost or 0.0,
        )
    )
    session.commit()
    return f"Purchase saved — {item}, ₹{purchase.cost:,.0f}"
