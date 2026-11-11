import json
from datetime import datetime, timezone

from fastapi import Depends, FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import create_access_token, hash_password, verify_password
from app.db.session import Base, engine
from app.deps import get_admin_user, get_current_user, get_database
from app.models import Prompt, PromptTrash, User, UserRequest, UserSetting
from app.schemas import (
    BootstrapResponse,
    LoginPayload,
    PromptPayload,
    PromptResponse,
    RegisterPayload,
    RequestAccessPayload,
    RestoreTrashPayload,
    ReviewRequestPayload,
    SettingsSchema,
    SyncPromptsPayload,
    TokenResponse,
    TrashEntryResponse,
    UpdateUserPayload,
    UserBase,
    UserRequestBase,
)

settings = get_settings()
app = FastAPI(title=settings.app_name)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins or ["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def serialize_prompt(prompt: Prompt) -> PromptResponse:
    tags = [tag for tag in prompt.tags.split(",") if tag]
    return PromptResponse(
        id=prompt.id,
        title=prompt.title,
        content=prompt.content,
        category=prompt.category,
        tags=tags,
        isFavorite=prompt.is_favorite,
        createdAt=prompt.created_at,
        updatedAt=prompt.updated_at,
    )


def serialize_trash(entry: PromptTrash) -> TrashEntryResponse:
    tags = [tag for tag in entry.tags.split(",") if tag]
    return TrashEntryResponse(
        id=entry.id,
        promptId=entry.prompt_id,
        title=entry.title,
        content=entry.content,
        category=entry.category,
        tags=tags,
        isFavorite=entry.is_favorite,
        createdAt=entry.prompt_created_at,
        updatedAt=entry.prompt_updated_at,
        deleteReason=entry.delete_reason,
        deletedAt=entry.deleted_at,
    )


def ensure_user_settings(db: Session, user_id: str) -> UserSetting:
    statement = select(UserSetting).where(UserSetting.user_id == user_id)
    user_settings = db.scalar(statement)
    if user_settings:
        return user_settings

    user_settings = UserSetting(user_id=user_id)
    db.add(user_settings)
    db.commit()
    db.refresh(user_settings)
    return user_settings


def serialize_settings(user_settings: UserSetting) -> SettingsSchema:
    try:
        blacklist_data = json.loads(user_settings.blacklist or "[]")
    except (json.JSONDecodeError, TypeError):
        blacklist_data = []
    blacklist = [item for item in blacklist_data if isinstance(item, str)] if isinstance(blacklist_data, list) else []
    return SettingsSchema(
        theme=user_settings.theme,
        sidebarBehavior=user_settings.sidebar_behavior,
        hotkey={
            "key": user_settings.hotkey_key,
            "altKey": user_settings.hotkey_alt,
            "ctrlKey": user_settings.hotkey_ctrl,
            "shiftKey": user_settings.hotkey_shift,
            "metaKey": user_settings.hotkey_meta,
        },
        blacklist=blacklist,
        enableFloatingBall=user_settings.enable_floating_ball,
        enableSync=user_settings.enable_sync,
    )


def get_user_prompts(db: Session, user_id: str) -> list[Prompt]:
    statement = select(Prompt).where(Prompt.user_id == user_id).order_by(Prompt.created_at.desc())
    return list(db.scalars(statement).all())


@app.on_event("startup")
def on_startup() -> None:
    Base.metadata.create_all(bind=engine)


@app.get("/health")
@app.get("/api/health")
def health_check():
    return {"status": "ok", "app": settings.app_name}


@app.post("/api/auth/bootstrap-admin", response_model=TokenResponse)
def bootstrap_admin(payload: RegisterPayload, db: Session = Depends(get_database)):
    admin_count = db.query(User).filter(User.role == "admin").count()
    if admin_count > 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="管理员已初始化")

    existing = db.scalar(select(User).where(User.email == payload.email))
    if existing:
        # 关键修复：不应该强制把现有用户改成 admin。
        # 如果同名 email 的用户存在但不是 admin，让他重新走申请流程。
        if existing.role != "admin":
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="该邮箱已注册但不是管理员，请联系管理员重置",
            )
        existing.name = payload.name
        existing.password_hash = hash_password(payload.password)
        existing.updated_at = datetime.now(timezone.utc)
        db.commit()
        ensure_user_settings(db, existing.id)
        return TokenResponse(access_token=create_access_token(existing.id, existing.role))

    user = User(
        email=payload.email,
        name=payload.name,
        password_hash=hash_password(payload.password),
        role="admin",
        status="active",
        approved_at=datetime.now(timezone.utc),
    )
    db.add(user)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="邮箱已存在",
        )
    db.refresh(user)
    ensure_user_settings(db, user.id)
    return TokenResponse(access_token=create_access_token(user.id, user.role))


