# Prompt Sidebar 部署指南（宝塔面板版）

本方案针对宝塔面板 + 域名 `anyispace.top`。后端通过 `/browserplugin/prompt/api/` 路径暴露，避免和你现有其他项目冲突。

## 路径约定

- 项目根目录：`/www/wwwroot/anyispace.top/browserplugin/prompt`
- 后端代码目录：`/www/wwwroot/anyispace.top/browserplugin/prompt/backend`
- Python 虚拟环境：`/www/wwwroot/anyispace.top/browserplugin/prompt/backend/venv`
- 后端监听：`127.0.0.1:8010`（不直接对外）
- 数据库名：`prompt_sidebar`（项目名沿用）
- API 暴露路径：`https://anyispace.top/browserplugin/prompt/api/`
- systemd 服务名：`prompt-sidebar`
- 管理员账号：`18419164118` / `anyi19980409`

---

## 一、宝塔面板建数据库

宝塔 → 数据库 → 添加数据库：

- 数据库名：`prompt_sidebar`
- 用户名：`prompt_sidebar`
- 密码：自动生成，复制保存
- 访问权限：本地服务器
- 编码：`utf8mb4`

---

## 二、上传项目文件

### 2.1 创建目录

宝塔面板 → 文件 → 进入 `/www/wwwroot/anyispace.top/browserplugin/`。

新建一个文件夹叫 `prompt`，最终路径：

```
/www/wwwroot/anyispace.top/browserplugin/prompt
```

### 2.2 上传代码

把本机 `d:\code\个人开发项目\202606\BrowserPlugin` 整个目录压缩成 zip，上传到 `/www/wwwroot/anyispace.top/browserplugin/prompt/`，然后解压。

解压后目录结构：

```
/www/wwwroot/anyispace.top/browserplugin/prompt/
├── backend/
│   ├── app/
│   ├── scripts/
│   ├── requirements.txt
│   └── .env              ← 待创建
├── src/
├── dist/
├── package.json
└── DEPLOY.md
```

---

## 三、安装 Python 依赖

宝塔终端执行：

```bash
cd /www/wwwroot/anyispace.top/browserplugin/prompt

# 如果没装 Python：
# CentOS: yum install python3 python3-pip -y
# Ubuntu: apt update && apt install python3 python3-pip python3-venv -y

python3 -m venv backend/venv
source backend/venv/bin/activate
pip install --upgrade pip
pip install -r backend/requirements.txt
pip install gunicorn
```

---

## 四、配置后端环境变量

```bash
cd /www/wwwroot/anyispace.top/browserplugin/prompt/backend
cp .env.example .env
```

宝塔文件管理器打开 `/www/wwwroot/anyispace.top/browserplugin/prompt/backend/.env`，替换内容为：

```env
APP_NAME=Prompt Sidebar API
APP_ENV=production
APP_HOST=127.0.0.1
APP_PORT=8010
APP_CORS_ORIGINS=*

# ↓↓↓ 这里改成第一步宝塔生成的数据库密码 ↓↓↓
DATABASE_URL=mysql+pymysql://prompt_sidebar:宝塔数据库密码@127.0.0.1:3306/prompt_sidebar?charset=utf8mb4

# ↓↓↓ 这里是终端执行 openssl rand -hex 32 的输出 ↓↓↓
JWT_SECRET_KEY=
JWT_ALGORITHM=HS256
JWT_EXPIRE_MINUTES=10080
```

生成 JWT 密钥（在终端执行）：

```bash
openssl rand -hex 32
```

把输出的 64 位字符串复制到 `JWT_SECRET_KEY=` 后面，保存文件。

---

## 五、初始化管理员账号

```bash
cd /www/wwwroot/anyispace.top/browserplugin/prompt
source backend/venv/bin/activate
cd backend
python -m scripts.init_admin --account 18419164118 --password anyi19980409 --name 管理员
```

预期：`已创建管理员账号：18419164118`。

---

## 六、临时测一下能否启动

```bash
cd /www/wwwroot/anyispace.top/browserplugin/prompt
source backend/venv/bin/activate
cd backend
python -m uvicorn app.main:app --host 127.0.0.1 --port 8010
```

看到 `Uvicorn running on http://127.0.0.1:8010` 表示成功。

**另开一个终端标签**验证：

```bash
curl http://127.0.0.1:8010/health
```

应返回 `{"status":"ok","app":"Prompt Sidebar API"}`。

回到第一个终端按 `Ctrl+C` 退出。

---

## 七、用 systemd 守护进程

```bash
cat > /etc/systemd/system/prompt-sidebar.service << 'EOF'
[Unit]
Description=Prompt Sidebar API
After=network.target mysql.service

[Service]
Type=simple
User=www
Group=www
WorkingDirectory=/www/wwwroot/anyispace.top/browserplugin/prompt/backend
Environment="PATH=/www/wwwroot/anyispace.top/browserplugin/prompt/backend/venv/bin"
ExecStart=/www/wwwroot/anyispace.top/browserplugin/prompt/backend/venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 8010 --workers 2
Restart=always
RestartSec=5
StandardOutput=append:/www/wwwroot/anyispace.top/browserplugin/prompt/backend/uvicorn.log
StandardError=append:/www/wwwroot/anyispace.top/browserplugin/prompt/backend/uvicorn.err

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable prompt-sidebar
systemctl start prompt-sidebar
systemctl status prompt-sidebar
```

