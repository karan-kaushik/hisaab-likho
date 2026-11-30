"""Seed data, loaded once on an empty database.

5 customers, 2 hamper products, and a spread of orders whose delivery dates are
set *relative to now* — some overdue, some due today, some later this week, and
some already delivered — so the Orders, Pending, and Payments screens all have
something real to show on first run. Payments, purchases, and entry-log rows
round out the home screen.
"""

from datetime import datetime, time, timedelta

from sqlmodel import Session, select

from app.clock import IST, today_ist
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


def _day(offset: int) -> datetime:
    """Midnight IST, `offset` days from today in India (negative = past).

    Anchored to the IST calendar so the seeded orders land in the same day
    buckets the overdue / today / this-week grouping uses."""
    today = today_ist()
    return datetime.combine(today + timedelta(days=offset), time.min, tzinfo=IST)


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

    # --- Ingredients (Kaccha Maal), 8 across 4 categories ---------------
    # latest_unit_cost is per the ingredient's own unit; recipe + purchase
    # quantities below are all in these units.
    kaju = Ingredient(name="Kaju", unit="kg", category="dry_fruits", latest_unit_cost=900.0)
    badam = Ingredient(name="Badam", unit="kg", category="dry_fruits", latest_unit_cost=800.0)
    dark_choc = Ingredient(name="Dark Chocolate", unit="kg", category="chocolates", latest_unit_cost=600.0)
    choc_bar = Ingredient(name="Chocolate Bar", unit="piece", category="chocolates", latest_unit_cost=40.0)
    cookies = Ingredient(name="Cookies", unit="packet", category="baked", latest_unit_cost=120.0)
    dry_cake = Ingredient(name="Dry Cake", unit="piece", category="baked", latest_unit_cost=150.0)
    gift_box = Ingredient(name="Gift Box", unit="piece", category="packaging", latest_unit_cost=50.0)
    ribbon = Ingredient(name="Ribbon", unit="meter", category="packaging", latest_unit_cost=10.0)
    session.add_all(
        [kaju, badam, dark_choc, choc_bar, cookies, dry_cake, gift_box, ribbon]
    )
    session.commit()

    # --- Recipes (per single hamper, in each ingredient's unit) ----------
    # Diwali Delight uses all 8 ingredients; the Dry Fruits Box is simpler.
    session.add_all(
        [
            # Diwali Delight Hamper
            Recipe(product_id=diwali.id, ingredient_id=kaju.id, quantity=0.2),
            Recipe(product_id=diwali.id, ingredient_id=badam.id, quantity=0.2),
            Recipe(product_id=diwali.id, ingredient_id=dark_choc.id, quantity=0.15),
            Recipe(product_id=diwali.id, ingredient_id=choc_bar.id, quantity=2),
            Recipe(product_id=diwali.id, ingredient_id=cookies.id, quantity=1),
            Recipe(product_id=diwali.id, ingredient_id=dry_cake.id, quantity=1),
            Recipe(product_id=diwali.id, ingredient_id=gift_box.id, quantity=1),
            Recipe(product_id=diwali.id, ingredient_id=ribbon.id, quantity=1),
            # Festive Dry Fruits Box
            Recipe(product_id=dryfruit.id, ingredient_id=kaju.id, quantity=0.3),
            Recipe(product_id=dryfruit.id, ingredient_id=badam.id, quantity=0.2),
            Recipe(product_id=dryfruit.id, ingredient_id=gift_box.id, quantity=1),
            Recipe(product_id=dryfruit.id, ingredient_id=ribbon.id, quantity=1),
        ]
    )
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

    # --- Purchases (money out, raw material / Kaccha Maal) --------------
    # Each buys one ingredient; quantities sit a little above what the seeded
    # orders use (see recipes above), so the Kaccha Maal screen shows real
    # bought/used/left — a few deliberately over-bought (>15% left) to flag.
    session.add_all(
        [
            Purchase(item=kaju.name, ingredient_id=kaju.id,
                     quantity=5, unit="kg", amount=4500.0),
            Purchase(item=badam.name, ingredient_id=badam.id,
                     quantity=4, unit="kg", amount=3200.0, created_at=_day(-3)),
            Purchase(item=dark_choc.name, ingredient_id=dark_choc.id,
                     quantity=1.5, unit="kg", amount=900.0),  # over-bought (~30% left)
            Purchase(item=choc_bar.name, ingredient_id=choc_bar.id,
                     quantity=15, unit="piece", amount=600.0, created_at=_day(-7)),
            Purchase(item=cookies.name, ingredient_id=cookies.id,
                     quantity=10, unit="packet", amount=1200.0, created_at=_day(-5)),  # ~30% left
            Purchase(item=dry_cake.name, ingredient_id=dry_cake.id,
                     quantity=8, unit="piece", amount=1200.0, created_at=_day(-10)),
            Purchase(item=gift_box.name, ingredient_id=gift_box.id,
                     quantity=20, unit="piece", amount=1000.0, created_at=_day(-2)),
            Purchase(item=ribbon.name, ingredient_id=ribbon.id,
                     quantity=25, unit="meter", amount=250.0, created_at=_day(-9)),  # ~28% left
        ]
    )

    # --- Expenses (labour + delivery, spread across the season) ----------
    # Backdated so the Hisaab report's week / month / season windows each show a
    # different total. Labour = helpers paid; delivery = courier / petrol.
    session.add_all(
        [
            Expense(amount=500.0, category="labor", mode="cash",
                    note="Helper", created_at=_day(-1)),
            Expense(amount=500.0, category="labor", mode="cash",
                    note="Helper", created_at=_day(-6)),
            Expense(amount=800.0, category="labor", mode="upi",
                    note="Packing help", created_at=_day(-18)),
            Expense(amount=600.0, category="labor", mode="cash",
                    note="Helper", created_at=_day(-40)),
            Expense(amount=200.0, category="delivery", mode="cash",
                    note="Courier", created_at=_day(-2)),
            Expense(amount=300.0, category="delivery", mode="upi",
                    note="Petrol", created_at=_day(-9)),
            Expense(amount=250.0, category="delivery", mode="cash",
                    note="Tempo bhada", created_at=_day(-45)),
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