@app.post("/api/auth/register")
def register(payload: RegisterPayload, db: Session = Depends(get_database)):
    existing_user = db.scalar(select(User).where(User.email == payload.email))
    if existing_user:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="邮箱已存在")

    existing_request = db.scalar(select(UserRequest).where(UserRequest.email == payload.email))
    if existing_request and existing_request.status == "pending":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="已有待审批申请")

    if existing_request:
        db.delete(existing_request)
        db.commit()

    user_request = UserRequest(
        email=payload.email,
        name=payload.name,
        reason=payload.reason,
        password_hash=hash_password(payload.password),
        status="pending",
    )
    db.add(user_request)
    db.commit()
    return {"message": "注册申请已提交，等待管理员审批"}


@app.post("/api/auth/request-access")
def request_access(payload: RequestAccessPayload, db: Session = Depends(get_database)):
    existing_user = db.scalar(select(User).where(User.email == payload.email))
    if existing_user:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="邮箱已存在")

    existing_request = db.scalar(select(UserRequest).where(UserRequest.email == payload.email))
    if existing_request and existing_request.status == "pending":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="已有待审批申请")

    if existing_request:
        db.delete(existing_request)
        db.commit()

    user_request = UserRequest(
        email=payload.email,
        name=payload.name,
        reason=payload.reason,
        password_hash=hash_password(payload.password) if payload.password else None,
        status="pending",
    )
    db.add(user_request)
    db.commit()
    return {"message": "申请已提交，等待管理员审批"}


@app.post("/api/auth/login", response_model=TokenResponse)
def login(payload: LoginPayload, db: Session = Depends(get_database)):
    user = db.scalar(select(User).where(User.email == payload.email))
    if not user or not verify_password(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="邮箱或密码错误")
    if user.status != "active":
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="账户已禁用")

    return TokenResponse(access_token=create_access_token(user.id, user.role))


@app.post("/api/auth/logout")
def logout():
    return {"message": "已退出登录"}


@app.get("/api/auth/me", response_model=UserBase)
def me(current_user: User = Depends(get_current_user)):
    return current_user


@app.get("/api/auth/bootstrap", response_model=BootstrapResponse)
def auth_bootstrap(current_user: User = Depends(get_current_user), db: Session = Depends(get_database)):
    user_settings = ensure_user_settings(db, current_user.id)
    prompts = [serialize_prompt(prompt) for prompt in get_user_prompts(db, current_user.id)]
    return BootstrapResponse(user=current_user, settings=serialize_settings(user_settings), prompts=prompts)


@app.get("/api/admin/users", response_model=list[UserBase])
def list_users(_admin: User = Depends(get_admin_user), db: Session = Depends(get_database)):
    statement = select(User).order_by(User.created_at.desc())
    return list(db.scalars(statement).all())


@app.get("/api/admin/requests", response_model=list[UserRequestBase])
def list_requests(_admin: User = Depends(get_admin_user), db: Session = Depends(get_database)):
    statement = select(UserRequest).order_by(UserRequest.created_at.desc())
    return list(db.scalars(statement).all())


@app.post("/api/admin/requests/{request_id}/approve", response_model=UserBase)
def approve_request(
    request_id: str,
    payload: ReviewRequestPayload,
    admin: User = Depends(get_admin_user),
    db: Session = Depends(get_database),
):
    user_request = db.get(UserRequest, request_id)
    if not user_request:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="申请不存在")
    if user_request.status != "pending":
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="申请已处理")
    if not user_request.password_hash:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="该申请未设置密码，无法直接批准")

    user = User(
        email=user_request.email,
        name=user_request.name,
        password_hash=user_request.password_hash,
        role="user",
        status="active",
        approved_by=admin.id,
        approved_at=datetime.now(timezone.utc),
    )
    db.add(user)
    user_request.status = "approved"
    user_request.reviewed_by = admin.id
    user_request.reviewed_at = datetime.now(timezone.utc)
    user_request.review_note = payload.note
    db.commit()
    db.refresh(user)
    ensure_user_settings(db, user.id)
    return user


@app.post("/api/admin/requests/{request_id}/reject", response_model=UserRequestBase)
def reject_request(
    request_id: str,
    payload: ReviewRequestPayload,
    admin: User = Depends(get_admin_user),
    db: Session = Depends(get_database),
):
    user_request = db.get(UserRequest, request_id)
    if not user_request:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="申请不存在")

    user_request.status = "rejected"
    user_request.reviewed_by = admin.id
    user_request.reviewed_at = datetime.now(timezone.utc)
    user_request.review_note = payload.note
    db.commit()
    db.refresh(user_request)
    return user_request


