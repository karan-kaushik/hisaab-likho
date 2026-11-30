"""All home-screen numbers are computed here, in Python.

The LLM never does arithmetic — these functions are the single source of truth
for counts, totals, and balances.
"""

from datetime import timedelta
from typing import List, Optional

from sqlmodel import Session, select

from app.clock import ist_day_bounds, today_ist
from app.models import (
    Customer,
    EntryLog,
    Expense,
    Ingredient,
    Order,
    Payment,
    Product,
    Purchase,
    Recipe,
)

_MODE_LABELS = {
    "upi": "UPI",
    "cash": "Cash",
    "bank": "Bank transfer",
    "card": "Card",
}

_CATEGORY_LABELS = {
    "labor": "Labour",
    "delivery": "Delivery",
    "other": "Other",
}

# Ingredient (Kaccha Maal) categories and their display labels.
INGREDIENT_CATEGORIES = ["dry_fruits", "chocolates", "baked", "packaging"]
INGREDIENT_CATEGORY_LABELS = {
    "dry_fruits": "Dry Fruits",
    "chocolates": "Chocolates",
    "baked": "Baked Items",
    "packaging": "Packaging",
    "other": "Other",
}

# How much of an ingredient's bought stock may remain unused before it's flagged.
LEFTOVER_FLAG_PCT = 15.0


# ---------------------------------------------------------------------------
# Small number/unit helpers (Python owns every conversion — never the LLM).
# ---------------------------------------------------------------------------

def fmt_qty(q) -> str:
    """Trim a float quantity for display: 5.0 -> '5', 0.5 -> '0.5'."""
    q = float(q or 0)
    if abs(q - round(q)) < 1e-9:
        return str(int(round(q)))
    return f"{q:g}"


# Spoken/typed unit -> canonical unit.
_UNIT_ALIASES = {
    "g": "g", "gm": "g", "gms": "g", "gram": "g", "grams": "g", "graam": "g",
    "kg": "kg", "kgs": "kg", "kilo": "kg", "kilos": "kg",
    "kilogram": "kg", "kilograms": "kg",
    "ml": "ml", "l": "l", "ltr": "l", "litre": "l", "litres": "l",
    "liter": "l", "liters": "l",
    "piece": "piece", "pieces": "piece", "pc": "piece", "pcs": "piece",
    "nos": "piece", "no": "piece", "unit": "piece", "adad": "piece", "nag": "piece",
    "dozen": "dozen", "darjan": "dozen",
    "packet": "packet", "packets": "packet", "pkt": "packet", "pack": "packet",
    "box": "box", "boxes": "box", "dabba": "box",
    "meter": "meter", "metre": "meter", "meters": "meter", "metres": "meter",
    "m": "meter", "mtr": "meter",
    "roll": "roll", "rolls": "roll", "sheet": "sheet", "sheets": "sheet",
}

# Canonical unit -> (family, factor to the family's base unit).
_UNIT_BASE = {
    "g": ("mass", 0.001), "kg": ("mass", 1.0),        # base: kg
    "ml": ("vol", 0.001), "l": ("vol", 1.0),          # base: l
    "piece": ("count", 1.0), "dozen": ("count", 12.0),  # base: piece
}


def _canon_unit(unit) -> Optional[str]:
    if not unit:
        return None
    return _UNIT_ALIASES.get(str(unit).strip().lower(), str(unit).strip().lower())


def convert_quantity(qty: float, from_unit, to_unit) -> float:
    """Convert `qty` from one unit to another when they share a family.

    Handles mass (g/kg), volume (ml/l) and count (piece/dozen); e.g. 500 g in
    kg -> 0.5. When the units aren't convertible (or either is missing) the
    quantity is returned unchanged, assumed to already be in the target unit.
    """
    qty = float(qty or 0)
    src = _canon_unit(from_unit)
    dst = _canon_unit(to_unit)
    if src is None or dst is None or src == dst:
        return qty
    a = _UNIT_BASE.get(src)
    b = _UNIT_BASE.get(dst)
    if a and b and a[0] == b[0]:
        return qty * a[1] / b[1]
    return qty


def _today_bounds():
    """Start/end instants for 'today' in India (IST). Timestamps are stored as
    UTC, but 'today' is the Indian business day — so this brackets the IST day."""
    return ist_day_bounds(today_ist())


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
    """Money out = out-payments + purchases + expenses, for today."""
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
    expenses = session.exec(
        select(Expense).where(
            Expense.created_at >= start, Expense.created_at <= end
        )
    ).all()
    return (
        sum(p.amount for p in payments)
        + sum(pu.amount for pu in purchases)
        + sum(ex.amount for ex in expenses)
    )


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


