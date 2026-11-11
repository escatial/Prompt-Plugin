# Prompt Sidebar v2.1.0

## 修复：多端同步覆盖问题（重要）

背景：2026-11-11 事故——一台旧客户端把服务器上其他设备已同步的提示词整库覆盖为旧版本，丢失 9 条修改。

### 服务端（需配合更新部署）

- `PUT /api/prompts/sync` 从"删全建全"整库替换改为**按 `id + updatedAt` 逐条合并**：payload 更新则采纳，payload 更旧或缺失时间戳则保留服务端版本（无时间戳的 v1 旧数据视为最老，永远无法覆盖库中数据）
- 被同步丢弃的行自动快照进新表 `prompt_trash`（回收站），并新增接口：
  - `GET /api/prompts/trash` 查看回收站
  - `POST /api/prompts/trash/restore` 恢复（body 传 `{"ids":[...]}` 恢复指定条目，空 body 全部恢复）
  - `DELETE /api/prompts/trash` 清空回收站
- 同步接口现返回**合并后的完整库**，客户端可据此收敛
- 删除用户时同步清理其回收站

### 扩展端

- 本地存在未同步修改（dirty）时，改为**先拉取远端、按 `id + updatedAt` 合并、再推送合并结果**，不再盲推整库
- `markPromptsClean` 改为键序无关的规范化比较，修复 dirty 标记可能永远清不掉、进而反复触发全量推送的隐患

## 升级说明

- 后端：覆盖 `backend/app/*.py` 后重启服务，`prompt_trash` 表随启动自动创建
- 扩展：解压 `Prompt-Sidebar-v2.1.0.zip`，在 `chrome://extensions/` 重新加载已解压的扩展程序
- 即使部分设备暂未升级扩展，服务端合并也能防止旧客户端再次造成覆盖

## 完整变更

- backend/app/main.py：同步合并逻辑、回收站三接口、删除用户清理
- backend/app/models.py：新增 PromptTrash 模型
- backend/app/schemas.py：回收站相关 Schema
- src/store/storage.ts：dirty 拉取合并推送、mergePrompts、规范化比较
- manifest.json / package.json：版本 2.1.0
