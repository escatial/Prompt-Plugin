# Prompt Sidebar

Prompt Sidebar 是一个基于 Chrome Manifest V3 的提示词管理扩展。它在浏览器侧边栏中管理提示词，并可将提示词直接写入当前网页的输入框。

当前版本：**v2.0.0**

## 主要功能

- 提示词新增、编辑、删除、收藏、分类、标签和全文搜索
- 浏览器侧边栏、悬浮球和 `Alt+Shift+P` 快捷键唤出
- 将提示词直接填入 `input`、`textarea` 和可编辑区域
- 支持 `{{变量名}}` 形式的提示词变量
- Markdown 格式导入和导出
- FastAPI + MySQL 账号体系和数据库同步
- 管理员审批注册申请、管理用户与账号状态
- 后端不可用时保留本地数据，恢复连接后继续同步

## 技术栈

### 浏览器扩展

- React 18
- TypeScript
- Vite
- Tailwind CSS
- Zustand
- Chrome Manifest V3

### 后端

- FastAPI
- SQLAlchemy
- MySQL
- JWT
- Gunicorn + Uvicorn Worker

## 安装扩展

1. 在 [Releases](https://github.com/escatial/Prompt-Plugin/releases) 下载最新的 `Prompt-Sidebar-vX.X.X.zip`。
2. 将 ZIP 解压到固定目录。
3. 打开 `chrome://extensions/`。
4. 开启“开发者模式”。
5. 点击“加载已解压的扩展程序”。
6. 选择包含 `manifest.json` 的解压目录。
7. 安装或更新后刷新需要使用扩展的网页。

## Markdown 数据格式

导入和导出统一使用 Markdown：

```markdown
# 分类名称

## 提示词标题

提示词正文
```

一个分类下可以包含多个二级标题，每个二级标题及其正文会转换为一条提示词。

## 本地开发

### 前端

```bash
npm install
npm run dev
```

生产构建：

```bash
npm run build
```

生成 Release ZIP：

```bash
npm run package
```

构建输出位于 `dist/`，发布包位于 `releases/`。

### 后端

复制配置模板：

```bash
cp backend/.env.example backend/.env
```

配置 `DATABASE_URL` 和 `JWT_SECRET_KEY` 后安装依赖：

```bash
python -m pip install -r backend/requirements.txt
python -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8010 --reload
```

健康检查：

```bash
curl http://127.0.0.1:8010/health
```

## 生产部署

生产环境采用 FastAPI + MySQL + systemd + Nginx。完整步骤参见 [DEPLOY.md](DEPLOY.md)。

部署时必须遵守以下要求：

- 使用 `.env` 保存数据库连接和 JWT 密钥
- 不得提交或上传真实 `.env`
- 更新后端前先备份数据库和服务器 `.env`
- 更新版本时不要重复执行管理员初始化脚本
- 后端端口仅监听本机，通过 Nginx 提供外部 API

## 项目结构

```text
BrowserPlugin/
├── backend/                  # FastAPI 后端
│   ├── app/                  # API、模型、配置与认证
│   ├── scripts/              # 初始化脚本
│   └── tests/                # 后端回归测试
├── scripts/                  # 扩展打包脚本
├── src/
│   ├── background/           # Service Worker
│   ├── components/           # React 组件
│   ├── content-script/       # 网页输入框识别与填充
│   ├── lib/                  # API 与 Markdown 导入
│   ├── options/              # 设置和管理员页面
│   ├── sidepanel/            # 侧边栏
│   └── store/                # Zustand 与存储同步
├── manifest.json
├── package.json
└── DEPLOY.md
```

## v2.0.0 重点更新

- 后端迁移为 FastAPI + MySQL，使用数据库进行账号和提示词同步
- 新增管理员审批制用户体系和用户管理面板
- 修复提示词编辑回退、删除复活和同步请求乱序问题
- 修复悬浮球无法打开侧边栏和提示词无法写入聊天框的问题
- 移除 Chrome Storage Sync 配置入口
- 导入和导出统一为 Markdown
- 移除“重载内置提示词”和“重置所有设置”入口
- 加强 JWT、密码长度、环境变量和账号切换数据隔离

## 安全说明

- 仓库不应包含数据库密码、JWT 密钥、GitHub Token 或管理员密码
- 生产环境必须使用高强度随机 `JWT_SECRET_KEY`
- 如果敏感凭据曾经出现在历史文件或终端中，应立即轮换

## License

本项目当前未声明开源许可证。未经许可，请勿用于再分发或商业用途。