# Unit price and total may disagree by up to this many rupees and still "match"
# (guards against float noise, e.g. 9000 vs 1500 × 6).
_AMOUNT_TOLERANCE = 0.5


def order_amounts(quantity, unit_price, total, advance) -> dict:
    """Reconcile an order's unit price and total — all arithmetic in Python.

    The model fills whichever the user said (``unit_price`` OR ``total``), never
    both computed. Here:
      - only total + quantity  -> unit_price = total / quantity
      - only unit_price        -> total = unit_price × quantity
      - both, and they disagree -> ``status="conflict"`` (the user picks the
        right total on the confirm card)
      - neither                 -> ``status="missing"`` (ask for a price)
    Balance is always total − advance.
    """
    qty = int(quantity or 0)
    adv = float(advance or 0)
    price = float(unit_price) if unit_price not in (None, "") else None
    tot = float(total) if total not in (None, "") else None
    has_price = price is not None and price > 0
    has_total = tot is not None and tot > 0

    status = "ok"
    conflict = None
    resolved_price = price if has_price else None
    resolved_total = tot if has_total else None

    if has_price and has_total:
        implied = price * qty
        if qty > 0 and abs(implied - tot) > _AMOUNT_TOLERANCE:
            # Both were given and they don't match — let the user choose.
            status = "conflict"
            conflict = {
                "unit_price": price,
                "from_unit_price": implied,  # unit price × quantity
                "from_total": tot,           # the stated total
            }
    elif has_total and not has_price:
        resolved_price = (tot / qty) if qty > 0 else None
    elif has_price and not has_total:
        resolved_total = price * qty
    else:
        status = "missing"

    total_val = resolved_total if resolved_total is not None else 0.0
    return {
        "quantity": qty,
        "unit_price": resolved_price,
        "total": resolved_total,
        "advance": adv,
        "balance": total_val - adv,
        "status": status,
        "conflict": conflict,
    }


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
    today = today_ist()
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
    expenses = session.exec(
        select(Expense).where(
            Expense.created_at >= start, Expense.created_at <= end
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
        qty = fmt_qty(pur.quantity)
        qty_label = f"{qty} {pur.unit}" if pur.unit else qty
        feed.append(
            {
                "direction": "out",
                "title": f"{pur.item} · {qty_label}",
                "subtitle": "Kaccha maal",
                "amount": pur.amount,
                "when": pur.created_at,
            }
        )
    for ex in expenses:
        feed.append(
            {
                "direction": "out",
                "title": ex.note or _CATEGORY_LABELS.get(ex.category, "Kharcha"),
                "subtitle": _CATEGORY_LABELS.get(ex.category, "Kharcha"),
                "amount": ex.amount,
                "when": ex.created_at,
            }
        )

    feed.sort(key=lambda e: e["when"], reverse=True)
    return feed[:limit]


# ---------------------------------------------------------------------------
# Season report (Hisaab screen).
#
# Everything here is Python arithmetic over the chosen period: revenue (order
# value), raw-material spend (purchases), the three expense categories, the
# profit, and the three little bar charts. The screen only reads the numbers and
# the already-computed bar widths (`pct`); it never does maths itself.
# ---------------------------------------------------------------------------

# Rolling windows, in days. "Season" is the last 60 days (per the spec); week and
# month are the comparable rolling windows leading up to today.
PERIODS = {
    "week": {"days": 7, "label": "Is hafte"},
    "month": {"days": 30, "label": "Is mahine"},
    "season": {"days": 60, "label": "Season (60 din)"},
}


def _period_bounds(period: str):
    """Start/end datetimes (UTC) for a rolling report window including today."""
    days = PERIODS.get(period, PERIODS["season"])["days"]
    today = today_ist()
    start, _ = ist_day_bounds(today - timedelta(days=days - 1))
    _, end = ist_day_bounds(today)
    return start, end


def _bars(items: List[dict], denom: float) -> List[dict]:
    """Attach a bar width `pct` (0–100) to each item, scaled by `denom`."""
    out = []
    for item in items:
        pct = (item["amount"] / denom * 100) if denom > 0 else 0.0
        out.append({**item, "pct": round(pct, 1)})
    return out


def season_report(session: Session, period: str = "season") -> dict:
    """Profit, cost breakdown, collection split, and money-received split.

    `period` is one of "week" | "month" | "season". All amounts and the bar
    percentages are computed here in Python — the single source of truth.
    """
    if period not in PERIODS:
        period = "season"
    start, end = _period_bounds(period)

    # --- Revenue + collected/pending (from orders made in the period) -------
    orders = session.exec(
        select(Order).where(Order.created_at >= start, Order.created_at <= end)
    ).all()

    paid_by_order: dict[int, float] = {}
    for pay in session.exec(
        select(Payment).where(Payment.direction == "in")
    ).all():
        if pay.order_id is not None:
            paid_by_order[pay.order_id] = (
                paid_by_order.get(pay.order_id, 0.0) + pay.amount
            )

    revenue = 0.0
    collected = 0.0
    for order in orders:
        if order.status == "cancelled":
            continue
        value = order.quantity * order.unit_price
        paid = min(paid_by_order.get(order.id, 0.0), value)  # cap at order value
        revenue += value
        collected += paid
    pending = revenue - collected

    # --- Costs: raw material (purchases) + expenses by category -------------
    material = sum(
        pu.amount
        for pu in session.exec(
            select(Purchase).where(
                Purchase.created_at >= start, Purchase.created_at <= end
            )
        ).all()
    )

    by_category = {"labor": 0.0, "delivery": 0.0, "other": 0.0}
    for ex in session.exec(
        select(Expense).where(
            Expense.created_at >= start, Expense.created_at <= end
        )
    ).all():
        cat = ex.category if ex.category in by_category else "other"
        by_category[cat] += ex.amount

    labor = by_category["labor"]
    delivery = by_category["delivery"]
    other = by_category["other"]

    costs = material + labor + delivery + other
    profit = revenue - costs
    profit_pct = (profit / revenue * 100) if revenue > 0 else 0.0

    # --- Breakdown bars (scaled against the tallest, which is revenue) ------
    breakdown_items = [
        {"key": "revenue", "amount": revenue},
        {"key": "material", "amount": material},
        {"key": "labor", "amount": labor},
        {"key": "delivery", "amount": delivery},
        {"key": "other", "amount": other},
    ]
    breakdown = _bars(breakdown_items, max((i["amount"] for i in breakdown_items), default=0.0))

    # --- Collected vs pending line (split of revenue) ----------------------
    collected_pct = (collected / revenue * 100) if revenue > 0 else 0.0
    pending_pct = (pending / revenue * 100) if revenue > 0 else 0.0

    # --- Money received in the period, split by mode -----------------------
    received = {"cash": 0.0, "upi": 0.0, "bank": 0.0}
    for pay in session.exec(
        select(Payment).where(
            Payment.direction == "in",
            Payment.created_at >= start,
            Payment.created_at <= end,
        )
    ).all():
        mode = pay.mode if pay.mode in received else "bank"  # card -> bank bucket
        received[mode] += pay.amount
    received_total = sum(received.values())
    received_modes = _bars(
        [{"key": k, "amount": received[k]} for k in ("cash", "upi", "bank")],
        received_total,
    )

    return {
        "period": period,
        "period_label": PERIODS[period]["label"],
        "revenue": revenue,
        "material": material,
        "labor": labor,
        "delivery": delivery,
        "other": other,
        "costs": costs,
        "profit": profit,
        "profit_pct": round(profit_pct, 1),
        "breakdown": breakdown,
        "collected": collected,
        "pending": pending,
        "collected_pct": round(collected_pct, 1),
        "pending_pct": round(pending_pct, 1),
        "received_total": received_total,
        "received_modes": received_modes,
    }


# ---------------------------------------------------------------------------
# Kaccha Maal (raw material) — ingredients, recipes, and the stock picture.
#
# `bought` comes from purchases linked to each ingredient; `used` is order
# quantities × recipe quantities; `left` is the difference. All arithmetic in
# Python — the screen only reads these numbers and the pre-computed bar widths.
# ---------------------------------------------------------------------------

def _recipe_qty_map(session: Session) -> dict:
    """(product_id, ingredient_id) -> per-hamper quantity, from the recipe table."""
    return {
        (r.product_id, r.ingredient_id): r.quantity
        for r in session.exec(select(Recipe)).all()
    }


def _product_qty_in_period(session: Session, start, end) -> dict:
    """product_id -> total hampers ordered in the window (cancelled dropped)."""
    totals: dict[int, float] = {}
    for order in session.exec(
        select(Order).where(Order.created_at >= start, Order.created_at <= end)
    ).all():
        if order.status == "cancelled":
            continue
        totals[order.product_id] = totals.get(order.product_id, 0.0) + order.quantity
    return totals


def kacha_maal_report(session: Session, period: str = "season") -> dict:
    """Per-ingredient bought / used / left for the period, plus category spend.

    Everything is Python arithmetic. Each ingredient row carries the bought and
    used quantities, what's left, a progress-bar percentage, and an `over` flag
    when more than LEFTOVER_FLAG_PCT of what was bought is still unused.
    """
    if period not in PERIODS:
        period = "season"
    start, end = _period_bounds(period)

    ingredients = session.exec(
        select(Ingredient).order_by(Ingredient.category, Ingredient.name)
    ).all()

    # Used = order quantities × recipe quantities, summed per ingredient.
    recipe_qty = _recipe_qty_map(session)
    product_qty = _product_qty_in_period(session, start, end)
    used = {ing.id: 0.0 for ing in ingredients}
    for (product_id, ingredient_id), per_hamper in recipe_qty.items():
        hampers = product_qty.get(product_id, 0.0)
        if hampers and ingredient_id in used:
            used[ingredient_id] += hampers * per_hamper

    # Bought = purchases linked to the ingredient, in the period.
    bought_qty = {ing.id: 0.0 for ing in ingredients}
    bought_amt = {ing.id: 0.0 for ing in ingredients}
    for pur in session.exec(
        select(Purchase).where(
            Purchase.created_at >= start, Purchase.created_at <= end
        )
    ).all():
        if pur.ingredient_id in bought_qty:
            bought_qty[pur.ingredient_id] += pur.quantity or 0.0
            bought_amt[pur.ingredient_id] += pur.amount or 0.0

    rows: List[dict] = []
    for ing in ingredients:
        bought = bought_qty[ing.id]
        used_q = used[ing.id]
        left = bought - used_q
        leftover_pct = (left / bought * 100) if bought > 0 else 0.0
        used_pct = (used_q / bought * 100) if bought > 0 else 0.0
        rows.append(
            {
                "id": ing.id,
                "name": ing.name,
                "unit": ing.unit,
                "category": ing.category,
                "latest_cost": ing.latest_unit_cost,
                "bought": bought,
                "used": used_q,
                "left": left,
                "amount": bought_amt[ing.id],
                "leftover_pct": round(leftover_pct, 1),
                "used_pct": round(min(max(used_pct, 0.0), 100.0), 1),
                "left_pct": round(min(max(leftover_pct, 0.0), 100.0), 1),
                "over": bought > 0 and leftover_pct > LEFTOVER_FLAG_PCT,
            }
        )

    total_spend = sum(bought_amt.values())

    # Spend split by category (only categories with spend).
    cat_amount: dict[str, float] = {}
    for ing in ingredients:
        cat_amount[ing.category] = cat_amount.get(ing.category, 0.0) + bought_amt[ing.id]
    cat_items = [
        {
            "key": key,
            "label": INGREDIENT_CATEGORY_LABELS.get(key, key.title()),
            "amount": amount,
        }
        for key, amount in cat_amount.items()
        if amount > 0
    ]
    cat_items.sort(key=lambda c: c["amount"], reverse=True)
    categories = _bars(cat_items, max((c["amount"] for c in cat_items), default=0.0))

    return {
        "period": period,
        "period_label": PERIODS[period]["label"],
        "total_spend": total_spend,
        "categories": categories,
        "rows": rows,
    }


def shopping_list(rows: List[dict], growth: float) -> dict:
    """Next-season shopping list from Kaccha Maal rows at a growth multiplier.

    For each ingredient: needed = used × growth − what's left (never below 0),
    and the estimated cost at the latest unit price. Returns the rows plus the
    grand total — all computed here in Python.
    """
    items: List[dict] = []
    total = 0.0
    for row in rows:
        needed = row["used"] * growth - row["left"]
        if needed < 0:
            needed = 0.0
        cost = needed * row["latest_cost"]
        total += cost
        items.append({**row, "needed": needed, "est_cost": cost})
    return {"growth": growth, "items": items, "total": total}


def most_profitable_hamper(session: Session) -> Optional[dict]:
    """The product with the biggest unit price − recipe cost per hamper.

    Recipe cost = Σ (per-hamper quantity × ingredient latest unit cost). Only
    products that have a recipe are considered. All arithmetic in Python.
    """
    products = {p.id: p for p in session.exec(select(Product)).all()}
    ingredients = {i.id: i for i in session.exec(select(Ingredient)).all()}

    cost_by_product: dict[int, float] = {}
    for recipe in session.exec(select(Recipe)).all():
        ing = ingredients.get(recipe.ingredient_id)
        if ing is None:
            continue
        cost_by_product[recipe.product_id] = (
            cost_by_product.get(recipe.product_id, 0.0)
            + recipe.quantity * ing.latest_unit_cost
        )

    best: Optional[dict] = None
    for product_id, cost in cost_by_product.items():
        product = products.get(product_id)
        if product is None:
            continue
        profit = product.price - cost
        margin_pct = (profit / product.price * 100) if product.price > 0 else 0.0
        row = {
            "product": product.name,
            "price": product.price,
            "cost": cost,
            "profit": profit,
            "margin_pct": round(margin_pct, 1),
        }
        if best is None or profit > best["profit"]:
            best = row
    return best
