import json
import threading
import time
from datetime import datetime, timedelta, timezone

from fastapi import Depends, FastAPI, HTTPException, Query, status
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
# CORS 中间件已移除：唯一客户端是 Chrome 扩展（host_permissions 使其不受 CORS 约束），
# 不发送 CORS 头还能阻止任意网页在浏览器里直接调用本 API（P0-3）。


# ---- 登录防爆破（P0-2）------------------------------------------------------
# 进程内计数即可：gunicorn 2 worker 各自计数，等效阈值减半，本场景可接受。
LOGIN_MAX_FAILURES = 10
LOGIN_WINDOW_SECONDS = 600.0
LOGIN_LOCKOUT_SECONDS = 900.0
_login_failures: dict[str, list[float]] = {}
_login_locks: dict[str, float] = {}
_login_rl_lock = threading.Lock()


def _login_key(email: str) -> str:
    return (email or "").strip().lower()


def _login_guard(key: str) -> None:
    """失败过多则锁定期内直接拒绝，不再做密码校验。"""
    now = time.time()
    with _login_rl_lock:
        lock_until = _login_locks.get(key, 0.0)
        if now < lock_until:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=f"尝试次数过多，请 {int((lock_until - now) // 60) + 1} 分钟后再试",
            )
        window = [t for t in _login_failures.get(key, []) if now - t < LOGIN_WINDOW_SECONDS]
        _login_failures[key] = window
        if len(window) >= LOGIN_MAX_FAILURES:
            _login_locks[key] = now + LOGIN_LOCKOUT_SECONDS
            _login_failures.pop(key, None)
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="失败次数过多，账户已临时锁定 15 分钟",
            )


def _login_record(key: str, success: bool) -> None:
    now = time.time()
    with _login_rl_lock:
        if success:
            _login_failures.pop(key, None)
            _login_locks.pop(key, None)
            return
        # 顺带清理完全过期的键，防止内存缓慢膨胀
        for k in [k for k, v in _login_failures.items() if not v or now - v[-1] > LOGIN_WINDOW_SECONDS * 2]:
            _login_failures.pop(k, None)
        _login_failures.setdefault(key, []).append(now)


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
    """仅返回存活（未软删除）的提示词；墓碑行走 get_user_tombstones。"""
    statement = (
        select(Prompt)
        .where(Prompt.user_id == user_id, Prompt.deleted_at.is_(None))
        .order_by(Prompt.created_at.desc())
    )
    return list(db.scalars(statement).all())


def get_user_tombstones(db: Session, user_id: str) -> dict[str, Prompt]:
    """软删除行（墓碑），按 id 索引，供同步 resurrection 判断。"""
    statement = select(Prompt).where(Prompt.user_id == user_id, Prompt.deleted_at.is_not(None))
    return {prompt.id: prompt for prompt in db.scalars(statement).all()}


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
    key = _login_key(payload.email)
    _login_guard(key)
    user = db.scalar(select(User).where(User.email == payload.email))
    if not user or not verify_password(payload.password, user.password_hash):
        _login_record(key, success=False)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="邮箱或密码错误")
    _login_record(key, success=True)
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


def _clamp_ts(value: datetime | None, now: datetime, skew: timedelta = timedelta(minutes=5)) -> datetime | None:
    """时钟错误的设备可能给出未来时间戳并借此"永远赢"：超出容忍偏差的按当前时刻处理。

    value 可能是 naive（归一化后）也可能是 aware（调用方直接传 pydantic 解析值），
    统一归一后再比较，避免 offset-naive/aware 混比 TypeError。
    """
    value = _naive_utc(value)
    now_naive = _naive_utc(now)
    if value is not None and value > now_naive + skew:
        return now_naive
    return value


TRASH_RETENTION_DAYS = 90
_trash_last_cleanup: datetime | None = None


def _maybe_cleanup(db: Session) -> None:
    """每 24 小时执行一次：回收站与墓碑超过保留期后物理清理（P2-9）。

    挂在 sync 入口上而不是 startup：gunicorn 常驻、worker 很少重启，
    sync 是唯一保证会被周期性调用的入口。两个 worker 并发触发时
    删除操作幂等，重复执行无害。
    """
    global _trash_last_cleanup
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    if _trash_last_cleanup is not None and now - _trash_last_cleanup < timedelta(hours=24):
        return
    _trash_last_cleanup = now
    cutoff = now - timedelta(days=TRASH_RETENTION_DAYS)
    try:
        for entry in db.scalars(select(PromptTrash).where(PromptTrash.deleted_at < cutoff)).all():
            db.delete(entry)
        # 软删除超过保留期的墓碑行：先快照进回收站再物理删除
        stale = db.scalars(
            select(Prompt).where(Prompt.deleted_at.is_not(None), Prompt.deleted_at < cutoff)
        ).all()
        for prompt in stale:
            db.add(
                PromptTrash(
                    prompt_id=prompt.id,
                    user_id=prompt.user_id,
                    title=prompt.title,
                    content=prompt.content,
                    category=prompt.category,
                    tags=prompt.tags,
                    is_favorite=prompt.is_favorite,
                    prompt_created_at=prompt.created_at,
                    prompt_updated_at=prompt.updated_at,
                    delete_reason="retention",
                )
            )
            db.delete(prompt)
        db.commit()
    except Exception:
        db.rollback()


def _snapshot_to_trash(prompt: Prompt, reason: str = "sync") -> PromptTrash:
    return PromptTrash(
        prompt_id=prompt.id,
        user_id=prompt.user_id,
        title=prompt.title,
        content=prompt.content,
        category=prompt.category,
        tags=prompt.tags,
        is_favorite=prompt.is_favorite,
        prompt_created_at=prompt.created_at,
        prompt_updated_at=prompt.updated_at,
        delete_reason=reason,
    )


