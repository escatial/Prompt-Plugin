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
from app.models import Prompt, User, UserRequest, UserSetting
from app.schemas import (
    BootstrapResponse,
    LoginPayload,
    PromptPayload,
    PromptResponse,
    RegisterPayload,
    RequestAccessPayload,
    ReviewRequestPayload,
    SettingsSchema,
    SyncPromptsPayload,
    TokenResponse,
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

    db.delete(user)
    db.commit()
    return {"message": "删除成功"}


@app.get("/api/prompts", response_model=list[PromptResponse])
def list_prompts(current_user: User = Depends(get_current_user), db: Session = Depends(get_database)):
    prompts = get_user_prompts(db, current_user.id)
    return [serialize_prompt(prompt) for prompt in prompts]


@app.put("/api/prompts/sync", response_model=list[PromptResponse])
def sync_prompts(
    payload: SyncPromptsPayload,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_database),
):
    existing_prompts = get_user_prompts(db, current_user.id)
    for prompt in existing_prompts:
        db.delete(prompt)
    db.flush()

    now = datetime.now(timezone.utc)
    next_prompts: list[Prompt] = []
    for item in payload.prompts:
        # 关键修复：当 item.id 是空字符串时，"" or None 会返回 None，
        # 然后 SQLAlchemy 用 generate_id() 生成新 UUID，这会导致主键冲突。
        # 改为：显式判断空字符串，让 SQLAlchemy 用默认 UUID。
        item_id = item.id if item.id and item.id.strip() else None
        prompt = Prompt(
            id=item_id,
            user_id=current_user.id,
            title=item.title,
            content=item.content,
            category=item.category,
            tags=",".join(item.tags),
            is_favorite=item.isFavorite,
            created_at=item.createdAt or now,
            updated_at=item.updatedAt or now,
        )
        db.add(prompt)
        next_prompts.append(prompt)

    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="同步冲突，请重试",
        )
    for prompt in next_prompts:
        db.refresh(prompt)
    return [serialize_prompt(prompt) for prompt in next_prompts]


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
