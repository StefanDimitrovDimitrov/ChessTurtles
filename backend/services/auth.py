"""Password hashing + the current-user dependency."""
from typing import Annotated

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from fastapi import Depends, HTTPException, Request, status

from backend.db.session import SessionDep
from backend.db.models import User

_hasher = PasswordHasher()   # Argon2id with sensible defaults
MIN_PASSWORD_LENGTH = 8


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _hasher.verify(password_hash, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def get_current_user(request: Request, session: SessionDep) -> User:
    user_id = request.session.get("user_id")
    user = session.get(User, user_id) if user_id else None
    if user is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Not logged in")
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]


def user_out(user: User) -> dict:
    return {
        "id": user.id,
        "username": user.username,
        "player_username": user.player_username,
        "is_admin": user.is_admin,
    }