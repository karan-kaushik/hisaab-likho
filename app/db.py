"""Database engine, startup wiring, and table creation."""

import os
import time

from sqlalchemy.exc import OperationalError
from sqlmodel import Session, SQLModel, create_engine

# Import models so their tables register on SQLModel.metadata before create_all.
from app import models  # noqa: F401

DATABASE_URL = os.environ.get(
    "DATABASE_URL", "postgresql+psycopg://hisaab:hisaab@localhost:5432/hisaab"
)

engine = create_engine(DATABASE_URL, echo=False)


def get_session() -> Session:
    """Return a new session. Use as a context manager."""
    return Session(engine)


def _wait_for_db(retries: int = 30, delay: float = 2.0) -> None:
    """Block until the database accepts connections.

    Compose already gates the app on a healthy db, but this keeps local runs
    (outside Docker) from crashing on a cold database.
    """
    for _ in range(retries):
        try:
            with engine.connect():
                return
        except OperationalError:
            time.sleep(delay)
    # Let the final attempt raise so the failure is visible.
    with engine.connect():
        pass


def init_db() -> None:
    """Create tables and load seed data if the database is empty."""
    _wait_for_db()
    SQLModel.metadata.create_all(engine)

    from app.seed import seed_if_empty

    with Session(engine) as session:
        seed_if_empty(session)