@app.patch("/api/admin/users/{user_id}", response_model=UserBase)
def update_user(
    user_id: str,
    payload: UpdateUserPayload,
    _admin: User = Depends(get_admin_user),
    db: Session = Depends(get_database),
):
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="用户不存在")

    if payload.role:
        user.role = payload.role
    if payload.status:
        user.status = payload.status
    if payload.name:
        user.name = payload.name

    db.commit()
    db.refresh(user)
    return user


@app.delete("/api/admin/users/{user_id}")
def delete_user(user_id: str, _admin: User = Depends(get_admin_user), db: Session = Depends(get_database)):
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="用户不存在")

    # 回收站没有挂 user 外键，随用户一并清掉
    for entry in db.scalars(select(PromptTrash).where(PromptTrash.user_id == user_id)).all():
        db.delete(entry)
    db.delete(user)
    db.commit()
    return {"message": "删除成功"}


@app.get("/api/prompts", response_model=list[PromptResponse])
def list_prompts(current_user: User = Depends(get_current_user), db: Session = Depends(get_database)):
    prompts = get_user_prompts(db, current_user.id)
    return [serialize_prompt(prompt) for prompt in prompts]


def _naive_utc(value: datetime | None) -> datetime | None:
    """统一到无时区的 UTC，供比较：MySQL DATETIME 读出来是 naive，客户端时间戳可能带 tz。"""
    if value is None:
        return None
    if value.tzinfo is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def _prompt_updated_ts(item: PromptPayload) -> datetime | None:
    """客户端行的时间戳；都没有时返回 None（视为"未知新旧"，不能当最新）。"""
    return _naive_utc(item.updatedAt) or _naive_utc(item.createdAt)


@app.put("/api/prompts/sync", response_model=list[PromptResponse])
def sync_prompts(
    payload: SyncPromptsPayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_database),
):
    """多端合并式同步。

    旧版是"删全建全"的整库替换：任何一台设备推送自己的全量库，都会把
    其他设备的新改动冲掉（2026-11-11 事故：一台旧客户端把 23 条覆盖成 22 条旧版）。

    现在按 id + updatedAt 逐条合并：
    - payload 行比库中新 → 更新；payload 行更旧或没有时间戳 → 保留库中版本
    - payload 中全新的 id → 插入
    - 库中有、payload 中没有的 id → 视为该端已删除，快照进回收站后删除
      （回收站保证误判/多端并发删除时数据可找回）
    返回合并后的完整库，供客户端直接采纳。
    """
    existing_by_id = {prompt.id: prompt for prompt in get_user_prompts(db, current_user.id)}
    now = datetime.now(timezone.utc)

    # 已快照过的 (prompt_id, updated_at) 组合不再重复入回收站，防止垃圾翻倍
    snapshotted: set[tuple[str, datetime | None]] = {
        (entry.prompt_id, entry.prompt_updated_at)
        for entry in db.scalars(select(PromptTrash).where(PromptTrash.user_id == current_user.id)).all()
    }

    incoming_ids: set[str] = set()
    for item in payload.prompts:
        # 关键修复：当 item.id 是空字符串时，"" or None 会返回 None，
        # 然后 SQLAlchemy 用 generate_id() 生成新 UUID，这会导致主键冲突。
        # 改为：显式判断空字符串，让 SQLAlchemy 用默认 UUID。
        item_id = item.id if item.id and item.id.strip() else None
        if item_id:
            incoming_ids.add(item_id)

        existing = existing_by_id.get(item_id) if item_id else None
        incoming_ts = _prompt_updated_ts(item)

        if existing is not None:
            existing_ts = _naive_utc(existing.updated_at)
            # 没带时间戳的行视为最老：绝不覆盖库中已有行。
            # 这是旧客户端（v1 数据没有 updatedAt）冲掉新数据的关键防线。
            if incoming_ts is None or (existing_ts is not None and incoming_ts <= existing_ts):
                continue
            # payload 更新：就地覆盖，保留服务端行身份
            existing.title = item.title
            existing.content = item.content
            existing.category = item.category
            existing.tags = ",".join(item.tags)
            existing.is_favorite = item.isFavorite
            if existing.created_at is None:
                existing.created_at = _naive_utc(item.createdAt) or existing_ts or now
            existing.updated_at = incoming_ts or now
            continue

        prompt = Prompt(
            id=item_id,
            user_id=current_user.id,
            title=item.title,
            content=item.content,
            category=item.category,
            tags=",".join(item.tags),
            is_favorite=item.isFavorite,
            # 旧客户端可能不带时间戳：createdAt 兜底，最后才是 now，
            # 避免每次同步把所有行的时间戳刷成当前时刻（破坏按 updatedAt 合并）。
            created_at=_naive_utc(item.createdAt) or incoming_ts or now,
            updated_at=incoming_ts or now,
        )
        db.add(prompt)

    # 库中有、payload 中没有 → 该端已删除。先快照再删，误删可从回收站恢复。
    for prompt_id, prompt in existing_by_id.items():
        if prompt_id in incoming_ids:
            continue
        key = (prompt_id, prompt.updated_at)
        if key not in snapshotted:
            db.add(
                PromptTrash(
                    prompt_id=prompt_id,
                    user_id=prompt.user_id,
                    title=prompt.title,
                    content=prompt.content,
                    category=prompt.category,
                    tags=prompt.tags,
                    is_favorite=prompt.is_favorite,
                    prompt_created_at=prompt.created_at,
                    prompt_updated_at=prompt.updated_at,
                    delete_reason="sync",
                )
            )
        db.delete(prompt)

    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="同步冲突，请重试",
        )

    # 返回合并后的完整库（而不是仅 payload 内容），客户端可据此收敛
    return [serialize_prompt(prompt) for prompt in get_user_prompts(db, current_user.id)]


