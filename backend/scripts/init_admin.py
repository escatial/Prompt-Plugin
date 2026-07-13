"""
初始化管理员账号脚本
用法（在 backend 目录下执行）：
    python -m scripts.init_admin --account 18419164118 --password anyi19980409 --name 管理员
"""

import argparse
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

# 把 backend 目录加入模块路径
BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))


def load_env_file(env_path: Path) -> None:
    """手动读取 .env 文件，注入到 os.environ（仅覆盖未设置的变量）"""
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            continue
        key, _, value = line.partition("=")
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        # 仅在当前进程未设置时才用 .env 的值
        os.environ.setdefault(key, value)


# 在 import 任何 app 模块之前，先加载 .env
load_env_file(BACKEND_DIR / ".env")

from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.orm import sessionmaker  # noqa: E402

from app.core.security import hash_password  # noqa: E402


def init_admin(account: str, password: str, name: str) -> None:
    # 强制使用 os.environ 里的 DATABASE_URL，自己建 engine，
    # 不依赖 pydantic 的相对路径 .env 加载。
    database_url = os.environ.get(
        "DATABASE_URL",
        "mysql+pymysql://root:password@127.0.0.1:3306/prompt_sidebar?charset=utf8mb4",
    )
    print(f"[init_admin] 使用数据库：{database_url.split('@')[-1]}")
    engine = create_engine(database_url, pool_pre_ping=True)
    Session = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    # 这里直接 import 模型，避免 import app.db.session 时跑 pydantic 配置
    from app.models import User, UserSetting  # noqa: E402

    # 第一次启动时建表
    from app.db.session import Base  # noqa: E402
    Base.metadata.create_all(bind=engine)

    with Session() as db:
        existing = db.query(User).filter(User.email == account).first()
        if existing:
            existing.password_hash = hash_password(password)
            existing.name = name
            existing.role = "admin"
            existing.status = "active"
            existing.updated_at = datetime.now(timezone.utc)
            db.commit()
            print(f"已更新管理员账号：{account}")
            return

        user = User(
            email=account,
            name=name,
            password_hash=hash_password(password),
            role="admin",
            status="active",
            approved_at=datetime.now(timezone.utc),
        )
        db.add(user)
        db.commit()
        db.refresh(user)

        db.add(UserSetting(user_id=user.id))
        db.commit()
        print(f"已创建管理员账号：{account}")


def main() -> None:
    parser = argparse.ArgumentParser(description="初始化或重置管理员账号")
    parser.add_argument("--account", required=True, help="管理员账号")
    parser.add_argument("--password", required=True, help="管理员密码")
    parser.add_argument("--name", default="管理员", help="管理员姓名")
    args = parser.parse_args()

    init_admin(args.account, args.password, args.name)


if __name__ == "__main__":
    main()