def _apply_prompt_fields(prompt: Prompt, item: PromptPayload, incoming_ts: datetime | None, now: datetime) -> None:
    prompt.title = item.title
    prompt.content = item.content
    prompt.category = item.category
    prompt.tags = ",".join(item.tags)
    prompt.is_favorite = item.isFavorite
    prompt.deleted_at = None
    prompt.updated_at = incoming_ts or now


@app.put("/api/prompts/sync", response_model=list[PromptResponse])
def sync_prompts(
    payload: SyncPromptsPayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_database),
):
    """多端合并式同步（v2.2.0 墓碑协议）。

    - payload 行比库中新 → 更新；更旧或缺时间戳 → 保留库中版本（P1-5 保留）
    - payload 中全新的 id → 插入
    - payload.deleted（墓碑列表，v2.2.0 客户端总是携带）→ 传播本端删除：
      活行 updated_at 早于删除时刻 → 软删除+快照回收站；晚于 → 别端改动赢，保留
    - 旧客户端（deleted 字段缺失）沿用 v2.1 语义：payload 缺席 = 删除
    - id 命中墓碑且 payload 行更新于删除时刻 → 复活（编辑赢过删除）
    - 所有时间戳先 clamp 未来值（P1-7），缺时间戳视为最老
    返回合并后的存活库，供客户端直接采纳（P1-6）。
    """
    _maybe_cleanup(db)

    live_by_id = {prompt.id: prompt for prompt in get_user_prompts(db, current_user.id)}
    tomb_by_id = get_user_tombstones(db, current_user.id)
    # 统一 naive UTC：客户端时间戳经 _naive_utc 归一，DB 读出也是 naive，
    # here 若用 aware 的 now() 会在比较/落库时混用两种时区语义
    now = datetime.now(timezone.utc).replace(tzinfo=None)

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

        incoming_ts = _clamp_ts(_prompt_updated_ts(item), now)

        existing = live_by_id.get(item_id) if item_id else None
        if existing is not None:
            existing_ts = _naive_utc(existing.updated_at)
            # 没带时间戳的行视为最老：绝不覆盖库中已有行。
            # 这是旧客户端（v1 数据没有 updatedAt）冲掉新数据的关键防线。
            if incoming_ts is None or (existing_ts is not None and incoming_ts <= existing_ts):
                continue
            # payload 更新：就地覆盖，保留服务端行身份
            _apply_prompt_fields(existing, item, incoming_ts, now)
            continue

        tomb = tomb_by_id.get(item_id) if item_id else None
        if tomb is not None:
            # 复活：payload 行的编辑时间晚于删除时刻才允许（编辑赢过旧删除）
            tomb_ts = _naive_utc(tomb.deleted_at)
            if incoming_ts is not None and (tomb_ts is None or incoming_ts > tomb_ts):
                _apply_prompt_fields(tomb, item, incoming_ts, now)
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

    # ---- 删除传播 ----
    if payload.deleted is not None:
        # 墓碑协议：只处理显式删除列表，payload 缺席不代表删除
        for entry in payload.deleted:
            deleted_ts = _clamp_ts(_naive_utc(entry.deletedAt), now) or now
            live = live_by_id.get(entry.id)
            if live is not None:
                live_ts = _naive_utc(live.updated_at)
                # 行在删除之后又被别的设备改过 → 改动赢，保留
                if live_ts is not None and deleted_ts < live_ts:
                    continue
                if (entry.id, live.updated_at) not in snapshotted:
                    db.add(_snapshot_to_trash(live, "sync"))
                live.deleted_at = deleted_ts
                live.updated_at = max(live_ts or deleted_ts, deleted_ts)
            tomb = tomb_by_id.get(entry.id)
            if tomb is not None and (_naive_utc(tomb.deleted_at) or now) < deleted_ts:
                tomb.deleted_at = deleted_ts  # 保留最新一次删除时刻
    else:
        # 旧客户端（v2.1）：缺席即删除（快照后软删除，仍可从回收站找回）
        for prompt_id, prompt in live_by_id.items():
            if prompt_id in incoming_ids:
                continue
            if (prompt_id, prompt.updated_at) not in snapshotted:
                db.add(_snapshot_to_trash(prompt, "sync"))
            prompt.deleted_at = now
            prompt.updated_at = now

    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="同步冲突，请重试",
        )

    # 返回合并后的完整存活库（而不是仅 payload 内容），客户端可据此收敛
    return [serialize_prompt(prompt) for prompt in get_user_prompts(db, current_user.id)]


@app.get("/api/prompts/trash", response_model=list[TrashEntryResponse])
def list_trash(
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_database),
):
    statement = (
        select(PromptTrash)
        .where(PromptTrash.user_id == current_user.id)
        .order_by(PromptTrash.deleted_at.desc(), PromptTrash.id.desc())
        .offset(offset)
        .limit(limit)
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
    tombstones = get_user_tombstones(db, current_user.id)
    now = datetime.now(timezone.utc)
    restored: list[Prompt] = []
    for entry in entries:
        existing_soft = tombstones.get(entry.prompt_id)
        if existing_soft is not None:
            # 同 id 的墓碑行还在（软删除未过期）：原地复活，避免主键冲突
            existing_soft.deleted_at = None
            existing_soft.updated_at = now
            db.delete(entry)
            restored.append(existing_soft)
            continue
        # 原 id 仍被活行占用时换新 id 恢复，避免主键冲突整批失败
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
