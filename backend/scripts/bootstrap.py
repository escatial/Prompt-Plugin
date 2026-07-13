"""
一键初始化脚本：连接数据库、建表、创建管理员
用法（在 backend 目录下执行）：
    DATABASE_URL='mysql+pymysql://prompt_sidebar:anyi19980409@127.0.0.1:3306/prompt_sidebar?charset=utf8mb4' \
    python -m scripts.bootstrap
"""

import argparse
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND_DIR))

DEFAULT_DATABASE_URL = (
    "mysql+pymysql://prompt_sidebar:anyi19980409@127.0.0.1:3306/"
    "prompt_sidebar?charset=utf8mb4"
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="一键建表 + 初始化管理员账号")
    parser.add_argument("--account", default="18419164118", help="管理员账号")
    parser.add_argument("--password", default="anyi19980409", help="管理员密码")
    parser.add_argument("--name", default="管理员", help="管理员姓名")
    return parser.parse_args()


def main() -> None:
    args = parse_args()

    database_url = os.environ.get("DATABASE_URL", DEFAULT_DATABASE_URL)
    print(f"[bootstrap] DATABASE_URL = {database_url}")

    from sqlalchemy import create_engine, text
    from sqlalchemy.orm import sessionmaker

    engine = create_engine(database_url, pool_pre_ping=True)

    print("[bootstrap] 正在测试数据库连接...")
    with engine.connect() as conn:
        conn.execute(text("SELECT 1"))
    print("[bootstrap] 连接数据库成功")

    from app.db.session import Base
    from app.models import User, UserSetting
    from app.core.security import hash_password

    print("[bootstrap] 正在建表（如果表已存在则跳过）...")
    Base.metadata.create_all(bind=engine)
    print("[bootstrap] 建表成功")

    Session = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    with Session() as db:
        existing = db.query(User).filter(User.email == args.account).first()
        if existing:
            existing.password_hash = hash_password(args.password)
            existing.name = args.name
            existing.role = "admin"
            existing.status = "active"
            existing.updated_at = datetime.now(timezone.utc)
            db.commit()
            print(f"[bootstrap] 已更新管理员账号：{args.account}")
        else:
            user = User(
                email=args.account,
                name=args.name,
                password_hash=hash_password(args.password),
                role="admin",
                status="active",
                approved_at=datetime.now(timezone.utc),
            )
            db.add(user)
            db.commit()
            db.refresh(user)
            db.add(UserSetting(user_id=user.id))
            db.commit()
            print(f"[bootstrap] 已创建管理员账号：{args.account}")

    print("[bootstrap] 全部完成")


if __name__ == "__main__":
    main()