@app.get("/api/prompts/trash", response_model=list[TrashEntryResponse])
def list_trash(current_user: User = Depends(get_current_user), db: Session = Depends(get_database)):
    statement = (
        select(PromptTrash)
        .where(PromptTrash.user_id == current_user.id)
        .order_by(PromptTrash.deleted_at.desc(), PromptTrash.id.desc())
    )
    return [serialize_trash(entry) for entry in db.scalars(statement).all()]


@app.post("/api/prompts/trash/restore", response_model=list[PromptResponse])
def restore_trash(
    payload: RestoreTrashPayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_database),
):
    statement = select(PromptTrash).where(PromptTrash.user_id == current_user.id)
    if payload.ids:
        statement = statement.where(PromptTrash.id.in_(payload.ids))
    entries = list(db.scalars(statement).all())
    if not entries:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="回收站中没有可恢复的条目")

    live_ids = {prompt.id for prompt in get_user_prompts(db, current_user.id)}
    now = datetime.now(timezone.utc)
    restored: list[Prompt] = []
    for entry in entries:
        # 原 id 仍被现库占用时换新 id恢复，避免主键冲突整批失败
        prompt = Prompt(
            id=entry.prompt_id if entry.prompt_id not in live_ids else None,
            user_id=current_user.id,
            title=entry.title,
            content=entry.content,
            category=entry.category,
            tags=entry.tags,
            is_favorite=entry.is_favorite,
            created_at=entry.prompt_created_at or now,
            updated_at=now,
        )
        db.add(prompt)
        live_ids.add(prompt.id or entry.prompt_id)
        db.delete(entry)
        restored.append(prompt)

    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="恢复冲突，请重试")
    for prompt in restored:
        db.refresh(prompt)
    return [serialize_prompt(prompt) for prompt in restored]


@app.delete("/api/prompts/trash")
def clear_trash(current_user: User = Depends(get_current_user), db: Session = Depends(get_database)):
    statement = select(PromptTrash).where(PromptTrash.user_id == current_user.id)
    for entry in db.scalars(statement).all():
        db.delete(entry)
    db.commit()
    return {"message": "回收站已清空"}


@app.get("/api/settings", response_model=SettingsSchema)
def get_settings_api(current_user: User = Depends(get_current_user), db: Session = Depends(get_database)):
    user_settings = ensure_user_settings(db, current_user.id)
    return serialize_settings(user_settings)


@app.put("/api/settings", response_model=SettingsSchema)
def update_settings_api(
    payload: SettingsSchema,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_database),
):
    user_settings = ensure_user_settings(db, current_user.id)
    user_settings.theme = payload.theme
    user_settings.sidebar_behavior = payload.sidebarBehavior
    user_settings.hotkey_key = payload.hotkey.key
    user_settings.hotkey_alt = payload.hotkey.altKey
    user_settings.hotkey_ctrl = payload.hotkey.ctrlKey
    user_settings.hotkey_shift = payload.hotkey.shiftKey
    user_settings.hotkey_meta = payload.hotkey.metaKey
    user_settings.blacklist = json.dumps(payload.blacklist, ensure_ascii=False)
    user_settings.enable_floating_ball = payload.enableFloatingBall
    user_settings.enable_sync = payload.enableSync
    db.commit()
    db.refresh(user_settings)
    return serialize_settings(user_settings)
