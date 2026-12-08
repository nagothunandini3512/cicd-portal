import os
from pathlib import Path
from cryptography.fernet import Fernet
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

os.environ.setdefault("SECRET_ENCRYPTION_KEY", Fernet.generate_key().decode("ascii"))
os.environ.setdefault("JWT_SECRET_KEY", "test-only-signing-secret-0123456789abcdef0123456789abcdef")
os.environ.setdefault("PUBLIC_BASE_URL", "https://cicd.test.example.com")
os.environ.setdefault("COOKIE_SECURE", "false")

from app.database import Base, get_db  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture()
def db_session(tmp_path: Path):
    db_file = tmp_path / "test_saas.db"
    engine = create_engine(
        f"sqlite:///{db_file}",
        connect_args={"check_same_thread": False},
    )
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)
    session = TestingSessionLocal()
    try:
        yield session, TestingSessionLocal
    finally:
        session.close()
        Base.metadata.drop_all(bind=engine)


@pytest.fixture()
def client(db_session):
    session, _ = db_session

    def _override_get_db():
        try:
            yield session
        finally:
            pass

    app.dependency_overrides[get_db] = _override_get_db
    with TestClient(app) as tc:
        yield tc
    app.dependency_overrides.clear()
