# AI Companion CS — 绘唐 · 漫像工坊 AI 拉新陪跑中控台

基于 **ParadeDB（PostgreSQL 16 + pgvector + BM25）** 与 **Vercel AI SDK** 构建的企业微信「微信客服」1v1 拉新陪跑与飞书知识库中控台，支持 **Docker 一键部署**、**GitHub Releases 自动检测新版本**、**Web 后台 / CLI 一键远程升级与安全回退**。

## 核心能力

- **飞书知识库资源管理器**：支持网页扫码授权一键全量拉取飞书 Wiki / 云盘文档、多级文件夹、彩色标签、归档隔离与混合语义向量 + BM25 检索。
- **企微纯文本陪跑 Agent**：内置 6 个自主工具（`search_qa` / `search_docs` / `read_full_doc` / `update_client_memory` / `schedule_followup` / `handoff_to_human`），支持截图识图、Mem0 风格客户长期记忆与 48h 互动窗口主动跟进。
- **企业微信「微信客服」接入与人工接管**：官方 `@wecom/crypto` 加解密、3 秒连发消息防抖合并、漏单/客诉自动转人工并推送飞书运维告警。
- **后台登录与运行配置热生效**：默认开启账号密码登录（初始账号 `admin`，初始密码 `Ht123456!`，登录后可在顶部栏随时改密）；所有模型、向量、飞书、企微密钥均可在「系统设置」网页配置并热生效。
- **Sub2API 风格版本管理、一键远程升级与安全回退**：
  - GitHub Actions 推送 `v*` 标签自动通过构建/类型检查/全量测试，发布 `linux/amd64` + `linux/arm64` 多架构 GHCR 镜像与 GitHub Release。
  - 容器零特权运行（不挂载 Docker Socket），通过宿主机零轮询 `systemd.path` 监听队列执行升级/回退；每次切换前自动做 PostgreSQL/PGlite 一致性快照备份，新版本健康检查不通过自动回滚。

---

## 快速 Docker 部署（Linux VPS 推荐）

### 方式一：一键脚本安装（推荐，自动开启 Web 一键升级/回退）

```bash
curl -fsSL https://raw.githubusercontent.com/Yueyanc/ai-companion-cs/main/deploy/install.sh | sudo bash
```

安装完成后，浏览器访问 `http://<服务器IP>:3800`：
- 初始账号：`admin`
- 初始密码：`Ht123456!`（登录后请点击右上角账号名立即修改密码）

### 方式二：手动 Docker Compose 部署

```bash
mkdir -p /opt/ai-companion-cs && cd /opt/ai-companion-cs
curl -fsSL https://raw.githubusercontent.com/Yueyanc/ai-companion-cs/main/deploy/docker-compose.prod.yml -o docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/Yueyanc/ai-companion-cs/main/deploy/companion-ctl.sh -o companion-ctl.sh
curl -fsSL https://raw.githubusercontent.com/Yueyanc/ai-companion-cs/main/.env.example -o .env
chmod +x companion-ctl.sh

# 启动 ParadeDB + 中控台容器
docker compose up -d

# 可选：安装宿主机零轮询 systemd.path 监听，开启网页端「一键升级 / 回退」
sudo ./companion-ctl.sh install-systemd
```

---

## 一键检测更新、远程升级与安全回退

### 网页端（中控台）
- 左侧边栏底部自动显示当前版本号，检测到 GitHub 新 Release 时出现「新版本」提示；
- 进入 **系统设置 → 版本与远程升级**：
  - 点击 **检查更新** 实时拉取最新 GitHub Release；
  - 点击 **一键升级至 vX.Y.Z** 自动完成「拉取镜像 → 备份数据库 → 切换应用容器 → 校验健康 → 失败自动回滚」；
  - 支持选择最近 5 个历史版本及可选数据库快照执行 **一键回退**，也可随时点击 **立即备份数据库**。

### 服务器 CLI（`companion-ctl.sh`）

```bash
./companion-ctl.sh status                             # 查看运行版本、健康状态、历史与快照
./companion-ctl.sh check                              # 检测 GitHub 是否有新版本
./companion-ctl.sh backup                             # 手动创建数据库备份快照
./companion-ctl.sh upgrade                            # 自动升级至最新 Release（失败自动回滚）
./companion-ctl.sh upgrade v1.1.0                     # 升级至指定版本
./companion-ctl.sh rollback                           # 自动回退到上一个成功版本
./companion-ctl.sh rollback v1.0.0 --restore-backup <快照文件名>  # 回退版本并恢复指定快照
./companion-ctl.sh logs                               # 查看容器实时日志
```

---

## 本地开发（零 Docker，内置 PGlite + pgvector）

```bash
pnpm install
pnpm dev          # 后端 http://127.0.0.1:3800 + 前端 http://127.0.0.1:5173
pnpm check        # 全仓构建 + TypeScript 类型检查 + Vitest 测试
```

## 发版流程（触发 CI/CD）

```bash
git tag v1.0.1
git push origin v1.0.1
```

推送 `v*` 标签后，`.github/workflows/release.yml` 会自动执行全量质量门禁、构建推送多架构镜像至 `ghcr.io/yueyanc/ai-companion-cs:v1.0.1`（及 `:latest`），并创建包含部署脚本与 `checksums.txt` 的 GitHub Release。
