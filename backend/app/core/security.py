from datetime import datetime, timedelta, timezone
from uuid import uuid4

import bcrypt
from jose import JWTError, jwt

from app.core.config import get_settings

# bcrypt 算法硬性限制：单次哈希最多处理 72 字节
BCRYPT_MAX_BYTES = 72


def _to_bytes(password: str) -> bytes:
    """将密码编码为字节，截断到 72 字节（bcrypt 算法硬性限制）。"""
    return password.encode("utf-8")[:BCRYPT_MAX_BYTES]


def _validate_password_length(password: str) -> None:
    """检查密码是否超出 bcrypt 限制。超出则抛 ValueError。"""
    byte_length = len(password.encode("utf-8"))
    if byte_length > BCRYPT_MAX_BYTES:
        raise ValueError(
            f"密码超出 bcrypt 限制（{byte_length} > {BCRYPT_MAX_BYTES} 字节），"
            "请使用不超过 72 字节的密码"
        )


def hash_password(password: str) -> str:
    """使用 bcrypt 哈希密码。

    Raises:
        ValueError: 当密码字节长度超过 72 时。
    """
    _validate_password_length(password)
    salt = bcrypt.gensalt(rounds=12)
    hashed = bcrypt.hashpw(_to_bytes(password), salt)
    return hashed.decode("utf-8")


def verify_password(password: str, password_hash: str) -> bool:
    """验证密码。兼容 bcrypt 原生格式与 passlib 生成的格式。

    当密码超过 72 字节时，仍然只校验前 72 字节以兼容老账号。
    """
    try:
        return bcrypt.checkpw(_to_bytes(password), password_hash.encode("utf-8"))
    except (ValueError, TypeError):
        return False


def create_access_token(user_id: str, role: str) -> str:
    settings = get_settings()
    expire_at = datetime.now(timezone.utc) + timedelta(minutes=settings.jwt_expire_minutes)
    payload = {
        "sub": user_id,
        "role": role,
        "exp": expire_at,
        "jti": str(uuid4()),
    }
    return jwt.encode(payload, settings.jwt_secret_key, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> dict:
    settings = get_settings()
    return jwt.decode(token, settings.jwt_secret_key, algorithms=[settings.jwt_algorithm])


def is_jwt_error(error: Exception) -> bool:
    return isinstance(error, JWTError)