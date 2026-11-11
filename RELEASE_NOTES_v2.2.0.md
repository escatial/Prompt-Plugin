# Prompt Sidebar v2.2.0

v2.1.0 完成了"多端合并防覆盖"，v2.2.0 把同步协议补全到生产级：显式墓碑、服务端仲裁全场景回归、安全加固。

## 同步协议：墓碑（软删除）

- `prompts` 表新增 `deleted_at`（软删除），`PUT /api/prompts/sync` 新增 `deleted` 字段（显式删除列表）
- **删除传播不再依赖"缺席即删除"**：tombstone-aware 客户端（本版起）只按显式列表删除，
  离线很久的设备上线不会再误删服务器上它没见过的新提示词
- 旧客户端（不带 `deleted` 字段）自动沿用 v2.1 语义，无需同步升级
- 删除与编辑按时间戳仲裁：编辑晚于删除 → 复活；删除晚于编辑 → 保持删除
- 服务端把未来时间戳 clamp 到当前时刻（防时钟错误的设备"永远赢"）
- 客户端推送后**采纳服务端合并结果**（含空库），多端收敛更快
- 墓碑/回收站保留 90 天后自动清理（挂在 sync 入口的每日任务），回收站接口支持分页

## 安全加固

- **API 全面切换 HTTPS**（服务端 SSL 站点补 `/browserplugin/prompt/` 反代），登录 token 不再明文传输
- 登录接口防爆破：连续失败 10 次锁定 15 分钟（进程内计数）
- 移除 CORS 中间件（扩展有 host_permissions 不受 CORS 约束；同时阻止任意网页调用 API）
- 数据库口令已轮换（运维侧，`systemd` unit 与备份脚本同步更新）

## 扩展端

- Options 新增「回收站」面板：查看/单条恢复/全部恢复/清空，误删自助找回
- 删除操作记录本地墓碑，随推送传播到服务端
- 同步状态改为后端口径（登录态 + 最近同步时间），不再误导性地报告 chrome.storage.sync 分片
- 移除 chrome.storage.sync 分片同步旧逻辑（约 200 行死代码），未配置后端时仅本地兜底
- `generateId` 改用 `crypto.randomUUID()`，避免多端并发撞 id

## 工程化

- 新增 GitHub Actions：`ci.yml`（push/PR 跑 pytest + tsc/vite 构建）、`release.yml`（打 tag 自动构建并发布 Release）

## 服务端升级步骤

1. `ALTER TABLE prompts ADD COLUMN deleted_at DATETIME NULL;` + 索引 `(user_id, deleted_at)`
2. 覆盖 `backend/app/*.py`，重启 `prompt-sidebar`
3. 若 systemd unit / 备份脚本里硬编码了数据库口令，与 `.env` 一并更新（否则 env 变量优先级更高会覆盖 .env）

## 完整变更

- backend/app/main.py：墓碑同步、clamp、限流、CORS 移除、回收站分页、保留期清理
- backend/app/models.py：Prompt.deleted_at
- backend/app/schemas.py：DeletedPromptPayload、SyncPromptsPayload.deleted、分页参数
- src/lib/api.ts：sync 带 deleted、回收站三接口
- src/store/storage.ts：墓碑管理、合并仲裁、采纳服务端结果、移除分片
- src/store/promptStore.ts：UUID、删除记墓碑
- src/options/Options.tsx：回收站面板
- .github/workflows：CI + Release
