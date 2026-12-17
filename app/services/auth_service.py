import os
import threading
import time

from sqlalchemy import func

from app.db.models import User
from app.services.security_service import create_signed_token, hash_password, verify_password, verify_signed_token

VALID_ROLES = {"admin", "analyst", "doctor", "patient", "receptionist"}

MAX_FAILED_LOGINS = int(os.getenv("MAX_FAILED_LOGINS", "5"))
FAILED_LOGIN_WINDOW_SECONDS = int(os.getenv("FAILED_LOGIN_WINDOW_SECONDS", "900"))
LOGIN_LOCKOUT_SECONDS = int(os.getenv("LOGIN_LOCKOUT_SECONDS", "900"))

_failed_logins = {}
_locked_until = {}
_login_lock = threading.Lock()


def public_registration_enabled() -> bool:
    return os.getenv("ALLOW_PUBLIC_REGISTRATION", "false").lower() == "true"


def needs_setup(db) -> bool:
    return db.query(User).first() is None


def register_user(db, name: str, email: str, password: str, role: str = "patient", allow_staff_roles: bool = False):
    normalized_role = role.strip().lower()
    if normalized_role not in VALID_ROLES:
        return {"error": "Invalid role"}

    has_users = db.query(User).first() is not None
    if has_users and normalized_role != "patient" and not allow_staff_roles:
        return {"error": "Staff users must be created by an admin"}

    normalized_email = email.strip().lower()
    existing_user = db.query(User).filter(func.lower(User.email) == normalized_email).first()
    if existing_user:
        return {"error": "User already exists"}

    user = User(
        name=name.strip(),
        email=normalized_email,
        role=normalized_role,
        password_hash=hash_password(password),
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return _auth_response(user)


def _lockout_remaining(email: str) -> int:
    until = _locked_until.get(email)
    if not until:
        return 0
    remaining = int(until - time.time())
    if remaining <= 0:
        _locked_until.pop(email, None)
        return 0
    return remaining


def _record_failure(email: str):
    now = time.time()
    attempts = [t for t in _failed_logins.get(email, []) if now - t < FAILED_LOGIN_WINDOW_SECONDS]
    attempts.append(now)
    _failed_logins[email] = attempts
    if len(attempts) >= MAX_FAILED_LOGINS:
        _locked_until[email] = now + LOGIN_LOCKOUT_SECONDS
        _failed_logins.pop(email, None)


def authenticate_user(db, email: str, password: str):
    normalized_email = email.strip().lower()
    with _login_lock:
        remaining = _lockout_remaining(normalized_email)
        if remaining:
            return {
                "error": f"Too many failed sign-in attempts. Try again in {max(1, remaining // 60)} minute(s).",
                "locked": True,
                "retry_after": remaining,
            }

    user = db.query(User).filter(func.lower(User.email) == normalized_email).first()
    if not user or not verify_password(password, user.password_hash or ""):
        with _login_lock:
            _record_failure(normalized_email)
        return {"error": "Invalid email or password"}

    if not user.is_active:
        return {"error": "This account has been disabled. Contact an administrator."}

    with _login_lock:
        _failed_logins.pop(normalized_email, None)
    return _auth_response(user)


def get_user_from_token(db, token: str):
    payload = verify_signed_token(token)
    if not payload or payload.get("type") != "auth":
        return None
    return db.query(User).filter(User.id == payload.get("sub"), User.is_active == True).first()


def serialize_user(user):
    return {
        "id": user.id,
        "name": user.name,
        "email": user.email,
        "role": user.role,
        "is_active": bool(user.is_active),
        "created_at": user.created_at.isoformat() if user.created_at else None,
    }


def list_users(db):
    return [serialize_user(user) for user in db.query(User).order_by(User.created_at.asc(), User.id.asc()).all()]


def update_user(db, actor, user_id: int, role: str = None, is_active: bool = None):
    user = db.query(User).filter(User.id == user_id).first()
    if not user:
        return {"error": "User not found", "status": 404}

    if user.id == actor.id and (is_active is False or (role is not None and role != user.role)):
        return {"error": "You cannot disable your own account or change your own role", "status": 400}

    if role is not None:
        normalized_role = role.strip().lower()
        if normalized_role not in VALID_ROLES:
            return {"error": "Invalid role", "status": 400}
        user.role = normalized_role

    if is_active is not None:
        user.is_active = is_active

    _ensure_active_admin_remains(db, user)
    db.commit()
    db.refresh(user)
    return serialize_user(user)


def _ensure_active_admin_remains(db, changed_user):
    # Guard against locking everyone out: at least one active admin must remain.
    active_admins = db.query(User).filter(User.role == "admin", User.is_active == True).count()
    if active_admins == 0:
        db.rollback()
        raise ValueError("At least one active admin is required")


def _auth_response(user):
    token = create_signed_token({
        "type": "auth",
        "sub": user.id,
        "email": user.email,
        "role": user.role,
    })
    return {
        "access_token": token,
        "token_type": "bearer",
        "user": {
            "id": user.id,
            "name": user.name,
            "email": user.email,
            "role": user.role,
        },
    }
