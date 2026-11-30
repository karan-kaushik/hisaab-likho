"""All home-screen numbers are computed here, in Python.

The LLM never does arithmetic — these functions are the single source of truth
for counts, totals, and balances.
"""

from datetime import datetime, time, timedelta, timezone
from typing import List

from sqlmodel import Session, select

from app.models import Customer, EntryLog, Order, Payment, Product, Purchase

_MODE_LABELS = {
    "upi": "UPI",
    "cash": "Cash",
    "bank": "Bank transfer",
    "card": "Card",
}


def _today_bounds():
    """Start/end datetimes for 'today' in UTC (matches model default_factory)."""
    today = datetime.now(timezone.utc).date()
    start = datetime.combine(today, time.min, tzinfo=timezone.utc)
    end = datetime.combine(today, time.max, tzinfo=timezone.utc)
    return start, end


def todays_order_count(session: Session) -> int:
    start, end = _today_bounds()
    orders = session.exec(
        select(Order).where(Order.created_at >= start, Order.created_at <= end)
    ).all()
    return len(orders)


def money_in_today(session: Session) -> float:
    start, end = _today_bounds()
    payments = session.exec(
        select(Payment).where(
            Payment.direction == "in",
            Payment.created_at >= start,
            Payment.created_at <= end,
        )
    ).all()
    return sum(p.amount for p in payments)


def money_out_today(session: Session) -> float:
    """Money out = out-payments + purchases, for today."""
    start, end = _today_bounds()
    payments = session.exec(
        select(Payment).where(
            Payment.direction == "out",
            Payment.created_at >= start,
            Payment.created_at <= end,
        )
    ).all()
    purchases = session.exec(
        select(Purchase).where(
            Purchase.created_at >= start, Purchase.created_at <= end
        )
    ).all()
    return sum(p.amount for p in payments) + sum(pu.amount for pu in purchases)


def pending_order_count(session: Session) -> int:
    """Orders not yet completed."""
    orders = session.exec(
        select(Order).where(Order.status != "completed")
    ).all()
    return len(orders)


def outstanding_balance(session: Session) -> float:
    """"Baaki" — money still owed across all live orders.

    For each order: order value minus payments received against it, counting
    only positive balances. All arithmetic in Python.
    """
    orders = session.exec(select(Order)).all()

    paid_by_order: dict[int, float] = {}
    for pay in session.exec(
        select(Payment).where(Payment.direction == "in")
    ).all():
        if pay.order_id is not None:
            paid_by_order[pay.order_id] = (
                paid_by_order.get(pay.order_id, 0.0) + pay.amount
            )

    total = 0.0
    for order in orders:
        if order.status == "cancelled":
            continue
        order_value = order.quantity * order.unit_price
        balance = order_value - paid_by_order.get(order.id, 0.0)
        if balance > 0:
            total += balance
    return total


def order_totals(quantity, unit_price, advance) -> dict:
    """Order value, advance, and balance — computed in Python for the confirm card.

    The LLM only extracts quantity / unit_price / advance; every rupee here is
    arithmetic done in Python, which is the single source of truth for numbers.
    """
    qty = quantity or 0
    price = unit_price or 0
    adv = advance or 0
    total = qty * price
    return {"total": total, "advance": adv, "balance": total - adv}


# ---------------------------------------------------------------------------
# Orders / Pending / Payments screens.
#
# One helper builds a plain dict per order with everything the three screens
# need — customer, product, customization chips, delivery date, and the money
# (total / paid / balance), all computed here in Python. The screens just read.
# ---------------------------------------------------------------------------

def customization_chips(customizations) -> List[dict]:
    """Turn an order's customizations JSON into display chips.

    Returns [{"text", "kind"}] where kind is "add" or "remove". Handles both
    the add/remove shape save.py writes and the old flat key:value seed shape.
    Formatting only — no business logic, no numbers.
    """
    if not customizations:
        return []
    chips: List[dict] = []
    if "add" in customizations or "remove" in customizations:
        for item in customizations.get("add") or []:
            chips.append({"text": str(item), "kind": "add"})
        for item in customizations.get("remove") or []:
            chips.append({"text": str(item), "kind": "remove"})
    else:
        for key, value in customizations.items():
            chips.append({"text": f"{key}: {value}", "kind": "add"})
    return chips


def _order_rows(session: Session) -> List[dict]:
    """A dict per live order (cancelled ones dropped), oldest first."""
    customers = {c.id: c for c in session.exec(select(Customer)).all()}
    products = {p.id: p for p in session.exec(select(Product)).all()}

    paid_by_order: dict[int, float] = {}
    for pay in session.exec(
        select(Payment).where(Payment.direction == "in")
    ).all():
        if pay.order_id is not None:
            paid_by_order[pay.order_id] = (
                paid_by_order.get(pay.order_id, 0.0) + pay.amount
            )

    rows: List[dict] = []
    for order in session.exec(select(Order).order_by(Order.created_at)).all():
        if order.status == "cancelled":
            continue
        customer = customers.get(order.customer_id)
        product = products.get(order.product_id)
        total = order.quantity * order.unit_price
        paid = paid_by_order.get(order.id, 0.0)
        rows.append(
            {
                "id": order.id,
                "customer": customer.name if customer else "Customer",
                "product": product.name if product else "Item",
                "quantity": order.quantity,
                "chips": customization_chips(order.customizations),
                "delivery_date": order.delivery_date.date() if order.delivery_date else None,
                "delivered": order.status == "completed",
                "total": total,
                "paid": paid,
                "balance": total - paid,
            }
        )
    return rows


