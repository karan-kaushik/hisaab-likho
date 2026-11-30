"""Seed data, loaded once on an empty database.

5 customers, 2 hamper products, and a spread of orders whose delivery dates are
set *relative to now* — some overdue, some due today, some later this week, and
some already delivered — so the Orders, Pending, and Payments screens all have
something real to show on first run. Payments, purchases, and entry-log rows
round out the home screen.
"""

from datetime import datetime, time, timedelta, timezone

from sqlmodel import Session, select

from app.models import Customer, EntryLog, Order, Payment, Product, Purchase


def _day(offset: int) -> datetime:
    """Midnight UTC, `offset` days from today (negative = past)."""
    today = datetime.now(timezone.utc).date()
    return datetime.combine(today + timedelta(days=offset), time.min, tzinfo=timezone.utc)


def seed_if_empty(session: Session) -> None:
    # If there is already a customer, assume the database is seeded.
    if session.exec(select(Customer)).first():
        return

    # --- Customers -------------------------------------------------------
    priya = Customer(name="Priya Sharma", phone="9820000001")
    aarav = Customer(name="Aarav Patel", phone="9820000002")
    sneha = Customer(name="Sneha Deshmukh", phone="9820000003")
    rahul = Customer(name="Rahul Verma", phone="9820000004")
    meera = Customer(name="Meera Joshi", phone="9820000005")
    session.add_all([priya, aarav, sneha, rahul, meera])
    session.commit()

    # --- Products (2 hampers) -------------------------------------------
    diwali = Product(name="Diwali Delight Hamper", price=1500.0)
    dryfruit = Product(name="Festive Dry Fruits Box", price=900.0)
    session.add_all([diwali, dryfruit])
    session.commit()

    # --- Orders ----------------------------------------------------------
    # delivery_date is relative to now so the groupings always make sense;
    # created_at is backdated so "Aaj ke orders" on home counts only today's.
    orders = [
        # Overdue (delivery date already passed, still to make).
        Order(
            customer_id=priya.id, product_id=diwali.id, quantity=2, unit_price=1500.0,
            customizations={"add": ["gold wrapping"], "remove": []},
            status="pending", delivery_date=_day(-2), created_at=_day(-5),
        ),
        Order(
            customer_id=rahul.id, product_id=dryfruit.id, quantity=5, unit_price=900.0,
            customizations={"add": ["corporate card"], "remove": []},
            status="pending", delivery_date=_day(-1), created_at=_day(-4),
        ),
        # Due today.
        Order(
            customer_id=sneha.id, product_id=diwali.id, quantity=1, unit_price=1500.0,
            status="pending", delivery_date=_day(0), created_at=_day(0),
        ),
        Order(
            customer_id=meera.id, product_id=dryfruit.id, quantity=2, unit_price=900.0,
            customizations={"add": ["gift note"], "remove": ["cashew"]},
            status="pending", delivery_date=_day(0), created_at=_day(0),
        ),
        # Later this week.
        Order(
            customer_id=aarav.id, product_id=diwali.id, quantity=3, unit_price=1500.0,
            customizations={"add": ["dark chocolate"], "remove": []},
            status="pending", delivery_date=_day(2), created_at=_day(-1),
        ),
        Order(
            customer_id=priya.id, product_id=dryfruit.id, quantity=1, unit_price=900.0,
            status="pending", delivery_date=_day(4), created_at=_day(-1),
        ),
        # Already delivered (completed).
        Order(
            customer_id=aarav.id, product_id=dryfruit.id, quantity=3, unit_price=900.0,
            status="completed", delivery_date=_day(-5), created_at=_day(-8),
        ),
        Order(
            customer_id=rahul.id, product_id=diwali.id, quantity=1, unit_price=1500.0,
            status="completed", delivery_date=_day(-10), created_at=_day(-13),
        ),
    ]
    session.add_all(orders)
    session.commit()
    (o_priya1, o_rahul1, o_sneha, o_meera,
     o_aarav1, o_priya2, o_aarav_done, o_rahul_done) = orders

    # --- Payments (money in, linked to orders) --------------------------
    # Advances for older orders are backdated; today's advance stays today so
    # the home "Paise aaye" reflects real movement. Delivered orders are fully
    # paid, which shows as "Pura paid" on the Orders screen.
    session.add_all(
        [
            Payment(order_id=o_priya1.id, direction="in", amount=1000.0, mode="upi",
                    created_at=_day(-5)),
            Payment(order_id=o_sneha.id, direction="in", amount=500.0, mode="cash"),
            Payment(order_id=o_aarav1.id, direction="in", amount=2000.0, mode="upi",
                    created_at=_day(-1)),
            Payment(order_id=o_aarav_done.id, direction="in", amount=2700.0, mode="cash",
                    created_at=_day(-5)),
            Payment(order_id=o_rahul_done.id, direction="in", amount=1500.0, mode="upi",
                    created_at=_day(-10)),
        ]
    )

    # --- Purchases (money out, stock & supplies) ------------------------
    session.add_all(
        [
            Purchase(item="Dry fruits stock", quantity=1, amount=3000.0),
            Purchase(item="Gift boxes & wrapping", quantity=1, amount=1200.0),
            Purchase(item="Ribbons", quantity=1, amount=400.0, created_at=_day(-3)),
        ]
    )

    # --- Entry log (sample voice entries) -------------------------------
    session.add_all(
        [
            EntryLog(
                transcript="Priya ko do Diwali hamper bhej do, gold wrapping ke saath",
                extracted={"type": "order", "customer": "Priya Sharma", "qty": 2},
                model="seed-data",
            ),
            EntryLog(
                transcript="Sneha se 500 cash mila",
                extracted={"type": "payment", "direction": "in", "amount": 500},
                model="seed-data",
            ),
            EntryLog(
                transcript="Dry fruits ka stock 3000 ka kharida",
                extracted={"type": "purchase", "item": "dry fruits", "amount": 3000},
                model="seed-data",
            ),
        ]
    )

    session.commit()
