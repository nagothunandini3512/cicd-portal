from datetime import datetime
from typing import Optional
from pydantic import BaseModel, EmailStr, Field, field_validator


class RegisterRequest(BaseModel):
    full_name: str = Field(min_length=2, max_length=150)
    organization: str = Field(min_length=2, max_length=150)
    email: EmailStr
    username: str = Field(min_length=3, max_length=80, pattern=r"^[a-zA-Z0-9_.-]+$")
    password: str = Field(min_length=8, max_length=128)
    confirm_password: str = Field(min_length=8, max_length=128)

    @field_validator("confirm_password")
    @classmethod
    def passwords_match(cls, v: str, info):
        if "password" in info.data and v != info.data["password"]:
            raise ValueError("Password and confirm password do not match.")
        return v


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=150)
    password: str = Field(min_length=1, max_length=128)


class UserSummary(BaseModel):
    id: str
    username: str
    email: str
    full_name: str
    organization: str
    role: str
    created_at: datetime


class SubscriptionSummary(BaseModel):
    id: str
    plan: str
    status: str
    namespace: str
    created_at: datetime
    activated_at: Optional[datetime] = None
    latest_task_id: Optional[str] = None
    latest_task_status: Optional[str] = None
    latest_task_error: Optional[str] = None


class AuthResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    expires_at: datetime
    user: UserSummary
    subscription: Optional[SubscriptionSummary] = None
    redirect_to: str


class MeResponse(BaseModel):
    user: UserSummary
    subscription: Optional[SubscriptionSummary] = None
    redirect_to: str