看到 `active (running)` 即可。

如果宝塔有 `Python 项目管理器`插件，也可以用它添加项目，配置：

| 字段 | 值 |
|------|---|
| 项目名称 | `prompt-sidebar` |
| 路径 | `/www/wwwroot/anyispace.top/browserplugin/prompt/backend` |
| 启动方式 | `uvicorn` |
| 启动模块 | `app.main:app` |
| 启动参数 | `--host 127.0.0.1 --port 8010` |

---

## 八、配置 Nginx 反向代理

宝塔 → 网站 → `anyispace.top` → 设置 → 配置文件。

在 `server { }` 块内（建议在 `/worktools/api/` 那一段附近），加上：

```nginx
# ==========================================
# Prompt Sidebar 插件 API（FastAPI 后端）
# ==========================================
location ^~ /browserplugin/prompt/api/ {
    proxy_pass http://127.0.0.1:8010/api/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    client_max_body_size 50m;
    proxy_connect_timeout 60s;
    proxy_read_timeout 600s;
    proxy_send_timeout 600s;
    proxy_set_header Connection '';
    proxy_buffering off;
    proxy_cache off;
    proxy_request_buffering off;
}
```

保存后宝塔会自动 reload Nginx。

手动验证配置：

```bash
nginx -t
```

应输出 `syntax is ok` 和 `test is successful`。

---

## 九、连通性测试

服务器上：

```bash
curl http://127.0.0.1:8010/health
curl http://anyispace.top/browserplugin/prompt/api/health
```

两条都返回：

```json
{"status":"ok","app":"Prompt Sidebar API"}
```

表示完全打通。

---

## 十、HTTPS（强烈建议）

宝塔 → 网站 → `anyispace.top` → 设置 → SSL → Let's Encrypt → 申请 → 强制 HTTPS。

---

## 十一、改前端 .env 并重新打包

**这一步在本机做**。

打开 `d:\code\个人开发项目\202606\BrowserPlugin\.env`：

```env
VITE_API_BASE_URL=https://anyispace.top/browserplugin/prompt/api
```

PowerShell 重新打包：

```bash
cd d:\code\个人开发项目\202606\BrowserPlugin
npm run package
```

新包：`releases\Prompt-Sidebar-v0.2.0.zip`。

---

## 十二、安装并登录

1. 解压 zip
2. Chrome → `chrome://extensions` → 打开开发者模式
3. 加载已解压的扩展程序 → 选择解压目录
4. 点扩展图标 → 打开侧边栏
5. 登录页输入：
   - 账号：`18419164118`
   - 密码：`anyi19980409`

---

## 十三、同步本地提示词到服务器

1. 登录后，点右上角齿轮（设置）
2. 进 **设置** 页
3. **数据管理** 卡片
4. 点 **"立即同步到服务器"**（紫色按钮）
5. 看到 `已立即同步到服务器，共 XX 条` 即成功

---

## 十四、MySQL 验证

终端：

```bash
mysql -u prompt_sidebar -p
```

输入宝塔数据库密码。

```sql
USE prompt_sidebar;
SELECT COUNT(*) AS total FROM prompts;
SELECT email, role FROM users;
```

预期：
- `total` = 你本地的提示词条数
- `email` = `18419164118`，`role` = `admin`

---

## 关键路径速查

| 项目 | 值 |
|------|---|
| 域名 | `anyispace.top` |
| 项目目录 | `/www/wwwroot/anyispace.top/browserplugin/prompt` |
| API 路径 | `https://anyispace.top/browserplugin/prompt/api/` |
| 后端端口 | `127.0.0.1:8010` |
| 数据库 | `prompt_sidebar` |
| 管理员 | `18419164118` / `anyi19980409` |
| systemd 服务 | `prompt-sidebar` |
| 后端日志 | `/www/wwwroot/anyispace.top/browserplugin/prompt/backend/uvicorn.log` |
| 错误日志 | `/www/wwwroot/anyispace.top/browserplugin/prompt/backend/uvicorn.err` |

---

## 故障排查

| 报错 | 原因 + 解决 |
|------|-----------|
| `502 Bad Gateway` | 后端没起来：`systemctl status prompt-sidebar` 或 `journalctl -u prompt-sidebar -n 50` |
| 域名访问 404 | Nginx 配置没 reload：`nginx -t && systemctl reload nginx` |
| `Can't connect to MySQL` | 检查 `backend/.env` 的 `DATABASE_URL`，用户名密码和宝塔一致吗 |
| CORS 跨域报错 | `APP_CORS_ORIGINS=*` 已放开，不应出问题 |
| 端口 8010 占用 | `netstat -tlnp \| grep 8010`，杀掉占用或换端口 |
| `Python 项目管理器`找不到 | 软件商店搜索安装，或者直接用 systemd |
| 登录插件提示"无法连接" | `.env` 里 `VITE_API_BASE_URL` 是不是 `https://anyispace.top/browserplugin/prompt/api`，多了或少了 `/` 都会出错 |