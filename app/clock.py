"""India time (IST) — the single clock the whole app reasons and displays in.

The business runs in India, so "today", the overdue / this-week grouping, the
report windows, and every time shown on screen are all in **Asia/Kolkata**.

Timestamps are still *stored* as timezone-aware UTC (a true instant); this module
is what turns "now" into an IST calendar day and brackets that day as instants,
and what display code uses to show a stored UTC time in IST.

IST is a fixed +05:30 offset with no daylight saving, so we define it directly —
no OS timezone database needed, correct even outside Docker. (`docker-compose`
also sets ``TZ=Asia/Kolkata`` so the container OS and Postgres session agree.)
"""

from datetime import date, datetime, time, timedelta, timezone

# Asia/Kolkata — fixed +05:30, no DST.
IST = timezone(timedelta(hours=5, minutes=30), "IST")


def now_ist() -> datetime:
    """The current instant, as an IST-aware datetime."""
    return datetime.now(IST)


def today_ist() -> date:
    """Today's calendar date in India."""
    return now_ist().date()


def ist_day_bounds(d: date) -> tuple[datetime, datetime]:
    """Start/end instants (IST-aware) that bracket the whole IST day `d`.

    Returned tz-aware so comparisons against UTC-stored timestamps compare the
    same instants — the DB session timezone cancels out either way.
    """
    start = datetime.combine(d, time.min, tzinfo=IST)
    end = datetime.combine(d, time.max, tzinfo=IST)
    return start, end


def to_ist(dt: datetime) -> datetime:
    """Convert any datetime to IST for display. Naive input is assumed UTC."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(IST)