def order_list(session: Session, which: str = "all") -> dict:
    """All order cards plus the three filter-chip counts.

    which: "all" | "to_make" (not delivered) | "deliver" (delivered).
    """
    rows = _order_rows(session)
    # Newest-made first reads better than oldest-first on the Orders screen.
    rows = list(reversed(rows))
    counts = {
        "all": len(rows),
        "to_make": sum(1 for r in rows if not r["delivered"]),
        "deliver": sum(1 for r in rows if r["delivered"]),
    }
    if which == "to_make":
        shown = [r for r in rows if not r["delivered"]]
    elif which == "deliver":
        shown = [r for r in rows if r["delivered"]]
    else:
        shown = rows
    return {"rows": shown, "counts": counts}


def pending_groups(session: Session) -> List[dict]:
    """Not-yet-delivered orders, sorted by delivery date, grouped by urgency.

    Groups: overdue (date passed), today, this week (next 7 days), and baad
    mein (further out / no date). Empty groups are dropped by the caller.
    """
    today = datetime.now(timezone.utc).date()
    week_end = today + timedelta(days=7)

    rows = [r for r in _order_rows(session) if not r["delivered"]]
    # Undated orders sort last; dated ones by their date.
    rows.sort(key=lambda r: (r["delivery_date"] is None, r["delivery_date"] or today))

    buckets = {"overdue": [], "today": [], "this_week": [], "later": []}
    for row in rows:
        due = row["delivery_date"]
        if due is None or due > week_end:
            buckets["later"].append(row)
        elif due < today:
            buckets["overdue"].append(row)
        elif due == today:
            buckets["today"].append(row)
        else:
            buckets["this_week"].append(row)

    labels = {
        "overdue": "Overdue",
        "today": "Aaj",
        "this_week": "Is hafte",
        "later": "Baad mein",
    }
    return [
        {"key": key, "label": labels[key], "rows": buckets[key]}
        for key in ("overdue", "today", "this_week", "later")
        if buckets[key]
    ]


def balances_by_customer(session: Session) -> dict:
    """Total still owed plus one entry per customer who owes, biggest first."""
    by_customer: dict[str, dict] = {}
    for row in _order_rows(session):
        if row["balance"] <= 0:
            continue
        entry = by_customer.setdefault(
            row["customer"],
            {"customer": row["customer"], "balance": 0.0, "orders": 0},
        )
        entry["balance"] += row["balance"]
        entry["orders"] += 1

    items = sorted(by_customer.values(), key=lambda e: e["balance"], reverse=True)
    total = sum(e["balance"] for e in items)
    return {"total": total, "items": items}


def recent_entries(session: Session, limit: int = 10) -> List[EntryLog]:
    return session.exec(
        select(EntryLog).order_by(EntryLog.created_at.desc()).limit(limit)
    ).all()


def recent_activity(session: Session, limit: int = 12) -> List[dict]:
    """Today's money movements (payments + purchases) for the entries list.

    Each item: {direction, title, subtitle, amount, when}. Built in Python so
    the UI just renders it.
    """
    start, end = _today_bounds()

    payments = session.exec(
        select(Payment).where(
            Payment.created_at >= start, Payment.created_at <= end
        )
    ).all()
    purchases = session.exec(
        select(Purchase).where(
            Purchase.created_at >= start, Purchase.created_at <= end
        )
    ).all()

    orders = {o.id: o for o in session.exec(select(Order)).all()}
    customers = {c.id: c for c in session.exec(select(Customer)).all()}
    products = {p.id: p for p in session.exec(select(Product)).all()}

    feed: List[dict] = []
    for pay in payments:
        title = "Payment"
        order = orders.get(pay.order_id)
        if order:
            customer = customers.get(order.customer_id)
            product = products.get(order.product_id)
            if customer and product:
                title = f"{customer.name} · {product.name}"
            elif customer:
                title = customer.name
        feed.append(
            {
                "direction": pay.direction,
                "title": title,
                "subtitle": _MODE_LABELS.get(pay.mode, pay.mode.title()),
                "amount": pay.amount,
                "when": pay.created_at,
            }
        )
    for pur in purchases:
        feed.append(
            {
                "direction": "out",
                "title": f"{pur.item} · {pur.quantity}",
                "subtitle": "Kaccha maal",
                "amount": pur.amount,
                "when": pur.created_at,
            }
        )

    feed.sort(key=lambda e: e["when"], reverse=True)
    return feed[:limit]
