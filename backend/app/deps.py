from collections.abc import Generator

from fastapi import Depends, Header, HTTPException, status
from sqlalchemy.orm import Session

from app.core.security import decode_access_token, is_jwt_error
from app.db.session import get_db
from app.models import User


def get_database() -> Generator[Session, None, None]:
    yield from get_db()


def get_token(authorization: str | None = Header(default=None)) -> str:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="未登录")
    return authorization.replace("Bearer ", "", 1).strip()


def get_current_user(
    token: str = Depends(get_token),
    db: Session = Depends(get_database),
) -> User:
    try:
        payload = decode_access_token(token)
    except Exception as error:
        if is_jwt_error(error):
            raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="登录状态无效") from error
        raise

    user = db.get(User, payload.get("sub"))
    if not user or user.status != "active":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="用户不存在或已禁用")
    return user


def get_admin_user(current_user: User = Depends(get_current_user)) -> User:
    if current_user.role != "admin":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="需要管理员权限")
    return current_user
