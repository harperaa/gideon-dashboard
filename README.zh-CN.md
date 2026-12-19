# Gideon Dashboard

[English](README.md) | 简体中文

Gideon 蜜罐（基于 [beelzebub](https://github.com/mariocandela/beelzebub)）的 Web 仪表盘：攻击数据可视化、服务配置可视化编辑、规则告警与统一 LLM 配置。

基于 Next.js 16 + React 19 + [shadcn/ui](https://ui.shadcn.com) + Recharts。界面支持中文和英文（在侧边栏底部切换，默认跟随浏览器语言），以及亮色 / 暗色主题。

![概览](docs/screenshots/zh/overview.png)

## 功能

### 监控

- **概览**：事件总数、来源 IP、登录尝试、执行命令、交互会话；按协议堆叠的攻击趋势；Top 来源 IP / 用户名 / 密码 / 命令 / HTTP 路径 / User-Agent / 命中服务，点击条目跳转到事件搜索。支持 1h / 24h / 7d / 30d，15 秒自动刷新。统计结果在服务端缓存并后台刷新，页面秒开。
- **事件日志**：全文搜索，按协议 / 状态 / 时间范围过滤，游标分页；点击行查看完整事件字段。
- **告警**：
  - 规则由条件、时间窗口和阈值组成。条件支持等于、包含、正则、非空等，多个条件需全部满足；阈值支持 ≥ > < ≤，可设为「少于」来检测蜜罐停摆。
  - 可按来源 IP、用户名等字段分组，每组单独计数；支持冷却时间，避免重复通知。
  - 服务端后台引擎定时评估，不需要打开页面；使用 Loki 时直接生成 LogQL。
  - 支持试运行，保存前即可查看命中的分组和样例事件。
  - 通知渠道：通用 Webhook（可选 HMAC 签名）、飞书（加签）、钉钉（加签）、企业微信、Slack、Discord、Telegram，每个渠道都可发送测试消息。
  - 保留最近 500 条告警历史，记录每次推送是否成功。
  - 内置模板：登录成功、恶意载荷下载、单 IP 高频扫描、MCP 工具被调用、蜜罐停摆。

### 配置

- **蜜罐服务**：列出 `services/*.yaml`；启用 / 停用（重命名为 `.yaml.disabled`，gideon 只加载 `.yaml`）、端口冲突提示、从模板新建、删除。
- **服务编辑器**：按协议（SSH / HTTP / TCP / TELNET / MCP）显示对应表单，可编辑：
  - 响应规则：正则校验、排序，HTTP 方法 / 状态码 / 响应头
  - 兜底响应和 TLS
  - MCP 工具及其参数
  - LLM 插件

  右侧实时预览 YAML，也可以切换到原始 YAML 编辑（保留注释）。
- **LLM 模型**：
  - 统一配置所有 LLMHoneypot 服务的 provider、模型、接口地址和限流，内置 OpenAI、DeepSeek、通义千问、Kimi、OpenRouter、Ollama 预设，可测试连接。
  - 保存时原地改写各服务的 YAML，保留注释和各服务自己的提示词；单个服务可设为独立配置。
  - API Key 可以统一写入 gideon 的 `.env`（`OPEN_AI_SECRET_KEY`），不出现在服务配置文件里。
- **核心配置**：`gideon.yaml` 中的日志、Prometheus、RabbitMQ、Beelzebub Cloud。
- **应用并重启**：通过触发文件让宿主机重启 gideon，Web 容器不需要挂载 `docker.sock`，见 [`deploy/`](deploy)。

## 截图

| 事件日志 | 蜜罐服务 |
| --- | --- |
| ![事件日志](docs/screenshots/zh/events.png) | ![蜜罐服务](docs/screenshots/zh/services.png) |
| **服务编辑器** | **告警** |
| ![服务编辑器](docs/screenshots/zh/service-editor.png) | ![告警](docs/screenshots/zh/alerts.png) |
| **LLM 模型** | **核心配置** |
| ![LLM 模型](docs/screenshots/zh/llm.png) | ![核心配置](docs/screenshots/zh/settings.png) |

> 截图使用内置演示数据。

## 数据来源

仪表盘直接读写 gideon 的文件：

| 内容 | 默认路径 |
| --- | --- |
| 核心配置 | `$GIDEON_DIR/configurations/gideon.yaml`（不存在时回退到 `beelzebub.yaml`） |
| 服务配置 | `$GIDEON_DIR/configurations/services/` |
| 事件日志 | `core.logging.logsPath`（相对于 `$GIDEON_DIR`） |

事件统计有两种数据源：

- **日志文件**（默认）：解析 gideon 写出的 JSON 日志行（`msg: "New Event"`），只读取文件末尾的 64 MB，适合流量较小的蜜罐。
- **Loki**（推荐）：设置 `GIDEON_LOKI_URL` 后，统计、事件搜索和告警都改为 LogQL 查询，可以覆盖 Loki 的完整保留期。gideon 的 stdout 需要由 Alloy / Promtail 等采集器送入 Loki。

两种数据源都找不到事件时，页面显示**演示数据**，右上角有标记。

## 快速开始

需要 Node.js 22+ 和 pnpm。

```bash
cp .env.example .env.local   # 至少修改 GIDEON_DIR 和登录密码
pnpm install
pnpm dev                     # 开发：http://localhost:3000
pnpm build && pnpm start     # 生产
```

## Docker 部署

最简单的方式是放在 gideon 的 `docker-compose.yml` 旁边：

```yaml
  dashboard:
    build: ../gideon-dashboard
    environment:
      GIDEON_DIR: /gideon
      DASHBOARD_USER: admin
      DASHBOARD_PASSWORD: change-me
      DASHBOARD_DATA_DIR: /app/data
    volumes:
      - ./configurations:/gideon/configurations
      - ./logs:/gideon/logs
      - ./dashboard-data:/app/data
    ports: ["127.0.0.1:3000:3000"]
```

[`deploy/`](deploy) 里有一份更完整的配置：

- `docker-compose.yml`：使用 Loki 数据源，挂载 gideon 目录（包括 `.env`），并启用重启触发文件。
- `gideon-restart.path` / `gideon-restart.service`：systemd 单元，监听触发文件并重建 gideon 容器，让 `.env` 和配置的改动生效。

安装 systemd 单元：

```bash
cp deploy/gideon-restart.* /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now gideon-restart.path
```

两个单元里的路径按实际部署位置调整。

## 环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `GIDEON_DIR` | gideon 根目录（包含 `configurations/`） | `./gideon` |
| `GIDEON_CORE_CONFIG` / `GIDEON_SERVICES_DIR` / `GIDEON_LOG_FILE` | 单独覆盖各路径 | 从 `GIDEON_DIR` 推导 |
| `GIDEON_LOG_MAX_BYTES` | 日志文件最多读取的末尾字节数 | `67108864` |
| `GIDEON_DEMO` | 设为 `false` 时不显示演示数据 | `true` |
| `GIDEON_LOKI_URL` | Loki 地址；设置后改用 Loki 数据源 | — |
| `GIDEON_LOKI_SELECTOR` | gideon 日志流的选择器 | `{container="gideon"}` |
| `DASHBOARD_USER` / `DASHBOARD_PASSWORD` | HTTP Basic 认证 | — |
| `DASHBOARD_DATA_DIR` | 告警规则、告警历史、LLM 设置的存储目录 | `./data` |
| `DASHBOARD_PUBLIC_URL` | 告警消息里链接的前缀 | — |
| `DASHBOARD_LANG` | 告警通知和服务端消息的语言：`en` 或 `zh` | `en` |
| `ALERTS_DISABLED` | 设为 `true` 时关闭告警引擎 | — |
| `GIDEON_ENV_FILE` | gideon 的 `.env`；设置后 LLM API Key 写入其中的 `OPEN_AI_SECRET_KEY` | — |
| `GIDEON_RESTART_TRIGGER` | 「应用并重启」写入的触发文件 | — |

这些变量原名为 `BEELZEBUB_*`。旧名称仍可作为回退使用：优先读取 `GIDEON_*`，未设置时再读取对应的 `BEELZEBUB_*`。

完整示例见 [`.env.example`](.env.example)。

## 告警 Webhook 格式

通用 Webhook 收到的是 JSON（文本语言由 `DASHBOARD_LANG` 决定，下例为 `zh`）：

```json
{
  "title": "[Gideon 严重] 攻击者登录成功",
  "text": "…（与 IM 渠道相同的纯文本消息）",
  "link": "https://dashboard.example.com/events?…",
  "test": false,
  "firedAt": "2026-01-01T00:00:00.000Z",
  "rule": {
    "id": "…", "name": "攻击者登录成功", "severity": "critical",
    "description": "协议 匹配正则 \"^(SSH|TELNET)$\" …",
    "window": "5m", "thresholdOp": "gte", "threshold": 1, "groupBy": "SourceIp"
  },
  "groups": [{ "key": "45.135.232.18", "count": 3 }],
  "samples": [{ "DateTime": "…", "Protocol": "SSH", "SourceIp": "…" }]
}
```

如果渠道配置了密钥，请求头会带上 `X-Gideon-Signature: sha256=<hex>`，值为请求体的 HMAC-SHA256。可以在渠道里添加自定义请求头（例如认证 Token）。

## 安全

- 仪表盘能改写蜜罐配置和 LLM API Key，**务必设置 `DASHBOARD_USER` / `DASHBOARD_PASSWORD`**，并且只在受信网络或带 HTTPS 的反向代理后面暴露。
- 服务文件名严格限制为 `[A-Za-z0-9._-]+.yaml`，防止路径穿越；所有写入都先写临时文件再重命名，gideon 不会读到写了一半的文件。
- Web 容器不需要访问 Docker：重启通过触发文件交给宿主机的 systemd 完成。

## 开发

```bash
pnpm lint
pnpm i18n:check   # 检查所有中文界面文本都有英文翻译
pnpm build
```

界面文本用中文书写并包在 `t()` 里，中文即为翻译键，英文翻译在 `src/lib/i18n/en/`。任意页面 URL 加 `?lang=en` 或 `?lang=zh` 可切换语言。

不设置 `GIDEON_DIR` 时，读取项目下的 `./gideon`（已在 `.gitignore` 中忽略），可以把 gideon 仓库里的 `configurations/` 复制进去用于调试。
