from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.orm import Session

from app.config import get_settings
from app.database import get_db
from app.models.user import User
from app.rate_limit import limiter
from app.schemas.auth import AuthResponse, LoginRequest, MeResponse, RegisterRequest
from app.security import get_current_user, revoke_jti
from app.services.auth_service import (
    authenticate_user,
    ensure_configured_admin,
    get_me_payload,
    register_customer,
)

router = APIRouter(prefix="/api/auth", tags=["Authentication"])
settings = get_settings()


def _set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        key=settings.SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        secure=settings.COOKIE_SECURE,
        samesite="lax",
        max_age=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        path="/",
    )


@router.post("/register", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
@limiter.limit("10/minute")
def register(request: Request, req: RegisterRequest, response: Response, db: Session = Depends(get_db)):
    auth_resp = register_customer(db, req)
    _set_session_cookie(response, auth_resp.access_token)
    return auth_resp


@router.post("/login", response_model=AuthResponse)
@limiter.limit("15/minute")
def login(request: Request, req: LoginRequest, response: Response, db: Session = Depends(get_db)):
    ensure_configured_admin(db)
    auth_resp = authenticate_user(db, req.username, req.password)
    _set_session_cookie(response, auth_resp.access_token)
    return auth_resp


@router.post("/logout", status_code=status.HTTP_200_OK)
def logout(request: Request, response: Response, current_user: User = Depends(get_current_user)):
    payload = getattr(request.state, "token_payload", {}) or {}
    jti = payload.get("jti")
    exp = payload.get("exp")
    if jti:
        revoke_jti(jti, exp)
    response.delete_cookie(key=settings.SESSION_COOKIE_NAME, path="/")
    return {"status": "logged_out", "username": current_user.username}


@router.get("/me", response_model=MeResponse)
def me(current_user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return get_me_payload(db, current_user)
