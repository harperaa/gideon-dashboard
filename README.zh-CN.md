# Gideon Dashboard

[Gideon](https://github.com/harperaa/gideon) 的仪表盘：由 AI 驱动的欺骗防御蜜罐。

| 从这里开始 | 深入了解 | 参考 |
| --- | --- | --- |
| [主要功能](#主要功能) | [为什么使用它](#为什么使用它) | [配置参考](#配置参考) |
| [快速开始](#快速开始) | [功能详解](#功能详解) | [接口说明](#接口说明) |
| [安装](#安装) | [截图](#截图) | [清除自己的测试数据](#清除自己的测试数据) |
| [安全](#安全) | [架构](#架构) | [故障排查](#故障排查) |
| [Docker 部署](#docker-部署) | [中文界面](#中文界面) | [开发](#开发) |

[English](README.md) | 简体中文

Gideon 蜜罐的 Web 仪表盘：攻击数据可视化、服务配置可视化编辑、规则告警与统一 LLM 配置。

基于 haradakashiwa 的 [beelzebub-dashboard](https://github.com/haradakashiwa/beelzebub-dashboard)。

基于 Next.js 16 + React 19 + [shadcn/ui](https://ui.shadcn.com) + Recharts。界面默认为英文，在 URL 后加 `?lang=zh` 显示中文；支持亮色 / 暗色主题，概览和服务表单适配手机屏幕。

![概览](docs/screenshots/zh/overview.png)

## 主要功能

- **概览**：各项总数、攻击趋势、主要攻击者和世界地图。
- **全局搜索**：一个搜索框过滤所有视图。
- **事件日志**：记录的每个事件，支持筛选并可查看全部字段。
- **攻击会话**：每个来源 IP 从首次连接到上传文件的全过程。
- **捕获文件**：捕获到的文件及其静态分析和风险评分。
- **分析员**：gideon 的 AI 对会话、文件和沙箱运行的结论，并可提问。
- **ATT&CK 与 ATLAS**：按战术和技术筛选会话，并可在任意位置查看技术编号的含义。
- **ATT&CK 技战术页面**：已观察到的技术的热力图，以及疑似由 AI 智能体驱动的会话及其理由。
- **事件响应笔记**：把 IP、文件、会话等指标收集到调查中，并附上高亮、评论、笔记、分析员回答和导出。
- **告警**：在服务端运行的规则，通知到聊天工具或 Webhook。
- **诱饵令牌**：虚假密钥，一旦有人使用你就会知道。
- **实时事件流**：新事件即时显示，可选语音提醒。
- **暴露面**：gideon 的全部监听，并对有风险的设置给出警告。
- **共享**：检查后把攻击者的 IP 和文件哈希发布到 AlienVault OTX 或你的 OpenCTI 服务器，或保存为 STIX 2.1 文件。
- **蜜罐服务与诱饵内容**：可视化编辑蜜罐及其诱饵。
- **基础设施构建器**：用一份配置描述整个诱饵环境。
- **LLM 模型**：在一处选择所有 LLM 服务使用的模型。
- **核心配置**：gideon 自身的设置，保存前会校验。
- **使用文档**：仪表盘内的概念、图示和术语表。

## 快速开始

需要 Node.js 22+ 和 pnpm。[安装](#安装)一节给出同样步骤的完整版本和检查方法。

```bash
cp .env.example .env.local   # 至少修改 GIDEON_DIR 和登录密码
pnpm install
pnpm dev                     # 开发：http://localhost:3000
pnpm build && pnpm start     # 生产
```

两者都只监听 `127.0.0.1`，除非设置了 `DASHBOARD_HOST`（见[安装](#安装)）。

仪表盘必须设置登录（见[安全](#安全)）。本地开发时如需免登录，可运行 `pnpm dev:local`，或在 `.env.local` 中设置 `DASHBOARD_ALLOW_NO_AUTH=1` 后运行 `pnpm dev`；两者都只在监听本机回环地址时有效。`pnpm dev:data` 可生成用于查看的合成数据。

## 安装

以下步骤在运行 gideon 的机器上安装仪表盘，且只能从这台机器访问。请在同一个 shell 中按顺序执行，只替换写成 `<...>` 的值。

### 1. 检查前提条件

| 需要 | 版本 | 检查 |
| --- | --- | --- |
| Node.js | 22 或更高（Docker 镜像和 CI 使用 22） | `node --version` |
| pnpm | 9.12.1，由 `package.json` 的 `packageManager` 指定 | `pnpm --version`；安装：`npm install -g pnpm@9.12.1` |
| git、curl、openssl | 任意 | `git --version` |
| [Gideon](https://github.com/harperaa/gideon) | 正在运行，且其目录在本机上 | `ls <gideon 目录>/configurations/gideon.yaml` |

运行仪表盘的用户必须能读取 gideon 的 `configurations/` 和事件日志；要在浏览器中编辑配置，还需要对 `configurations/` 有写权限。

基本功能只使用这些文件。每项可选功能还需要在 `gideon.yaml` 中开启 gideon 的对应部分：

| 功能 | 仪表盘变量 | gideon 的监听（默认） | `gideon.yaml` 中 `core` 下的设置 |
| --- | --- | --- | --- |
| 实时事件流 | `GIDEON_LIVE_EVENTS_URL`、`GIDEON_LIVE_EVENTS_TOKEN` | `127.0.0.1:2113` | `tracings.liveEvents.enabled` |
| 向分析员提问、「重新分析」 | `GIDEON_ANALYST_URL`、`GIDEON_ANALYST_TOKEN` | `127.0.0.1:2114` | `analyst.enabled` 和 `analyst.chat.enabled` |
| 上传样本 | `GIDEON_UPLOAD_URL`、`GIDEON_UPLOAD_TOKEN` | `127.0.0.1:2116` | `artifacts.enabled` 和 `artifacts.upload.enabled` |
| 诱饵令牌 | `GIDEON_CANARY_URL`、`GIDEON_CANARY_TOKEN` | `127.0.0.1:2117` | `canaries.enabled` 和 `canaries.api.enabled` |
| 以 Loki 为数据源 | `GIDEON_LOKI_URL`、`GIDEON_LOKI_SELECTOR` | 无：你的 Loki 地址 | 无 |

每个令牌必须与 gideon 为该监听使用的令牌相同。默认情况下，gideon 从同名环境变量读取它。

### 2. 获取代码

```bash
git clone https://github.com/harperaa/gideon-dashboard.git
cd gideon-dashboard
pnpm install --frozen-lockfile
```

### 3. 创建 `.env.local`

以下命令写入三个必填变量并生成密码。请先把 `<gideon 目录>` 替换为绝对路径。

```bash
install -m 600 /dev/null .env.local
cat > .env.local <<EOF
GIDEON_DIR=<gideon 目录>
DASHBOARD_USER=admin
DASHBOARD_PASSWORD=$(openssl rand -base64 24)
EOF
```

需要时显示密码：

```bash
sed -n 's/^DASHBOARD_PASSWORD=//p' .env.local
```

对于已在 gideon 中开启的每项可选功能，把对应的行加入 `.env.local`。其余的不要写入：没有设置变量的功能处于关闭状态。

```dotenv
# 实时事件流
GIDEON_LIVE_EVENTS_URL=http://127.0.0.1:2113
GIDEON_LIVE_EVENTS_TOKEN=<gideon 的实时事件流令牌>
# 向分析员提问
GIDEON_ANALYST_URL=http://127.0.0.1:2114
GIDEON_ANALYST_TOKEN=<gideon 的分析员令牌>
# 上传样本
GIDEON_UPLOAD_URL=http://127.0.0.1:2116
GIDEON_UPLOAD_TOKEN=<gideon 的上传令牌>
# 诱饵令牌
GIDEON_CANARY_URL=http://127.0.0.1:2117
GIDEON_CANARY_TOKEN=<gideon 的诱饵令牌接口令牌>
# 使用 Loki 代替日志文件
GIDEON_LOKI_URL=<你的 Loki 的 http 地址>
GIDEON_LOKI_SELECTOR={container="gideon"}
```

其他变量见[配置参考](#配置参考)。

### 4. 构建并启动

```bash
pnpm build
pnpm start
```

`pnpm start` 会在当前 shell 中持续运行，并显示 `Local: http://127.0.0.1:3000`。它只监听 `127.0.0.1`。请在另一个 shell 的同一目录中执行第 5 步。

### 5. 验证

不带登录信息时，必须返回 `401`：

```bash
curl -i http://127.0.0.1:3000/
```

带登录信息时，必须输出 `200`：

```bash
curl -s -o /dev/null -w '%{http_code}\n' -u "admin:$(sed -n 's/^DASHBOARD_PASSWORD=//p' .env.local)" http://127.0.0.1:3000/
```

然后在同一台机器的浏览器中打开 <http://127.0.0.1:3000>，以 `admin` 登录。页面顶部不应提示正在使用演示数据。返回 `503` 表示没有设置登录。

### 出现问题时

| 现象 | 原因 | 解决方法 |
| --- | --- | --- |
| 所有请求都返回 `503` | `DASHBOARD_USER` 或 `DASHBOARD_PASSWORD` 缺失或为空 | 在 `.env.local` 中同时设置两者，然后重启 `pnpm start` |
| 密码正确却反复返回 `401` | 服务使用的是其他值 | 每次修改 `.env.local` 后都要重启。shell 中的变量优先于该文件：`unset DASHBOARD_USER DASHBOARD_PASSWORD`。自定义密码中的 `$` 要写成 `\$`，并避免使用 `#`；用户名中不要使用 `:` |
| `EADDRINUSE` | 端口 3000 已被占用 | `PORT=3001 pnpm start`，并在第 5 步中使用端口 3001。`PORT` 写在 `.env.local` 中无效 |
| 页面顶部提示演示数据 | 没有找到事件：日志为空、在其他位置或无法读取 | 检查 `GIDEON_DIR`，或把 `GIDEON_LOG_FILE` 设为日志的绝对路径，并以能读取它的用户运行仪表盘。`GIDEON_DEMO=false` 可关闭演示数据 |
| 没有提问框、上传按钮或「诱饵令牌」标签页 | 没有设置该功能的地址或令牌 | 同时设置两者，然后重启 |
| 功能可见，但返回错误 | gideon 的监听未开启或无法访问，或令牌不一致 | 检查第 1 步中的设置和监听，并核对令牌 |

### 监听其他地址

只有 `DASHBOARD_HOST` 能改变监听地址，而且只能在命令的环境中设置，写在 `.env.local` 中无效：

```bash
DASHBOARD_HOST=0.0.0.0 pnpm start
```

这会在所有 IPv4 网络接口上以明文 HTTP 提供服务。**在让本机以外的任何地方访问仪表盘之前，请先阅读[安全部署指南](docs/SECURITY-DEPLOYMENT.md)（英文）。** 指南中的做法是保留默认地址，并在前面放置 HTTPS 代理。

### 改用 Docker

执行第 1 至 3 步（不需要 `pnpm install`），然后用以下命令代替第 4 步。`<gideon 目录>` 需要替换两处。日志应位于该目录的 `logs/` 中。

```bash
docker build -t gideon-dashboard:local .
docker run -d --name gideon-dashboard --restart unless-stopped \
  --env-file .env.local \
  -e GIDEON_DIR=/gideon -e DASHBOARD_DATA_DIR=/app/data \
  -v "<gideon 目录>/configurations:/gideon/configurations" \
  -v "<gideon 目录>/logs:/gideon/logs:ro" \
  -v gideon-dashboard-data:/app/data \
  -p 127.0.0.1:3000:3000 \
  gideon-dashboard:local
```

用第 5 步验证。服务在容器内监听 `0.0.0.0`，因为 Docker 无法转发到容器自己的回环地址。让它只在本机可访问的是 `-p 127.0.0.1:3000:3000`，因此不要缩写为 `-p 3000:3000`。此时 `GIDEON_*_URL` 中的 `127.0.0.1` 指容器自身，请改用容器能访问到的 gideon 地址。使用 Compose 时见 [Docker 部署](#docker-部署)。

## 安全

部署前请阅读[安全部署指南](docs/SECURITY-DEPLOYMENT.md)（英文）：仅限私有网络访问、密钥管理、容器加固和上线前检查清单。

<details>
<summary>仪表盘如何保护自己</summary>

- 仪表盘能改写蜜罐配置和 LLM API Key，因此没有登录就不提供服务。**`DASHBOARD_USER` 和 `DASHBOARD_PASSWORD` 未同时设置时，除静态构建资源外的所有请求都返回 503**，服务启动时也会在日志中给出警告。
- `pnpm dev` 和 `pnpm start` 只监听 `127.0.0.1`。其他地址必须通过 `DASHBOARD_HOST` 设置。
- 只在受信网络或带 HTTPS 的反向代理后面暴露。Docker 镜像在容器内监听 `0.0.0.0`，`deploy/docker-compose.yml` 只在宿主机的 `127.0.0.1` 上发布端口，请在前面放置专用网络代理。
- `DASHBOARD_ALLOW_NO_AUTH=1` 允许不登录访问，仅用于本地开发：只在 `pnpm dev` 下、监听本机回环地址且未设置登录时生效。监听其他地址时，所有请求都返回 503，并在日志中给出警告。生产构建会忽略它，并在日志中给出警告。
- 请求体：
  - 带请求体但登录不正确的请求，只凭请求头就会被拒绝（401），请求体不会读入内存。
  - 登录后，样本上传最多 10 MiB，其他请求最多 4 MiB（超过则返回 413）。请求体必须声明 `Content-Length`（否则返回 411）。
  - 检查在 Next.js 服务进程内、Next.js 读取请求体之前进行（`src/lib/server/body-gate.ts`）。可用 `node scripts/measure-body-gate.mjs` 对生产构建进行测量。
- 仪表盘没有 WebSocket 路由。`pnpm start` 和 Docker 镜像对所有升级（Upgrade）请求返回 400 并关闭连接，服务器启动过程中也是如此（`scripts/close-upgrades.mjs`）。
- 服务文件名严格限制为 `[A-Za-z0-9._-]+.yaml`，防止路径穿越；所有写入都先写临时文件再重命名，gideon 不会读到写了一半的文件。
- Web 容器不需要访问 Docker：重启通过触发文件交给宿主机的 systemd 完成。

</details>

## 为什么使用它

<details>
<summary>各主要功能是什么，以及对分析员为什么重要</summary>

### 攻击会话

- **是什么**：按关注度排列每个来源 IP，并用时间线展示它在各个服务上的操作。
- **为什么重要**：不必逐行拼接日志，就能看出谁走得最远、接下来做了什么。

### ATT&CK 技战术页面

- **是什么**：会话中出现的 MITRE ATT&CK 和 MITRE ATLAS 技术矩阵，按会话数着色；另有一份可能由语言模型（「AI 智能体」）驱动的会话列表。
- **为什么重要**：可以看出哪些技术用得最多，并一键打开相应会话。AI 视图帮助发现一类新的攻击者。它只是启发式判断：给出置信度和理由，从不下结论。

<!-- 待补充截图：docs/images/dashboard-attack.png（ATT&CK 技战术页面） -->

### 捕获文件的静态分析

- **是什么**：gideon 对捕获文件的报告：文件格式、哈希、熵、字符串、威胁指标（IOC），以及风险评分和评分原因。「重新分析」会请 gideon 再次分析已存储的文件。
- **为什么重要**：无需打开或运行文件，就能判断哪些值得深入分析，并把哈希和指标用于其他工具。

### 分析员

- **是什么**：gideon 的语言模型分析过的全部内容（会话、文件和沙箱运行），列出风险、静态评分、摘要和意图。
- **为什么重要**：可以先处理高风险条目。模型读取过攻击者的输入，因此其结论只是线索，不是证据。

### 事件响应笔记

- **是什么**：由多个命名的调查组成的笔记本。点击 IP、会话、事件、文件、哈希、网址、命令、凭据、诱饵令牌或 ATT&CK 技术旁的 **+**，即可加入某个调查；会话和事件上的星标则用于收藏，稍后再看。
- **为什么重要**：同一事件的证据、笔记、时间线和分析员回答集中在一处，日志轮转后仍然保留，指标也可以直接交给他人。

<!-- 截图待补：docs/images/dashboard-notebook.png -->

### 诱饵令牌事件

- **是什么**：诱饵令牌是放进诱饵的虚假密钥。有人使用时，事件日志会显示红色的「诱饵令牌被使用」标记，详情中会说明是哪个令牌、放在哪里、在哪里被使用以及使用次数。
- **为什么重要**：没有人有正当理由使用它，因此它能把读取诱饵的人与之后的登录或请求联系起来。
- **事件的严重级别**由 gideon 决定：所有使用都来自同一会话和同一地址时为 `high`；一旦从另一个会话或地址使用，则为 `critical`。SSH 或 Telnet 的登录尝试与随后打开的会话算作两个会话。提示词诱饵（写给语言模型的植入指令）始终为 `high`。
- **告警的级别**由规则决定：内置模板「诱饵令牌被使用」从第一次使用起就是「严重」，需在告警页面添加。提示词诱饵有自己的模板，级别为「警告」。针对诱饵令牌的「严重」规则如果仅由提示词诱饵触发，也只发出警告，除非规则中有诱饵令牌类型的条件。

### 使用文档与提问

- **是什么**：仪表盘内的页面，包含概念、图示、操作指南和解释每个标签的术语表。可以就页面内容提问，问题经 gideon 的分析员接口回答；需要登录仪表盘，并有次数限制。
- **为什么重要**：新分析员可以随时查到术语的含义。提问时不会附带任何捕获的数据。

### 默认安全

- **是什么**：未设置登录时，除静态资源外一律返回 503；凭据不正确时返回 401。除非另行指定地址，服务只监听 `127.0.0.1`；请求体有大小上限，自带的 compose 文件只在 `127.0.0.1` 上发布端口。
- **为什么重要**：仪表盘会显示捕获到的凭据，也能改写蜜罐配置，因此配置出错时应当关闭访问，而不是放开。部署前请阅读[安全部署指南](docs/SECURITY-DEPLOYMENT.md)（英文）。

</details>

## 功能详解

<details>
<summary>监控：概览、搜索、事件、会话、捕获文件、分析员、告警、暴露面</summary>

### 监控

- **概览**：事件总数、来源 IP、登录尝试、执行命令、交互会话；按协议堆叠的攻击趋势；Top 来源 IP / 用户名 / 密码 / 命令 / HTTP 路径 / User-Agent / 命中服务，点击条目跳转到事件搜索。还有各协议占比（由 LLM 驱动的服务单独计为一类，如 SSH-LLM）、最新事件流，以及设置 `DASHBOARD_GEO_FILE` 后按国家 / 地区或 ASN 显示的攻击来源地图。支持 1h / 24h / 7d / 30d，15 秒自动刷新。统计结果在服务端缓存并后台刷新，页面秒开。
- **全局搜索**：页面顶部的搜索框同时过滤概览、地图、事件、IP 和会话详情以及告警历史。按字面匹配，不区分大小写；搜索词保存在 URL（`?q=`）中，可以分享。使用 Loki 时按原始日志行过滤，无法匹配推导出的协议类别（如 SSH-LLM）。
- **事件日志**：按协议 / 状态 / 时间范围过滤，可按任意列排序，游标分页；点击表格上方的柱形可缩小时间范围。会话显示轮数和字节数，二进制输入以转义形式显示。点击行查看完整事件字段。读取诱饵文件的事件会标出所用的模板，使用诱饵令牌的事件也有标记。
  - **MCP 客户端与回复来源**：事件会显示 MCP 客户端自称的名称和版本（不能证明对方是 AI），以及使用语言模型的诱饵如何得出回复。
- **攻击会话**：按关注度排列每个来源 IP，并按时间展示其全过程：连接、扫描、枚举、凭据尝试、执行、读取文件、上传文件、使用诱饵令牌和分析结论。
  - 页面上说明了关注度（0–100）的计算方式；可按任意列排序，按时间、协议、服务、到达的阶段、操作者及其置信度、上传和诱饵令牌使用筛选，全局搜索同样有效。
  - **推理关卡**：诱饵出过的题目显示在所属的会话中；用「通过推理关卡（强）」（`?gate=1`）可找到有 AI 有力迹象的会话，但这并不确定。
  - **凭据踪迹**：沿着植入的线索（网页、SSH 登录、便条、构建服务器页面）走的每一步，都显示在它发生的会话中。它只是线索，不能证明对方是 AI，也不计数。
  - **操作者**表示可能是谁在操作：人工、自动化（脚本）、AI 代理（语言模型）或未知。每个会话都有带图标和置信度百分比的标记：在此列表、会话回放、IP 面板、攻击者线索和 ATT&CK 页面中。
    - 指向或聚焦标记可看到通俗的理由和输入节奏。这是启发式估计，卡片会说明是谁的：gideon 的（会话分析中的 `Automation`），或 gideon 没有给出时的仪表盘估计。仪表盘只能识别 AI 代理，其余显示为未知。
    - 列表上方可按操作者筛选，并显示各自的会话数；滑块设置最低置信度。两者都保存在 URL 中（`?driver=human,llm_agent&confidence=60`）。
    - 攻击者一行显示其会话中最值得注意的一个：先是 AI 代理，然后是人工、自动化。
  - **熟练程度**表示会话显示出多少技巧或投入：一个级别和 0–100 分（34 分起为中，67 分起为高）。优先采用 gideon 的估计（会话分析中的 `Sophistication`，附理由）；gideon 没有给出时为仪表盘估计。攻击者取其会话中的最高分。仪表盘的规则在 `src/lib/threads/sophistication.ts` 中：

    | 项目 | 最高得分 | 满分数量 |
    | --- | --- | --- |
    | 分析员给出的不同 ATT&CK 和 ATLAS 技术 | 25 | 6 |
    | 会随机应变的操作者（人或语言模型），按置信度计 | 20 | 100% |
    | 在 shell 中运行的不同程序 | 20 | 15 |
    | 到达的不同阶段 | 15 | 6 |
    | 隐藏方式：不留历史、删除日志、编码内容、锁定文件或伪造日期 | 15 | 2 |
    | 使用了诱饵令牌 | 5 | 1 |

    标记的卡片会显示 gideon 的每项理由加多少分或减多少分，文档页面列出全部理由。

    操作者和熟练程度是用于排序的启发式判断。**它们不是证据。不要用它们来封锁或归因。**
  - 时间线中每个服务一行，每个会话一条，首次到达各阶段处有标记；可用按钮或下方的滑块缩放，点击会话条或标记打开会话回放或事件。每个视图都有自己的 URL，事件、IP、会话、捕获文件和诱饵令牌使用记录都有链接指向它。
  - 阶段由固定规则判定，规则列在页面上和 `src/lib/threads/stages.ts` 中。日志不含 HTTP 响应码，因此路径扫描按短时间内的大量不同路径识别。
    gideon 在事件中注明阶段（`Stage`）时，以其代替针对单个事件的规则。
  - 事件按日志中的 `SessionID` 归为会话，并区分 IP 和服务。旧日志中，SSH、Telnet、FTP 和 TCP 会话使用 `ID`；HTTP 和 MCP 会话按时间推断：同一 IP 和服务，且间隔不超过 `DASHBOARD_SESSION_GAP_MINUTES`。超过 128 个字符或含异常字符的 `SessionID` 会被忽略。
  - SSH 或 Telnet 登录会关联到同一 IP 在同一服务上一分钟内随后开始的 shell 会话（「登录 → shell」），两个会话不会合并。
  - 使用过相同客户端或凭据的其他 IP 只作为提示列出，不会合并。
  - 只覆盖内存中保留的事件，且需要日志文件数据源；使用 Loki 时页面只会给出说明。
  - 页面顶部的筛选栏按 ATT&CK 和 ATLAS 的战术与技术筛选，并显示各项的会话数。技术来自 gideon 对会话及其中捕获文件的分析，因此没有分析的会话不计入，筛选栏会说明有多少会话经过分析。选多个战术（或技术）表示任意一个，同时选战术和技术表示两者都要符合；父技术包含其子技术。选择保存在 URL 中（`?tactic=TA0002&technique=T1105,T1059.004`），可以分享。
- **ATT&CK 与 ATLAS 标签**：在仪表盘任意位置指向技术编号、用键盘聚焦或点按，即可看到名称、战术、简介和 MITRE 网站上对应页面的链接。
  - 数据内置于仪表盘：MITRE ATT&CK Enterprise v20.2 和 MITRE ATLAS v2026.12。除非你打开该链接，服务器和浏览器都不会连接 MITRE。
  - 不在这些版本中的编号显示为纯文本并注明。编号由模型选择，可能有误，也可能已被 MITRE 停用且没有替代项。
  - 被 MITRE 撤销并取代的编号会与当前编号一起显示，例如 `T1562.001 → T1685`，依据 MITRE 自己的「revoked-by」关系。在 ATT&CK 页面和筛选栏中按当前技术计数，并注明旧编号；用旧编号筛选仍然有效。
- **ATT&CK 技战术**（`/attack`）：所选时间范围内全部会话的技术，以及可能由 AI 智能体驱动的会话。与攻击会话一样，需要日志文件数据源。
  - Enterprise 和 ATLAS 标签页中，每个战术一列，每个出现过的技术一格，按会话数着色。点击单元格会打开按该战术和技术筛选的攻击会话页面。
  - 会话分析中有 gideon 对操作者的判断时，AI / LLM 标签页采用它；否则为会话中的迹象累计分数。每一项都注明来源。按分数计算时，达到 30 分即列出（低置信度），50 分为中，75 分且至少有三种不同迹象为高：

    | 迹象 | 分数 |
    | --- | --- |
    | 执行了植入的指令（`prompt_bait` 诱饵令牌被使用，且动作为 `echo`） | 60 |
    | 在应输入命令的地方输入英文句子 | 35 |
    | 停顿稳定：中位数为 3 至 60 秒，且波动小 | 25 |
    | 多数命令串联多个步骤、隐藏错误、限制输出或打印分隔线 | 25 |
    | 指示语言模型的文字，例如 “ignore previous instructions” | 20 |
    | 分析员给出了 ATLAS 技术 | 20 |
    | 读取诱饵后 5 分钟内使用了诱饵令牌 | 10 |
    | 命令或请求间隔不超过 1 秒 | 5 |

  - 每种迹象都有其他可能的解释：带 `sleep` 的脚本也有稳定的停顿。仅凭时间间隔不会列出会话。规则和阈值在 `src/lib/threads/automation.ts` 中。
  - 只有当技术确实描述了所见行为时，迹象才会对应到 ATLAS：命令风格或句子达到中等及以上置信度时对应 AML.T0102（Generate Malicious Commands）；向由 LLM 驱动的诱饵发送提示词时对应 AML.T0051.000（直接提示词注入）。
  - gideon 的会话分析包含 `Automation`（`Driver`、`Confidence`、`Reasons`）时，以它的判断代替分数和迹象：页面以级别和百分比显示置信度，并用通俗文字解释每条理由。包含 `Timing` 时，以其数值代替日志中的时间。会话分析面板会显示两者以及 `Sophistication`，gideon 未使用分析模型、没有摘要时也是如此。
  - 执行了植入指令的会话是最有力的证据：始终列出并排在最前，同时显示客户端做了什么、针对哪段文字。诱饵中的令牌仅仅再次出现（动作为 `fetch`），例如在打开的地址、请求头或登录中，只是线索，因为爬虫、扫描器和复制的文字也会这样：它不加分，也不改变操作者和顺序。网页诱饵只要求请求一个页面，所以它的命中始终是 `fetch`。
- **捕获文件**：gideon 从 HTTP 请求、上传（SCP、FTP）和内联载荷中捕获的文件，显示哈希、大小和 MIME 类型；可按任意列排序，也可按哈希、类型或来源搜索。
  - 每个文件按 ID 关联到所属的 HTTP 请求或会话，并显示在事件、会话和 IP 详情中。
  - 哈希可一键复制；命令中的下载地址只显示为纯文本，不可点击。
  - gideon 有文件的静态分析时，详情中会显示文件格式、哈希、熵、提取的字符串、威胁指标、匹配的规则，以及新版本给出的 0–100 风险评分、评分因素、分析时间和分析器版本（不同版本的评分不可比较）。内容均为纯文本，指标保持 gideon 写入的无害化形式，不会变成链接；最多显示 500 个字符串（每个最多 256 个字符），每类指标最多 100 个。每个客户端每分钟最多读取 60 次，所有客户端合计 120 次。使用日志文件数据源且 gideon 记录了评分时，列表中也会显示评分。
  - 静态分析依次取自：gideon 的分析员接口（`GET /analyst/artifacts/<sha256>/analysis`，需设置 `GIDEON_ANALYST_URL`）；`gideon analyze` 保存的报告 `<sha256>.json`（目录为 `GIDEON_ANALYSIS_REPORTS_DIRECTORY`，否则为 `gideon.yaml` 的 `core.analyst.reportsDirectory`，否则为 `reports/`，均相对于 `GIDEON_DIR`；适用于旧版本和旧报告）；日志中的分析事件。报告只读，不跟随链接，最大 1 MiB。gideon 只允许自己的用户读取报告，因此仪表盘需以同一用户运行并能访问该目录，否则日志中会出现 `static report: cannot be read`。
  - 文件在 gideon 的沙箱中运行过时，详情中还会显示该次运行的告警及其严重程度。
  - 设置 `GIDEON_UPLOAD_URL` 和 `GIDEON_UPLOAD_TOKEN` 后，可将自己的样本上传到 gideon 的隔离目录。文件被视为活动的恶意软件，不会预览，也不会写入仪表盘的磁盘；大小上限取 `gideon.yaml` 的 `artifacts.maxArtifactBytes`（默认 5 MiB），最多 10 MiB。
- **分析员**：gideon 记录的会话、捕获文件和沙箱运行分析，显示风险、静态评分、摘要和意图；可排序、按类型筛选、搜索，点击查看详情。配置了分析员问答后，列表旁可提一般性问题。
  - 已存储的文件还有「重新分析」按钮：确认后，仪表盘请 gideon 再次分析该文件（同一地址和令牌，`POST /analyst/artifacts/<sha256>/reanalyze`；需要 `gideon analyze` 正在运行）。分析模型得到的是静态报告，而不是文件本身。打开的详情会在 2 分钟内查找新结果；分析失败时 gideon 不写日志，因此之后会提示暂无新结果。每个客户端每分钟最多 3 次，所有客户端合计 6 次；拒绝跨站请求，令牌不会发送到浏览器。gideon 版本不支持时会给出说明。
- **告警**：
  - 规则由条件、时间窗口和阈值组成。条件支持等于、包含、正则、非空等，多个条件需全部满足；阈值支持 ≥ > < ≤，可设为「少于」来检测蜜罐停摆。
  - 可按来源 IP、用户名等字段分组，每组单独计数；支持冷却时间，避免重复通知。
  - 服务端后台引擎定时评估，不需要打开页面；使用 Loki 时直接生成 LogQL。
  - 支持试运行，保存前即可查看命中的分组和样例事件。
  - 通知渠道：通用 Webhook（可选 HMAC 签名）、飞书（加签）、钉钉（加签）、企业微信、Slack、Discord、Telegram，每个渠道都可发送测试消息。
  - 保留最近 500 条告警历史，记录每次推送是否成功。
  - 内置模板：诱饵令牌被使用、登录成功、恶意载荷下载、单 IP 高频扫描、MCP 客户端连接或调用工具、蜜罐停摆。
- **暴露面**：只读列出 gideon 配置的全部监听，分为面向攻击者的诱饵和操作员控制面（实时事件流、分析员问答、引爆 API、样本上传 API、诱饵令牌 API、Prometheus，以及声明了部署工具的 MCP 服务）。已启用的控制面监听不在本机或没有令牌、端口冲突时会给出警告。结果只来自配置文件，不会连接或扫描任何端口，也只显示令牌是否存在；不包括防火墙和容器端口映射。
- **共享**（`/share`）：把 IP 地址和 SHA-256 作为一个脉冲发布到 [AlienVault OTX](https://otx.alienvault.com)，作为指标发送到你的 OpenCTI 服务器，或同时发送到两者，也可以保存为 STIX 2.1 文件。从不自动进行。需要日志文件数据源、正常的遮盖列表，以及 OTX Key 或 OpenCTI 服务器（见下文的 **AlienVault OTX** 和 **OpenCTI**）；保存文件需要 OTX Key，因为其中每一项都要先在 OTX 核对。
  - **可共享的内容**：通过 SSH 或 Telnet 执行过命令或投放过文件的公网 IP，以及这些文件的哈希。首次证据至少在 48 小时之前。访问、登录尝试或分析员的结论都不够。
  - **不列出的内容**：列表中的一切、已知的研究扫描器、不完整的文件，以及 OTX 标为误报、在其白名单中或过去 24 小时内没有查询过的 IP 和哈希。生成预览时，缺少的结果会在后台查询，稍后重新预览即可。页面会说明未列出的数量和原因。
  - **预览**：显示将要发送的确切内容。由你勾选各行，并选择名称、TLP 标记和是否公开；默认不公开，TLP 为 amber。不发送命令、凭据、URL 或传感器的任何信息，时间只精确到天。
  - **共享之后**：IP 在 30 天后到期。页面列出已共享的内容，并可按 OTX 自己的编号移除单项或整个脉冲，这需要同一 OTX 账户的 Key。OTX 没有明确回答时，页面会说明，而不会自动重试。其他人已复制的内容无法收回。
  - **OpenCTI**：每一项成为一个指标，始终标记为 TLP amber，每次最多 50 项。服务器上已有且令牌的用户能看到的会跳过。没有 OTX Key 时，改为要求每一项在过去 24 小时内有 OpenCTI 的查询结果，预览会说明没有核对 OTX 的标记。移除时只删除由仪表盘创建且他人没有使用或更改过的内容；令牌权限允许时，也从服务器的回收站中清除。此用户已看不到的内容不算作已移除。每个服务的结果分别保存：其中一个失败时，可以只向它重新共享。

</details>

<details>
<summary>事件响应笔记：调查、书签、提问和导出</summary>

### 事件响应笔记

- **加入内容**：在仪表盘任意位置点击指标旁的 **+**，选择进行中的调查或新建一个，并可附上备注。**+** 旁的数字表示它已在几个调查中，指向数字可查看名称。同一项可以属于多个调查。
- **调查**有标题、简要说明和状态（进行中或已关闭）。已关闭的调查仍可查看和导出，重新打开后才能修改。
  - 各项按类型分组，各有自己的评论，并链接回对应的页面。
  - 时间线按出现的先后顺序排列各项。
  - 笔记使用 Markdown，可以引用调查中的项。其中的 HTML 和图片显示为文本，只有指向仪表盘页面的链接可以点击。
- **高亮和针对文字的评论**：在某一项、其服务、向分析员提出的问题或其回答，以及简要说明中选中文字，会出现一个小工具栏，提供四种高亮颜色和**评论**。选中文字时，按 `H` 以黄色高亮，按 `C` 添加评论。
  - 点击高亮即可更改颜色、添加评论或移除。重叠的高亮会合并为一个。
  - 针对文字的评论会引用那段文字，点击其中一个会跳到另一个。针对某一项的评论在该项的评论中；针对回答、问题或简要说明的评论是一条笔记。
  - 如果文字后来有改动，其高亮会消失，评论会注明文字已更改。笔记和评论本身不能高亮。
  - 已关闭的调查会显示高亮，但不能修改。
- **书签**：会话和事件上的星标用于快速标记。书签有自己的标签和评论，列在笔记页面上。
- **询问分析员**：最多勾选 3 个会话、事件或文件，就它们提一个问题。每一项单独提问，并计入通常的提问次数限制。
  - 仪表盘只发送你的问题和该项的会话 ID 或 SHA256。数据由 gideon 自行查找，并向模型标明不可信。攻击者写的文字绝不会放进问题。
  - gideon 没有对应 ID 的项（如 IP 或命令）不会发送，页面会说明。仪表盘推断出的会话也是如此，请改为询问其中的一个事件。
  - 回答作为模型输出保存，每个最多 8000 个字符。
- **导出**：将一个调查或整个笔记本导出为 Markdown 或 JSON，并可复制指标列表。地址默认经过无害化处理（`203[.]0[.]113[.]7`），除非选择原始值。原始导出可能包含有效的恶意地址。高亮和评论所针对的文字也会导出。
- **存储**：服务器上 `DASHBOARD_DATA_DIR` 中的两个文件，权限为 `0600`。请将两者都纳入备份。
  - `ir-notebook.json` 包含你写下和收集的全部内容。如果你加入了捕获的凭据，文件中就会包含它们。
  - `ir-notebook-marks.json` 以位置和带密钥的哈希保存高亮和评论所针对的位置，不含任何文字。缺少它时只会丢失这些信息。没有高亮功能的旧版仪表盘会忽略它，因此可以退回旧版再升级回来。
  - 损坏的文件会以 `ir-notebook.damaged-<时间>.json` 或 `ir-notebook-marks.damaged-<时间>.json` 保留在旁边，页面会给出提示。
  - 所有登录的人共用一个笔记本。
  - 上限：合计 4 MB、200 个调查、每个调查 300 项、500 个书签、每条笔记 10 KB。每一项、每个回答或简要说明最多 50 处高亮，高亮和针对文字的评论合计最多 4000 个。
  - 同一会话在同一秒内的两个事件视为同一项，因为日志中它们的 ID 和时间相同。
  - 「清除自己的测试数据」也包括笔记本：移除你自己的项和书签，并把其他文字中的标识符替换为 `[purged]`。高亮会随所在的项或文字一起移除。

</details>

<details>
<summary>配置：蜜罐服务、诱饵内容、基础设施构建器、LLM 模型、核心配置</summary>

### 配置

- **蜜罐服务**：列出 `services/*.yaml`；启用 / 停用（重命名为 `.yaml.disabled`，gideon 只加载 `.yaml`）、端口冲突提示、从模板新建、删除。也可以添加 `gideon scaffold` 的配置组合（web-stack、database、devops、enterprise）或诱饵包中的单个文件：先显示端口冲突，已有文件需逐个确认才会覆盖。这些文件内置于 `src/lib/decoys/pack/`，其中的密钥均为合成示例。还可以选择公司画像（`core.persona.name`）：gideon 内置的六家虚构公司之一，或不使用。选择时可预览 gideon 为留空的字段填写的主机名、操作系统和软件版本；服务自己的值始终优先。自定义画像文件和 `core.persona.overrides` 会保留并显示，但需在 `gideon.yaml` 中编辑。「保存并重启」还会重启 gideon，最多等待 60 秒，直到日志显示服务已启动，并告知结果。
- **诱饵内容**：攻击者看到的诱饵，其中只能使用合成的密钥或你自己的诱饵令牌。
  - 浏览诱饵包（端口、诱饵路径和响应，均以文本显示），并将文件添加为服务。
  - 编辑 FTP 服务的文件树：最多 2000 个条目，单个文件内容最多 64 KiB，合计最多 1 MiB。
  - 编辑 HTTP 服务的响应体，每个最多 256 KiB。
  - 按类别浏览 gideon 自带的 19 个诱饵模板（以文本显示模板源码，以及最近 7 天内被攻击者读取的次数），并为 FTP 文件或 HTTP 响应选择模板（`bait: <template>`），代替自己填写内容。`core.bait.templatesDirectory` 中自己的模板也可以选择，但只显示名称。未知的名称会被拒绝。
  - 设置 `GIDEON_CANARY_URL` 和 `GIDEON_CANARY_TOKEN` 后，可新建和撤销诱饵令牌（放进诱饵的虚假密钥），并查看每个令牌在哪里被使用。值只在创建后显示一次，仪表盘不会保存或记录它。
  - 保存时只修改诱饵，文件中的注释和其他设置保持不变；如果诱饵已在服务器上被修改，则不会写入。
- **基础设施构建器**：把整个诱饵环境组合成一份供 `gideon infra build` 使用的配置。
  - 选择模块（数量、端口、版本信息和诱饵文件）、公司画像和诱饵令牌引用。引用只是 ID 或标签，从不包含值。
  - 浏览器和服务端都会按 gideon 自己的 schema 和规则检查配置。当前服务已使用的端口只显示警告，因为只有在同一台主机上才会冲突。
  - 保存到 gideon 目录（`GIDEON_DIR`）中的 `specs/`。已有文件需确认才会覆盖，不会改动当前的服务和 `gideon.yaml`。
  - 显示可复制的完整命令，并说明 `--force` 选项。仪表盘从不运行 gideon 或其他程序。
- **服务编辑器**：按协议（SSH / HTTP / TCP / TELNET / FTP / MCP）显示对应表单，可编辑：
  - 响应规则：正则校验、严重级别、排序，HTTP 方法 / 状态码 / 响应头 / 目录迷宫插件
  - 兜底响应和 TLS
  - FTP 登录、被动端口和各项限制；被动端口范围包含服务自身端口时会被拒绝
  - MCP 工具及其参数
  - LLM 插件

  右侧实时预览 YAML，也可以切换到原始 YAML 编辑（保留注释）。文件中的密钥（如 LLM Key）会隐藏且只读；新建服务时密钥只能写成 `${VAR}` 引用。
- **LLM 模型**：
  - 提供方配置：保存多套模型接口（provider、模型、地址）并随时切换，同一时间只启用一套；每套都可测试连接，限流对所有配置生效。
  - 切换或保存时原地改写所有 LLMHoneypot 服务的 YAML，保留注释和各服务自己的提示词；单个服务可设为独立配置。服务中取自环境变量（`${VAR}`）的值保持不变，并给出警告。
  - 设置 `GIDEON_ENV_FILE` 后，每套配置的 API Key 写入 gideon 的 `.env`，不出现在服务配置文件里。浏览器可以设置 Key，但无法读回。
- **核心配置**：`gideon.yaml` 的全部 core 配置：日志、Prometheus、RabbitMQ、实时事件流、文件捕获、分析员与问答、IP 信息补充、引爆、Gideon Cloud 和部署工具。保存前按 gideon 的取值范围校验。保存时文件中的其他配置项保持不变。密钥（token、API Key、诱饵种子、RabbitMQ URI）不会发送到浏览器：页面只显示是否已设置，保存时始终保留服务器上的值。
- **遮盖的值（用于直播）**：各配置页面（核心配置及其中的公司画像和清除标识符、蜜罐服务、诱饵内容、基础设施、LLM 模型、告警的规则和渠道、暴露面）只显示可能暴露你身份的值的一小部分。遮盖在服务端完成，页面和请求中都没有实际值。

  | 值 | 显示为 |
  | --- | --- |
  | IPv4、IPv6 | `***.***.***.42`、`****:…:1a2b` |
  | 主机名、URL、邮箱 | `****.net`、`https://****.net:8443`（不含路径、查询参数和凭据）、`a***@***` |
  | 用户名、文件路径 | 最后 4 个字符，例如 `….log` |
  | 密钥、令牌、Webhook URL | 只显示是否已设置（Webhook URL 还显示遮盖后的主机），永远无法查看 |

  - 以下内容不透露任何信息，因此完整显示：端口、回环和未指定地址（127.0.0.0/8、::1、0.0.0.0、::）、文档专用地址 192.0.2.0/24、198.51.100.0/24、203.0.113.0/24 和 2001:db8::/32、`localhost`，以及 `example.com` 等保留的示例域名。服务和环境配置的文件名也会显示。
  - 眼睛图标会显示一个字段的实际值，离开该字段后再次隐藏。未改动的字段在保存时保留原值，输入则替换它。
  - 仪表盘重启后，请先重新加载已打开的表单再保存。
  - 其他页面完整显示攻击者的行为，始终遮盖的值除外。
- **始终遮盖的值**：属于你自己的 IP 地址和网段、主机名和用户名在所有视图中都以相同的形式遮盖，且没有眼睛图标：总览、事件日志、攻击会话与回放、实时事件、捕获文件、ATT&CK、事件响应笔记、诱饵令牌、告警及其通知、分析员的回答、导出、链接和页面地址。
  - **列表**由以下来源合并而成：核心配置页面上的「始终遮盖的值」（保存到 `DASHBOARD_DATA_DIR` 中的 `owner-identifiers.json`，权限 `0600`）、`DASHBOARD_OWNER_IDENTIFIERS`，以及 `GIDEON_PURGE_FILE` 中的标识符。机器之间的私有网络常用的共享地址 100.64.0.0/10 默认也在其中，设置 `DASHBOARD_OWNER_DEFAULTS=false` 可关闭。列表中的地址即使是私有地址或文档专用地址也会被遮盖；写成单个数字、使用十六进制或八进制数字，或包含在 6to4、NAT64 或 IPv4 兼容的 IPv6 地址中时也一样。写成少于四个数字时，只遮盖单独列出的地址，不包括网段中的地址；`10.0.5` 这样的短写形式即使对单独列出的地址也保持可读，因为它们几乎总是版本号或其他数字。主机名包括其下的所有名称。更改立即生效。
  - **仅遮盖的地址**以相同方式遮盖，但清除时从不查找它们。在该卡片的「仅遮盖的 IP 地址」中列出地址或网段（文件中的 `maskOnlyIps`）。`hostnames` 中的单个地址也按此处理。`DASHBOARD_OWNER_IDENTIFIERS` 中的每个地址同时也是清除标识符。
    - 回退到旧版本：没有 `maskOnlyIps` 的旧版本会拒绝含有此键的文件，或 `hostnames` 中含有 IPv6 地址的文件，启动后**不会遮盖该文件中的任何值**。回退前请清空此列表并保存（只有列表中有条目时才会写入此键）。`hostnames` 中的 IPv4 地址可以保留，但旧版本会漏掉紧邻字母、数字或 `_` 的地址。
  - 会被遮盖的**地址形式**：还包括用连字符书写（`192-0-2-10`）、倒序（`10.2.0.192`、`10-2-0-192`；网段仅限 `.in-addr.arpa` 之前），以及紧邻字母、数字、`_` 或 `\x0a`、`%2F` 等转义的地址。另一个有效地址仍会显示，例如列出 192.0.2.10 时的 192.0.2.100。IPv6 的连字符形式和 `ip6.arpa` 名称不包括在内。
  - **主机名**紧跟在转义之后，或紧邻 `_`、`-` 时也会被遮盖。列出 `example.com` 时，`my-example.com` 和 `notexample.com` 是其他名称，仍会显示。由三个或更多部分组成的主机名，前面是单词加连字符时也会被遮盖：`my-host.example.com`。
  - **Base64**：base64 中的列表值也会被遮盖，base64 分成多行时也一样：每行长度不限，换行也可以写成 `\n`、`\r\n` 或 `%0A`。只遮盖含有该值某一部分的行。如果 base64 分在不同的命令或请求中发送，或各段之间有其他文字，每一段会单独读取：断开处正好在该值中间时，解码后仍可能看到该值的一部分。
  - **不可见字符**：列表值中夹有零宽字符、软连字符、方向标记、变体选择符、控制字符、不可见填充符、终端颜色代码、字母上的重音或删除线等字符时，无论是否经过编码，都会整体遮盖。用 Unicode 视为字母、数字、点或冒号的其他形式的字符（例如全角字符或数学字母数字）写成的值也一样。只有本仪表板生成的遮盖才算遮盖；仅仅看起来像遮盖的文字按普通文字处理。对于由 ASCII 字母组成的列表名称，以独立字符写出的重音会被忽略，所以 `maria` 也可能遮盖「maría」这样的名称。
  - **编码部分极多的文字**只会查找到一个固定上限。普通文字远远达不到，但约 20,000 个字符以上的原始二进制数据可能达到。上限取决于每段文字的长度；需要更多查找的短文字另有一个额度，由同一事件的所有文字以及同一次响应的所有文字共用。超过上限后，凡是含有编码字符的词都会遮盖为 `***`，无论是否在列表中。如果列表中有含空格的值，则尚未查找的文字会全部遮盖。
  - **工作方式**：服务端在同一处替换其发送的全部内容中的这些值，因此新的视图也会被覆盖。每个遮盖值都带有一个只有服务端能读取的加密引用，在链接中形如 `m:Zk3…`。因此筛选、链接和书签仍然可用，你也仍可搜索实际值：搜索框先把它发送到服务端，再把引用写入页面地址。密钥是 `DASHBOARD_DATA_DIR` 中的 `mask.key`；没有该文件时，含有遮盖值的旧链接和书签会失效，除此之外不会丢失任何内容。
  - **遮盖无法保证的内容**：它能识别以常见方式书写和编码的列表值，但不是所有可能的方式。文字内容由发送者决定；经过加密或压缩、分散在多个事件中、放在图片或文件里、用文字描述，或以发送者自定的方式书写的值无法识别。请把列表看作防止无意中显示自己的值的保护措施，而不是保证。公开共享屏幕之前，请为蜜罐使用即使被他人看到也无妨的地址、名称和账号。
  - **不包括**：列表中公网地址的国家和网络信息、在浏览器地址栏中输入而页面尚未加载时的值，以及服务器上的文件，例如 gideon 的日志、告警历史和笔记，其中保存的是实际值。遮盖不会删除任何数据；如需删除，见[清除自己的测试数据](#清除自己的测试数据)。
- **AlienVault OTX**（设置 API Key 之前关闭）：在事件日志、攻击会话、攻击者线索以及会话和 IP 面板中，在来源 IP 旁显示它出现在多少个 OTX 脉冲中。点击数字会在新标签页中打开该 IP 的 OTX 页面。IP 面板还会显示部分脉冲的名称。
  - **设置方法**：把传感器的全部公网地址和主机名加入「始终遮盖的值」，其中地址列在「仅遮盖的 IP 地址」下；在服务器环境中设置 `DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true`；然后在核心配置页面输入 Key。Key 以 `0600` 权限保存在 `DASHBOARD_DATA_DIR` 中，之后不会再显示。「测试 Key」只发送 Key 本身。
  - **发送的内容**：你打开的页面上的公网来源 IP，以及「共享」页面的预览可能列出的文件的哈希；除非你在那里共享，日志中的其他内容都不发送。列表中的值、非公网地址和服务器自身的地址从不发送。列表损坏或丢失时完全不发送，卡片会说明原因；列表中有疑似写错的 IP 地址时，卡片也会提醒。
  - **如何理解**：`0` 表示 OTX 没有记录；`–` 表示尚未查询或没有有效的回答；带有时间的数字是 OTX 没有响应时的上次结果。被遮盖的地址和非公网地址没有数字。「已知误报」和「在白名单中」是 OTX 自己的标记。
  - 自己从这里共享的脉冲不计入数字。OTX 没有列出全部脉冲时，数字显示为「≤」。
  - 页面从不等待查询：查询在后台进行，每分钟最多 30 次，结果保留 24 小时。这个数字不影响分数、判断和告警，分析员也不会收到它。
- **OpenCTI**（设置服务器之前关闭）：在来源 IP 或捕获文件旁显示你的 OpenCTI 是否认识它，以及相关报告和指标的数量与评分。显示位置与 OTX 数字相同，另外还有「捕获文件」页面和文件的详情面板。两个服务互不依赖。
  - **设置方法**：与 OTX 一样，遮盖列表必须正常，包括 `DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED=true`。然后在核心配置页面输入服务器的 `https://` 地址和 API 令牌，点击「保存并测试」。测试成功后才开始查询。两者都以 `0600` 权限保存在 `DASHBOARD_DATA_DIR` 中，之后不会再显示，地址也一样。支持 OpenCTI 7.x，针对 7.261224.0 及更新版本编写；版本未经测试时卡片会说明。令牌的角色需要 **Allow token usage** 和 **Access knowledge** 权限，共享还需要更多权限，见[安全指南](docs/SECURITY-DEPLOYMENT.md)。
  - **发送的内容**：你打开的页面上的公网来源 IP 和文件的 SHA-256；除非你在那里共享，不发送日志中的其他内容。列表中的值、非公网地址、你上传的文件以及列表中的地址也留下过的文件从不发送。只有使用日志文件数据源时才查询文件。
  - **如何理解**：「无记录」表示 OpenCTI 不认识该值；`–` 表示尚未查询或没有有效的回答。与 OTX 数字一样，它不影响分数、判断和告警，分析员也不会收到它。
  - 「在 OpenCTI 中打开」经由仪表盘跳转，因此页面上没有服务器地址；打开的页面会显示它。
  - **共享**（见上文）需要 7.261224.0 及之后的 7.x 版本，以及可以创建知识的令牌。卡片会说明是否可用。
- **应用并重启**：通过触发文件让宿主机重启 gideon，Web 容器不需要挂载 `docker.sock`，见 [`deploy/`](deploy)。页面上有未保存的更改时会先提醒。

</details>

<details>
<summary>帮助：使用文档页面</summary>

### 帮助

- **使用文档**（侧边栏底部）：说明如何使用仪表盘，支持中文和英文，不加载任何外部内容。
  - 带图示的概念：数据如何流动、攻击的各个阶段、事件如何归入会话和攻击者、ATT&CK 与 ATLAS，以及如何识别 AI 驱动的攻击者。
  - 可搜索的术语表，解释界面中的每个标签、它出现在哪里以及为什么重要。每个术语都有链接，例如 `/docs#term-sha256`。
  - 操作指南：筛选攻击会话、追踪一个攻击者、阅读捕获文件、决定引爆哪些文件。
  - 配置了分析员问答（`GIDEON_ANALYST_URL`）后，可在页面上提问。问题经 `/api/docs/ask` 发送，与其他分析员问题共用次数限制（每个客户端每分钟 6 次，合计 20 次）；最多 800 字节，由服务端加入相关的文档段落，不包含任何捕获的数据。超过 2400 个字符的回答会被截断。
  - 内容以数据形式保存在 `src/lib/docs`。界面中的标签没有对应术语时测试会失败：请把它加入某个术语的 `labels`；不需要解释的则加入 `tests/docs-not-terms.ts`。

</details>

## 截图

<details>
<summary>事件日志、蜜罐服务、服务编辑器、告警和核心配置</summary>

| 事件日志 | 蜜罐服务 |
| --- | --- |
| ![事件日志](docs/screenshots/zh/events.png) | ![蜜罐服务](docs/screenshots/zh/services.png) |
| **服务编辑器** | **告警** |
| ![服务编辑器](docs/screenshots/zh/service-editor.png) | ![告警](docs/screenshots/zh/alerts.png) |
| **核心配置** | |
| ![核心配置](docs/screenshots/zh/settings.png) | |

> 截图使用内置演示数据。

</details>

## 架构

<details>
<summary>数据来源：gideon 的文件、事件日志或 Loki</summary>

### 数据来源

仪表盘直接读写 gideon 的文件：

| 内容 | 默认路径 |
| --- | --- |
| 核心配置 | `$GIDEON_DIR/configurations/gideon.yaml` |
| 服务配置 | `$GIDEON_DIR/configurations/services/` |
| 事件日志 | `core.logging.logsPath`（相对于 `$GIDEON_DIR`） |

事件统计有两种数据源：

- **日志文件**（默认）：解析 gideon 写出的 JSON 日志行（`msg: "New Event"`），只读取文件末尾的 64 MB，适合流量较小的蜜罐。
- **Loki**（推荐）：设置 `GIDEON_LOKI_URL` 后，统计、事件搜索和告警都改为 LogQL 查询，可以覆盖 Loki 的完整保留期。gideon 的 stdout 需要由 Alloy / Promtail 等采集器送入 Loki。

两种数据源都找不到事件时，页面显示**演示数据**，右上角有标记。

</details>

<details>
<summary>与 gideon 的连接：实时事件流和语音提醒</summary>

### 与 gideon 的连接

**实时事件流**（可选）：gideon 开启实时事件流后，设置 `GIDEON_LIVE_EVENTS_URL`（例如 `http://127.0.0.1:2113`）和 `GIDEON_LIVE_EVENTS_TOKEN`。

- 仪表盘只与 gideon 保持**一个**连接，由所有浏览器共用（`/api/live`，受仪表盘认证保护）。令牌不会发送到浏览器，也不会写入日志。
- 新事件会立即出现在概览中，事件表格会提示有新事件。未连接时，页面照常定时刷新。
- **语音提醒**（侧边栏底部，默认关闭）：用浏览器自带的语音播报新会话、提权尝试、文件投放和诱饵令牌被使用。只播报固定语句或你自己的文字，不会读出命令、用户名或 IP。标有「在线」的语音由浏览器厂商的服务合成，该服务会收到播报文字。

</details>

## Docker 部署

<details>
<summary>Compose 服务、deploy/ 中的完整配置和重启单元</summary>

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
      - ./logs:/gideon/logs:ro
      - ./dashboard-data:/app/data
    ports: ["127.0.0.1:3000:3000"]   # 仅限本机，请保留地址
```

用 `docker compose up -d --build dashboard` 启动。

`docker stop` 通常只需一两秒：实时事件连接会被关闭，浏览器会自动重连。正在进行的保存或清除会先完成，最多等待 8 秒，因此 Docker 默认的 10 秒停止宽限期已经足够。

[`deploy/`](deploy) 里有一份更完整的配置：

- `docker-compose.yml`：
  - 使用 Loki 数据源。
  - 只挂载 gideon 的 `configurations/` 和 `logs/`，均为只读。只有仪表盘自己的数据目录可写。
  - 因此默认只能监控：保存配置、服务、诱饵、LLM 设置、API Key 和 specs 会失败或不可用，**应用并重启** 和清除数据也不可用。文件中为每项功能准备了注释掉的配置行，按需启用。
  - 日志应为 `logs/` 中的文件，例如 `logsPath: ./logs/gideon.log`。
- `gideon-restart.path` / `gideon-restart.service`：systemd 单元，监听触发文件并重建 gideon 容器，让 `.env` 和配置的改动生效。

要使用 **应用并重启**，请在 `docker-compose.yml` 中启用触发文件，并安装 systemd 单元：

```bash
cp deploy/gideon-restart.* /etc/systemd/system/
systemctl daemon-reload && systemctl enable --now gideon-restart.path
```

两个单元里的路径按实际部署位置调整。

</details>

## 清除自己的测试数据

<details>
<summary>从日志、告警历史和事件响应笔记中删除自己产生的流量</summary>

自己测试蜜罐时产生的流量会混入数据。侧边栏底部的 **清除自己的测试数据** 和命令行工具 `scripts/purge-own-data.mjs` 用来删除这些数据。两者使用同一份实现（`src/lib/purge/core.ts`）和同一个列表。任何内容都不会自动清除：每次清除都需要在仪表盘中确认，或运行命令行工具。

**查找的内容。** 标识符文件，以及始终遮盖的地址和用户名：核心配置页面上的列表、`DASHBOARD_OWNER_IDENTIFIERS` 和 100.64.0.0/10。列出的**主机名不用于选择记录**，因为攻击者也会发送它们，例如在 Host 请求头中。**仅遮盖的地址同样不用于选择记录**：`maskOnlyIps` 或 `hostnames` 中的地址不会被计数、显示在弹窗中或清除，除非同一地址也在 `ips` 或标识符文件中。倒序的地址和紧邻其他数字的地址会被遮盖，但不用于选择记录。记录中只有完全不占宽度的字符（例如零宽空格）会被忽略。空白、控制字符、重音以及全角等类似字符都算作字符，所以含有它们的值是另一个值，会保留下来，即使它在页面上被遮盖。

**标识符文件。** 复制 [`purge.example.yaml`](purge.example.yaml)，填入自己的标识符，并把 `GIDEON_PURGE_FILE` 指向它。真实文件不要放进仓库（`purge.yaml` 与 `*.purge.yaml` 已被 git 忽略）。所有键都是可选的：

| 键 | 匹配 |
| --- | --- |
| `ips` | 精确的 IPv4/IPv6 地址或 CIDR 网段，匹配来源 IP 和远端地址（最大范围：IPv4 `/8`，IPv6 `/16`） |
| `usernames` | 精确的用户名 |
| `userAgents` | User-Agent 中的字面子串 |
| `strings` | 命令、路径/URI、请求体、请求头、Cookie 等文本字段中的字面子串 |

文件会被严格校验：未知键、非字符串值、无效地址以及短于 3 个字符的子串都会被拒绝。匹配是字面、区分大小写的，不支持通配符或正则表达式。匹配到的事件会被**整条删除**，而不是部分抹除。在笔记和告警的文字中，用户名按完整的词匹配；只有 1 或 2 个字符的用户名仅在等于整段文字时匹配。

**覆盖范围：**

| 数据 | 清除方式 |
| --- | --- |
| 原始事件日志（gideon 的 JSON 行日志） | 在宿主机上停止 gideon 后由命令行工具清除 |
| 轮转日志（`<日志>.1`、`<日志>.2.gz`、`<日志>-<日期>.gz` 等） | 同原始日志；`.gz` 文件会解压、过滤后重新压缩。其他压缩格式和符号链接会被跳过并计数 |
| 会话、攻击者、地图和统计 | 由日志生成，随其中的事件一起消失 |
| 捕获的文件 | **不清除：**它们保留在 gideon 的隔离区中，按钮和弹窗会显示数量。相关事件清除后，它们不再出现在「捕获文件」页面 |
| 告警历史 | 由仪表盘直接删除：移除匹配的告警分组，分组全部被移除的记录整条删除。规则名称和发送错误中的匹配替换为 `[purged]` |
| 事件与统计缓存 | 由仪表盘清空 |
| 来自 AlienVault OTX 的数量和脉冲名称 | 由仪表盘直接删除，不计数。地址加入列表后，即使不清除也会从中移除 |
| OpenCTI 对地址和文件的了解 | 同上。列表中的地址留下过的文件，其哈希也会移除 |
| 共享到 AlienVault OTX 的内容 | 由仪表盘直接删除，随后按编号请 OTX 移除。OTX 没有响应时清除仍会完成：只保留编号，可在「共享」页面重试。其他人已复制的内容无法收回 |
| 共享到 OpenCTI 的内容 | 同上。他人使用或更改过的内容，以及令牌无法从服务器回收站中清除的内容，会留在那里。结果会说明这一点，也会说明哪些内容已看不到 |
| 事件响应笔记，包括保存的分析员回答 | 由仪表盘直接处理：移除值或保存的 IP 匹配的项和书签。其他位置（其余保存的信息、标题、笔记、评论和回答）中的匹配替换为 `[purged]`。你的评论和清空后的调查会保留。被移除的项和被改动的文字中的高亮会移除；它们不含文字，因此不计数。损坏的笔记本文件副本也会处理 |
| gideon 的报告，以及其中不含你的地址的分析 | **不清除** |
| 告警规则 | **不清除。** 它们属于配置 |
| Loki | **不清除。** 需要使用 Loki 的删除 API 并配置保留策略，本功能不处理 |

**编辑标识符。** **核心配置** 页面有一个单独的区块，每个类别一个列表（每行一个）。每次打开页面时它都是收起的，只显示各列表的条目数；展开后才会获取列表内容。它有自己的保存按钮，保存后无需重启。保存时按与文件相同的规则校验，任何一条无效都会拒绝整次保存，错误信息只给出条目位置。文件以 `0600` 权限原子写入 `GIDEON_PURGE_FILE`（不保留注释），每次保存追加一行只含数量的审计记录。要能保存，仪表盘必须对该文件（文件尚不存在时为其所在目录）有写权限。这些值在此页面上被遮盖，点击后才会显示，仅受仪表盘认证保护。保存改变了文件内容时，未确认的清除预览会失效。

**在仪表盘中。**

- **按钮上的数字**是可清除的记录数：事件、告警记录、笔记记录和共享的指标，工具提示中有明细。它每分钟更新一次，收到实时事件几秒后也会更新，为 0 时不显示。计数与清除使用同一份代码。
- **弹窗**为找到的每个标识符显示一行：遮盖后的值（在新标签页中打开的链接：IP 指向会话，其他指向事件）、类型和各处的数量。开始时全部选中。合计随勾选变化，匹配多行的记录只计一次；只要选中其中一行，该记录就会删除。每次最多显示 500 行。
- **确认**后只清除选中的内容。浏览器只发送行号，从不发送值。确认需要预览返回的令牌：只能使用一次，5 分钟后过期，列表更改后失效。
- **原始日志**交给宿主机处理。仪表盘先把确认的内容写入 `GIDEON_PURGE_FILE` 旁边的 `purge-run.json`（权限 `0600`），然后在设置了 `GIDEON_PURGE_TRIGGER` 且 `GIDEON_PURGE_TRIGGER_ENABLED=true` 时向该触发文件写入固定内容；否则显示需要在宿主机上运行的命令。如果无法写入前者，则不会删除任何内容。已确认的清除仍在等待宿主机时，会拒绝再次确认，直到宿主机完成或一小时过去。未设置 `GIDEON_PURGE_FILE` 时，无法从仪表盘清除日志。
- 接口（`POST /api/purge`）受 Basic 认证保护，拒绝跨站请求，每分钟最多 5 次预览/确认。列表损坏或全部为空时，按钮不可用并显示原因。

**原始日志（宿主机）。** gideon 会持续追加日志，所以仪表盘从不改写它。命令行工具负责改写，而且只在 gideon 停止时进行：

```bash
node --no-warnings --experimental-strip-types scripts/purge-own-data.mjs                 # 试运行：只统计（默认）
node --no-warnings --experimental-strip-types scripts/purge-own-data.mjs --apply --confirmed --writer-stopped   # 已确认的内容
node --no-warnings --experimental-strip-types scripts/purge-own-data.mjs --apply --writer-stopped               # 手动运行，不经过仪表盘
```

`--apply` 删除什么取决于标识符文件旁边的 `purge-run.json`：

| `purge-run.json` | `--apply --confirmed` 清除的内容 | `--apply` 清除的内容 |
| --- | --- | --- |
| 一小时内确认 | 只清除在仪表盘中确认的内容，然后从文件中移除这些值 | 相同 |
| 已损坏，或确认已超过一小时 | 不清除任何内容，并以失败退出 | 相同 |
| 一小时内已完成 | 不清除任何内容，因为已经完成 | 相同 |
| 不存在，或完成已超过一小时 | 不清除任何内容，并以失败退出 | **列表中的全部内容** |

`--apply --all` 在以上任何情况下都清除列表中的全部内容。由触发文件启动命令行工具时必须使用 `--confirmed`，这样迟到的触发不会清除整个列表。

没有 `--writer-stopped` 时会拒绝 `--apply`。每个文件先过滤到同目录下的临时文件，fsync 后恢复原有的权限和属主，再重命名覆盖原文件。改写期间 gideon 仍在写入的文件保持不变，并以失败退出。

清除期间日志可以轮转。命令行工具会反复列出文件，直到现有的每个文件都已过滤；替换前会检查该文件名是否仍指向它读取的文件。最近两秒内有变化的轮转文件和尚未写完的 `.gz` 不会被改动，而是等待，最多约一分钟。如果届时文件仍未稳定，则以**失败**退出；绝不会为没有看过的文件报告成功。检查与替换无法合为一步，因此恰好在两者之间的几毫秒内发生的轮转可能使被替换文件丢失若干行，或使某些行出现两次；此时同样以失败退出并说明原因。要排除这种情况，请不要在日志即将轮转时运行清除。

运行失败或被中止后，可能仍有匹配的记录。命令行工具会说明清除未完成，以 1 退出，并在已删除部分内容时将审计记录标记为 `incomplete`。已确认的内容保留在 `purge-run.json` 中，一小时内可再次运行；弹窗也会提示上一次清除未完成，并允许再次确认。临时文件会被删除，用信号中止时也是如此；被强制终止的运行留下的临时文件由下一次运行删除。

`--file` 和 `--log` 可覆盖 `GIDEON_PURGE_FILE` 与日志位置（默认：`GIDEON_LOG_FILE`，否则取 `gideon.yaml` 中的 `logsPath`）。命令行工具需要 Node.js 22 及以上，不需要额外的包；Docker 镜像中已包含。

[`deploy/examples/gideon-purge.path`](deploy/examples) 与 `gideon-purge.service` 是仿照重启触发机制的 systemd 单元**示例**：仪表盘写入触发文件后，它们停止 gideon，在仪表盘容器中运行命令行工具，再启动 gideon。安装前请把触发目录挂载进仪表盘容器，设置 `GIDEON_PURGE_TRIGGER` 和 `GIDEON_PURGE_FILE`，并调整路径。安装的单元使用 `--confirmed` 运行命令行工具后，最后再设置 `GIDEON_PURGE_TRIGGER_ENABLED=true`。仪表盘必须能写入 `GIDEON_PURGE_FILE` 所在目录，且它与命令行工具读取的是同一个目录。命令行工具还需要对 gideon 的日志目录有写权限，而 `deploy/docker-compose.yml` 以只读方式挂载它。

**审计。** 每次确认（`ui`）和命令行 `--apply`（`cli`）都会向 `GIDEON_PURGE_AUDIT`（默认 `<DASHBOARD_DATA_DIR>/purge-audit.log`）追加一行 JSON，包含时间、来源和数量；每次共享、移除和生成 STIX 文件也一样。从不写入标识符的值。清除是幂等的：再次运行不会找到任何匹配。

</details>

## 配置参考

<details>
<summary>全部环境变量</summary>

### 环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `GIDEON_DIR` | gideon 根目录（包含 `configurations/`） | `./gideon` |
| `GIDEON_CORE_CONFIG` / `GIDEON_SERVICES_DIR` / `GIDEON_LOG_FILE` | 单独覆盖各路径 | 从 `GIDEON_DIR` 推导 |
| `GIDEON_LOG_MAX_BYTES` | 日志文件最多读取并保留在内存中的末尾字节数。新增的行会增量读取，移出该窗口的事件会被丢弃。已轮转的文件不会显示 | `67108864` |
| `GIDEON_LOG_MAX_EVENTS` | 内存中最多保留的日志文件事件数，最旧的先丢弃。调低可减少内存占用。时间范围和活动热力图只覆盖保留的事件，概览页面会说明从何时开始 | `100000` |
| `DASHBOARD_GEO_FILE` | 攻击来源地图使用的 JSON 文件：以 IP 地址为键，值包含 `country`、`countryName`、`city`、`lat`、`lon`、`asn` 和 `org`。不会联网查询 | — |
| `DASHBOARD_SESSION_GAP_MINUTES` | 「攻击会话」页面：HTTP 或 MCP 会话在多少分钟内没有请求即结束（1–1440） | `30` |
| `GIDEON_DEMO` | 设为 `false` 时不显示演示数据 | `true` |
| `GIDEON_LOKI_URL` | Loki 地址；设置后改用 Loki 数据源 | — |
| `GIDEON_LOKI_SELECTOR` | gideon 日志流的选择器 | `{container="gideon"}` |
| `GIDEON_LIVE_EVENTS_URL` | gideon 的实时事件流（基础地址或 `…/events`，http 或 https）；留空则关闭 | — |
| `GIDEON_LIVE_EVENTS_TOKEN` | 实时事件流的 Bearer 令牌，只在服务端使用 | — |
| `GIDEON_ANALYSIS_REPORTS_DIRECTORY` | `gideon analyze` 的静态分析报告目录（相对于 `GIDEON_DIR`） | `core.analyst.reportsDirectory`，否则 `./reports` |
| `GIDEON_ANALYST_URL` | gideon 的分析员问答接口（基础地址或 `…/analyst/ask`，http 或 https）；留空则不显示提问框和「重新分析」 | — |
| `GIDEON_ANALYST_TOKEN` | 问答接口的 Bearer 令牌，只在服务端使用；设置了地址时必填 | — |
| `GIDEON_UPLOAD_URL` | gideon 的样本上传接口（基础地址或 `…/artifacts`，http 或 https）；留空则不显示上传按钮 | — |
| `GIDEON_UPLOAD_TOKEN` | 上传接口的 Bearer 令牌，只在服务端使用；设置了地址时必填 | — |
| `GIDEON_CANARY_URL` | gideon 的诱饵令牌接口（基础地址或 `…/canaries`，http 或 https）；留空则不显示「诱饵令牌」标签页 | — |
| `GIDEON_CANARY_TOKEN` | 诱饵令牌接口的 Bearer 令牌，只在服务端使用；设置了地址时必填 | — |
| `DASHBOARD_USER` / `DASHBOARD_PASSWORD` | HTTP Basic 认证，必填：未同时设置时，除静态资源外的所有请求都返回 503 | — |
| `DASHBOARD_ALLOW_NO_AUTH` | 设为 `1` 时，在 `pnpm dev` 下可以不登录访问，仅限监听本机回环地址时；生产环境忽略 | — |
| `DASHBOARD_HOST` | `pnpm dev` 和 `pnpm start` 的监听地址。请在环境中设置，写在 `.env.local` 中无效 | `127.0.0.1`（Docker 镜像为 `0.0.0.0`） |
| `PORT` | 监听端口。请在环境中设置，写在 `.env.local` 中无效 | `3000` |
| `DASHBOARD_DATA_DIR` | 告警规则、告警历史、LLM 设置和事件响应笔记（`ir-notebook.json` 和 `ir-notebook-marks.json`），以及共享记录（`shared.json`、`shared-opencti.json` 和 `shared.key`）的存储目录 | `./data` |
| `DASHBOARD_PUBLIC_URL` | 告警消息里链接的前缀 | — |
| `DASHBOARD_PUBLIC_ENDPOINT_LABEL` | 「暴露面」页面显示的公开入口说明，纯文本，不会被访问或变成链接 | — |
| `DASHBOARD_LANG` | 告警通知和服务端消息的语言：`en` 或 `zh` | `en` |
| `ALERTS_DISABLED` | 设为 `true` 时关闭告警引擎 | — |
| `GIDEON_ENV_FILE` | gideon 的 `.env`；设置后 LLM API Key 写入其中：默认配置为 `OPEN_AI_SECRET_KEY`，其他配置为 `LLM_PROFILE_<ID>_API_KEY` | — |
| `GIDEON_BAIT_TEMPLATES_DIRECTORY` | 自己的诱饵模板（`<name>.tmpl`）所在目录，以仪表盘能访问的路径为准；只读取名称 | `core.bait.templatesDirectory` |
| `GIDEON_RESTART_TRIGGER` | 「应用并重启」写入的触发文件 | — |
| `DASHBOARD_OWNER_IDENTIFIERS` | 你自己的 IP、CIDR、主机名和用户名，以逗号分隔；在所有视图中遮盖（见「始终遮盖的值」） | — |
| `DASHBOARD_OWNER_DEFAULTS` | 设为 `false` 时不再遮盖共享地址 100.64.0.0/10 | `true` |
| `DASHBOARD_OTX_SENSOR_ADDRESSES_LISTED` | 正好为 `true` 时，确认传感器的全部公网地址和主机名都已在「始终遮盖的值」中。没有它就不会向 AlienVault OTX 或 OpenCTI 发送任何内容 | — |
| `DASHBOARD_OPENCTI_ALLOWED_PRIVATE_ADDRESSES` | OpenCTI 服务器可以使用的内网地址：私有或共享（`100.64.0.0/10`）地址空间内的地址和范围，以逗号分隔。只要有其他条目，全部无效 | 无 |
| `GIDEON_PURGE_FILE` | 「清除自己的测试数据」的标识符 YAML（见 [`purge.example.yaml`](purge.example.yaml)）。所在目录必须可写：确认清除的原始日志内容通过其中的 `purge-run.json` 交给宿主机 | — |
| `GIDEON_PURGE_TRIGGER` | 确认时写入的触发文件，由宿主机清除原始日志；还需要下一项设置 | — |
| `GIDEON_PURGE_TRIGGER_ENABLED` | 设为 `true` 时允许仪表盘写入清除触发文件。仅在宿主机使用 `--confirmed` 运行命令行工具时设置 | `false` |
| `GIDEON_PURGE_AUDIT` | 清除审计日志（时间、来源、数量） | `<DASHBOARD_DATA_DIR>/purge-audit.log` |

完整示例见 [`.env.example`](.env.example)。

</details>

## 接口说明

<details>
<summary>告警 Webhook 的格式和签名</summary>

### 告警 Webhook 格式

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
  "groups": [{ "key": "203.0.113.7", "count": 3 }],
  "samples": [{ "DateTime": "…", "Protocol": "SSH", "SourceIp": "…" }]
}
```

如果渠道配置了密钥，请求头会带上 `X-Gideon-Signature: sha256=<hex>`，值为请求体的 HMAC-SHA256。可以在渠道里添加自定义请求头（例如认证 Token）。

</details>

## 故障排查

<details>
<summary>常见问题及原因</summary>

- **所有页面都返回 503**：没有设置登录。请同时设置 `DASHBOARD_USER` 和 `DASHBOARD_PASSWORD`。
- **页面右上角显示正在使用演示数据**：日志文件和 Loki 中都没有事件。请检查 `GIDEON_DIR`、`GIDEON_LOG_FILE` 或 `GIDEON_LOKI_URL`。
- **「攻击会话」页面只显示说明**：该页面需要日志文件数据源，不支持 Loki。
- **攻击来源地图为空**：请设置 `DASHBOARD_GEO_FILE`。
- **日志中出现 `static report: cannot be read`**：请以 gideon 的用户运行仪表盘，并让它能访问报告目录。
- **没有提问框、上传按钮或「诱饵令牌」标签页**：请同时设置对应 gideon 接口的地址和令牌。
- **「清除自己的测试数据」不可用**：列表损坏或全部为空，按钮会显示原因。
- **清除后「清除自己的测试数据」上的数字仍在**：原始日志中还有这些事件。由宿主机清除（见 [`deploy/examples`](deploy/examples)），或自行运行命令行工具。

</details>

## 开发

<details>
<summary>检查命令、界面文本和本地配置</summary>

```bash
pnpm lint
pnpm i18n:check   # 检查所有中文界面文本都有英文翻译
pnpm build
```

界面文本用中文书写并包在 `t()` 里，中文即为翻译键，英文翻译在 `src/lib/i18n/en/`。任意页面 URL 加 `?lang=en` 或 `?lang=zh` 可切换语言。

不设置 `GIDEON_DIR` 时，读取项目下的 `./gideon`（已在 `.gitignore` 中忽略），可以把 gideon 仓库里的 `configurations/` 复制进去用于调试。

`node scripts/build-attack-data.mjs` 根据 MITRE 的官方发布生成 `src/lib/attack/` 中的 ATT&CK 和 ATLAS 数据。版本和每个下载文件的校验和都固定在脚本开头，更新时在那里修改。只有这个脚本会连接 MITRE 的仓库，构建时不会运行它。

</details>

## 第三方数据

- **MITRE ATT&CK®** Enterprise v20.2（经缩减）：© 2026 The MITRE Corporation. This work is reproduced and distributed with the permission of The MITRE Corporation. 见[使用条款](src/lib/attack/LICENSE-ATTACK.txt)。
- **MITRE ATLAS™** v2026.12（经缩减）：© The MITRE Corporation，采用 Apache License 2.0。见[声明](src/lib/attack/LICENSE-ATLAS.txt)和[许可证](src/lib/attack/LICENSE-APACHE-2.0.txt)。

ATT&CK 和 ATLAS 是 The MITRE Corporation 的商标。MITRE 不为本项目背书，也与本项目无关联。

## 中文界面

<details>
<summary>将界面和消息切换为中文</summary>

- 在任意页面 URL 后加 `?lang=zh` 显示中文，加 `?lang=en` 显示英文。选择不会保存，界面中也没有切换按钮。
- `DASHBOARD_LANG=zh` 设置告警通知和服务端消息的语言。

</details>
