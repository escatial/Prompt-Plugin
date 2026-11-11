from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator


BCRYPT_MAX_BYTES = 72


class PasswordPayload(BaseModel):
    @field_validator("password", check_fields=False)
    @classmethod
    def validate_password_bytes(cls, password: str | None) -> str | None:
        if password is not None and len(password.encode("utf-8")) > BCRYPT_MAX_BYTES:
            raise ValueError("密码不能超过 72 个 UTF-8 字节")
        return password


class TokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"


class HotkeySchema(BaseModel):
    key: str
    altKey: bool
    ctrlKey: bool
    shiftKey: bool
    metaKey: bool


class SettingsSchema(BaseModel):
    theme: str = "system"
    sidebarBehavior: str = "fixed"
    hotkey: HotkeySchema = Field(default_factory=lambda: HotkeySchema(key="P", altKey=True, ctrlKey=False, shiftKey=True, metaKey=False))
    blacklist: list[str] = Field(default_factory=list)
    enableFloatingBall: bool = True
    enableSync: bool = True


class UserBase(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    email: str
    name: str
    role: str
    status: str
    approved_by: str | None = None
    approved_at: datetime | None = None
    created_at: datetime
    updated_at: datetime


class UserRequestBase(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    email: str
    name: str
    reason: str | None = None
    status: str
    reviewed_by: str | None = None
    reviewed_at: datetime | None = None
    review_note: str | None = None
    created_at: datetime


class RegisterPayload(PasswordPayload):
    email: str = Field(min_length=3, max_length=64)
    password: str = Field(min_length=6, max_length=128)
    name: str = Field(min_length=1, max_length=100)
    reason: str | None = None


class RequestAccessPayload(PasswordPayload):
    email: str = Field(min_length=3, max_length=64)
    name: str = Field(min_length=1, max_length=100)
    reason: str | None = None
    password: str | None = Field(default=None, min_length=6, max_length=128)


class LoginPayload(PasswordPayload):
    email: str = Field(min_length=3, max_length=64)
    password: str = Field(min_length=6, max_length=128)


class ReviewRequestPayload(BaseModel):
    note: str | None = None


class UpdateUserPayload(BaseModel):
    role: str | None = None
    status: str | None = None
    name: str | None = Field(default=None, min_length=1, max_length=100)


class PromptPayload(BaseModel):
    id: str | None = None
    title: str = Field(min_length=1, max_length=255)
    content: str = Field(min_length=1)
    category: str = Field(default="未分类", max_length=100)
    tags: list[str] = Field(default_factory=list)
    isFavorite: bool = False
    createdAt: datetime | None = None
    updatedAt: datetime | None = None


class PromptResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    title: str
    content: str
    category: str
    tags: list[str]
    isFavorite: bool
    createdAt: datetime
    updatedAt: datetime


class DeletedPromptPayload(BaseModel):
    """墓碑：客户端在本端删除过的提示词，同步时显式上报以传播删除。"""

    id: str = Field(min_length=1, max_length=64)
    deletedAt: datetime | None = None


class SyncPromptsPayload(BaseModel):
    prompts: list[PromptPayload]
    # tombstone-aware 客户端总是携带该字段（可为空数组）；旧客户端不带（None），
    # 服务端据此区分"缺席即删除"（旧协议）与"缺席仅代表未见过"（墓碑协议）
    deleted: list[DeletedPromptPayload] | None = None

    @field_validator("prompts")
    @classmethod
    def validate_unique_prompt_ids(cls, prompts: list[PromptPayload]) -> list[PromptPayload]:
        prompt_ids = [prompt.id for prompt in prompts if prompt.id]
        if len(prompt_ids) != len(set(prompt_ids)):
            raise ValueError("同一次同步中不能包含重复的提示词 ID")
        return prompts

    @field_validator("deleted")
    @classmethod
    def validate_unique_deleted_ids(cls, deleted: list[DeletedPromptPayload] | None) -> list[DeletedPromptPayload] | None:
        if deleted is None:
            return None
        deleted_ids = [entry.id for entry in deleted]
        if len(deleted_ids) != len(set(deleted_ids)):
            raise ValueError("同一次同步中不能包含重复的删除 ID")
        return deleted


class TrashEntryResponse(BaseModel):
    id: int
    promptId: str
    title: str
    content: str
    category: str
    tags: list[str]
    isFavorite: bool
    createdAt: datetime | None = None
    updatedAt: datetime | None = None
    deleteReason: str
    deletedAt: datetime


class RestoreTrashPayload(BaseModel):
    # 回收站条目主键列表；为空表示全部恢复
    ids: list[int] = Field(default_factory=list)


class BootstrapResponse(BaseModel):
    user: UserBase
    settings: SettingsSchema
    prompts: list[PromptResponse]
