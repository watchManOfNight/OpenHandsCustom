# WSL 容器部署与源码定制

## 当前访问方式

在 Windows 的 Chrome 或 Edge 中打开：

- OpenHands：<http://localhost:8000/canvas/>，未登录时跳转 Casdoor。
- Casdoor 管理台：<http://localhost:8002/>。

账号固定在 `scripts/deployment-accounts.mjs`，不通过环境变量修改用户名：

| 用途                         | 组织 / 用户名                 | 密码环境变量              |
| ---------------------------- | ----------------------------- | ------------------------- |
| Casdoor 管理台（8002）       | `built-in / admin`            | `CASDOOR_ADMIN_PASSWORD`  |
| Canvas 管理员（8000）        | `openhands / admin`           | `CASDOOR_ADMIN_PASSWORD`  |
| OpenHands 普通用户（8000）   | `openhands / test`            | `OPENHANDS_PASSWORD`      |
| 可选隔离验证用户             | `openhands / isolation-check` | `OPENHANDS_TEST_PASSWORD` |

Casdoor 的 OIDC 登录只在应用所属组织内解析用户名，`app-openhands` 属于
`openhands`，因此内置管理员 `built-in/admin` 只能登录 Casdoor 管理台。
`openhands/admin` 是同一密码的固定 Canvas 管理员账号，拥有独立工作区；
它不是 Casdoor 内置管理员，不能用于管理其他 Casdoor 用户。

密码在创建容器的运行阶段传入，不写入 Dockerfile、镜像或源码。
支持 shell 环境变量及私有 `.env.deployment` 文件，shell 中的同名变量优先。
管理员初始密码直接注入 Casdoor 容器；普通用户的环境变量密码由包装脚本生成
运行时初始化数据，只读挂载给 Casdoor。没有测试密码时不会新建验证账号。
本机测试部署**有意弱化**为允许 3 位密码（当前账号均为 `123`），并同步把
Casdoor 内置组织和 `openhands` 组织的最小长度策略清空；不要将该配置用于
可被不可信用户访问的部署。密码不能包含空白；包含 `$`、`#` 等特殊字符时
在 env 文件中用引号包裹。
`.env.deployment` 和 `.openhands-deployment/` 均不会提交 Git或进入镜像构建上下文。

登录后跳转到 `u-<用户标识>.localhost:8000`。每个账号有独立的浏览器 origin，
因此 localStorage、草稿、后端注册记录和工作区不会因账号切换而混用。
用户标识由已验证的 Casdoor issuer 和 subject 生成，不由浏览器指定。

首次进入后，在 Canvas 的模型设置中配置模型、服务地址和 API Key。
部署验证没有调用真实模型，也没有消费模型额度。

## 从当前源码重新部署

在 WSL Ubuntu 的仓库目录执行，要求 Node.js 24+、可用的 Docker Engine 28+
及 Docker CLI；源码 npm 工具链按仓库的 npm 11.12.1 pin 使用。
服务由 `docker-compose.wsl.yml` 管理，包装脚本自动准备目录权限、数据卷、网络、
Casdoor 应用、固定账号和 OIDC 配置，再调用 Compose 启动并等待健康检查。
优先使用已有 Compose 插件；当前 Ubuntu 没有插件时，脚本可从 Ubuntu 包提取
项目私有 Compose 工具，并核对包的 SHA256，不修改系统安装。
无需宿主机 Python 或 uv；首次初始化签名证书需要 OpenSSL。

```bash
npm --version
cp -n .env.deployment.example .env.deployment  # 已有文件不覆盖
# 编辑 .env.deployment，填写两个必需的密码。不要提交这个文件。
npm run deploy:wsl
```

完整部署会构建独立前端、用户沙箱及共享管理入口三个镜像。
部署共使用四类业务镜像：上述三个自定义镜像，以及 Casdoor 镜像。
一次性 `init` 容器复用共享管理入口镜像，通过覆盖入口命令准备目录和权限，完成后退出。
`node:24.22.1-slim` 仅作为构建基础镜像，不再由 Compose 单独用于初始化。
基础镜像和构建缓存仍可能出现在 `docker images` 列表中。
常用开发命令如下；启动时只更新配置或镜像发生变化的 Compose 服务：

```bash
npm run deploy:wsl:fast                  # 已有镜像时快速启动，不重新构建
npm run deploy:wsl -- up frontend        # 只构建前端，再更新服务
npm run deploy:wsl -- up gateway         # 只构建共享管理入口，再更新服务
npm run deploy:wsl -- build sandbox      # 构建沙箱镜像；新沙箱使用新镜像
npm run deploy:wsl -- restart            # 重启核心服务
npm run deploy:wsl:status                # 查看服务及用户沙箱状态
npm run deploy:wsl -- logs casdoor       # 最近的 Casdoor 日志
npm run deploy:wsl -- down               # 停止核心服务和动态沙箱，保留用户数据
npm run deploy:wsl -- config             # 校验 Compose 配置，不输出密码
```

修改 `.env.deployment` 后再次运行 `npm run deploy:wsl:fast`，包装脚本会通过 Casdoor
API 更新已有固定账号的密码，不删除用户、不更换用户 ID，不影响其持久化工作区。
仅改变容器的 `initAdminPassword` 无法修改已有数据库中的密码，因此脚本会记住
上次成功应用的密码以完成轮换，并在更新后要求重新登录。
普通账号已由 `developer` 更名为 `test`。同步步骤会通过 Casdoor API 把数据库中的
旧记录重命名为 `test`，保留其用户 ID，因此 OIDC subject、沙箱目录
`/opt/openhands/users/<旧标识>/` 和已有会话继续可用，`developer` 不能再登录。
如果 Casdoor 启动时已从 `init_data.json` 预创建了 `test`，同步会保留旧 `developer`
记录的 ID、删除这条临时新记录；旧的 `developer` 工作区因此不会变成孤立目录。
`init_data.json` 中的旧用户名也会被移除，避免全新数据库重新创建它。
若从旧随机密码版本迁移，可一次执行
`npm run deploy:wsl -- init --migrate-env`，导入原密码到私有 env 文件，保持原登录凭据。
Casdoor 版本、上游 Agent Server 版本及对外端口来自 `config/defaults.json`。
前端会在构建时复用 `DEFAULT_WORKING_DIR` 作为沙箱工作区，避免默认路径漂移。

脚本只对本机映射 8000 和 8002；前端容器及用户沙箱不发布宿主机端口。
此前脚本创建的核心容器会在首次执行新包装脚本时交给 Compose 管理；外部数据卷
和用户工作区保持不变。重建共享入口或更新密码会使现有登录会话失效，重新登录
后仍恢复同一用户数据。此自动化改造未要求自动迁移或重启当前运行实例。
容器使用 `unless-stopped` 重启策略；WSL 和 Docker Engine 仍须处于运行状态。

## 源码定制位置

| 内容                               | 位置                                                                    |
| ---------------------------------- | ----------------------------------------------------------------------- |
| Canvas 页面、组件及前端状态        | `src/`                                                                  |
| 独立前端构建                       | `docker/Dockerfile.frontend`                                            |
| Casdoor 登录、用户路由及沙箱编排   | `docker/control-plane/`                                                 |
| 沙箱共享目录和私有工作区策略       | `docker/sandbox-mounts.mjs`                                             |
| 上游 Agent Server 加配 Canvas 工具 | `docker/Dockerfile.sandbox`                                             |
| 部署与首次登录数据准备             | `scripts/deploy-wsl.mjs`、`scripts/prepare-casdoor.mjs`                 |
| Compose 服务、健康检查和持久化声明 | `docker-compose.wsl.yml`                                                |
| 固定账号、环境变量和已有账号改密   | `scripts/deployment-accounts.mjs`、`scripts/sync-casdoor-passwords.mjs` |

共享入口转发现有 Agent Server API，不在 Canvas 内重新实现其端点。
Agent 执行逻辑、工具和 REST/WebSocket 合同的定制仍应在
`OpenHands/software-agent-sdk` 源码中完成，再将自定义镜像作为 sandbox Dockerfile
的 `AGENT_SERVER_IMAGE` 构建参数接入。

## 已确认的部署要求

- Web 前端从本仓库源码独立构建，在 Windows 浏览器中访问 WSL 的入口。
- Casdoor 作为统一登录入口。
- 所有用户使用一个共享管理后端，由后端验证身份及资源归属。
- 代码执行使用 Docker 沙箱，用户之间的数据和执行环境隔离。
- 宿主机 `/opt/openhands` 挂载到沙箱的同名路径，权限为只读。
- 宿主机 `/opt/openhands/users/<用户ID>/workspace` 单独读写挂载为当前用户的沙箱工作区。
- 同一用户的沙箱可以共享该用户的工作区；不同用户不能读取彼此的数据。

## 服务边界

```mermaid
flowchart TD
  browser[Windows 浏览器] --> ingress[WSL Web 入口]
  ingress --> casdoor[Casdoor 登录]
  ingress --> frontend[独立 Canvas 前端容器]
  ingress --> management[共享管理后端]
  management --> sandboxA[用户 A 的沙箱容器]
  management --> sandboxB[用户 B 的沙箱容器]
  sandboxA --> workspaceA[用户 A 的持久化工作区]
  sandboxB --> workspaceB[用户 B 的持久化工作区]
```

本仓库负责 Canvas 和部署编排；Agent Server 的后端能力属于
`OpenHands/software-agent-sdk`。`config/defaults.json` 指定当前匹配的
Agent Server 版本。现有 Agent Server 的 session API key 是服务访问凭据，
不能作为用户身份或资源归属的替代品。

## 挂载与隔离约束

公共目录的只读权限并不隐藏内容。由于私有目录位于公共目录下，单纯同时挂载
以下两条路径会泄露其他用户的文件：

```text
/opt/openhands:/opt/openhands:ro
/opt/openhands/users/<用户ID>/workspace:<沙箱工作区>:rw
```

因此，沙箱必须同时遮蔽 `/opt/openhands/users`，仅通过独立工作区挂载访问当前
用户的数据。遮蔽目录必须由容器 root 所有、仅 root 可访问，执行 agent 的用户
必须为非 root，且无 sudo、提权权限或 Docker socket。实际 Docker 挂载和遮蔽
行为须在真实容器中验证。工作区目标路径应来自后端配置，与 Canvas 的
`DEFAULT_WORKING_DIR` 或显式 `VITE_WORKING_DIR` 一致。

`docker/sandbox-mounts.mjs` 生成部署侧的 Docker 容器配置，复用
`DEFAULT_WORKING_DIR`。共享管理入口创建用户目录并调用该策略，拒绝路径穿越和符号链接，
同时指定非 root 用户、移除 capabilities 和禁止提权。挂载策略本身不替代用户鉴权。
可分别运行不依赖 npm 的检查：

```bash
node docker/checks/sandbox-mounts.unit.mjs
node docker/checks/sandbox-mounts.live.mjs
```

第二条需要 Docker 和 `node:24.22.1-slim` 镜像，使用两个用户的临时目录验证
公共文件只读、其他用户目录不可读、私有工作区可写，以及容器重建后文件保留。
检查不会使用 `/opt/openhands` 中的真实数据。

用户目录标识必须由已验证的 Casdoor issuer 与 subject 映射生成，不能直接使用
浏览器提交的用户 ID、邮箱或文件路径。共享管理后端检查所有会话、文件、密钥、
配置、事件和 WebSocket 请求的归属。沙箱的网络也要限制跨用户访问；不同 API key
不等于网络隔离。

管理端的 Docker 控制凭据、Casdoor Client Secret、用户映射和加密主密钥必须保存在
公共挂载之外。管理端创建用户工作区时授予沙箱 uid 10001 读写权限，保持私有数据
目录不向其他宿主机用户开放；不要对真实数据递归设置全员可写权限。

## 持久化与恢复

必须一起保留或备份以下内容：

- 宿主机 `/opt/openhands/users/`：每个用户的工作区及 Agent Server 私有状态。
- Docker 卷 `openhands-control-plane-state`：每用户后端访问密钥和加密密钥。
- Docker 卷 `openhands-casdoor-data`：身份、应用、组织和签名证书数据库。
- Docker 卷 `openhands-casdoor-sessions`：Casdoor 会话。
- 仓库 `.openhands-deployment/casdoor/`：登录客户端和首次初始化配置。
- 私有 `.env.deployment` 和 `casdoor/passwords-applied.json`：期望密码与上次应用状态，
  用于后续密码同步；后者为 `0600` 权限，不是密码配置来源。

首次原型使用的 `.tmp/openhands-deployment` 会自动迁到专用目录，保持原密钥不变。
不要将管理入口的 Docker socket 或控制状态卷挂到用户沙箱中。
新增用户通过 Casdoor 管理台添加到 `openhands` 组织；公开注册默认关闭。

当前部署已验证登录、数据隔离、会话和文件持久化以及服务重启恢复。
自动化调度服务和内置 VS Code 在此部署中尚未启用；模型 API Key 需要用户配置，
尚未验证真实推理。这些限制不影响已验证的登录、沙箱及文件隔离检查。

## 可复现的真实浏览器检查

无需启动容器的部署脚本测试：

```bash
npm run test:deploy:wsl
```

该命令检查环境变量校验、固定账号初始化、密码同步、重复执行和密钥保留。
独立临时 Casdoor 密码轮换检查可使用
`node docker/checks/casdoor-passwords.live.mjs`，不操作已部署账号。

先按根锁文件安装验证依赖：`npm ci --ignore-scripts`。
验证使用上游沙箱镜像内的 Chromium，不需要另行安装宿主机浏览器。
先在 env 文件中设置 `OPENHANDS_TEST_PASSWORD`，运行一次部署以创建验证用户：

```bash
npm run deploy:wsl:verify
```

包装脚本自动启动并清理临时浏览器容器。检查会创建并清理自己的临时会话和文件，
重建 `test` 沙箱，并重启 Casdoor
和管理入口，因此应在维护时运行。不会调用模型。
证据保留在 `.openhands-deployment/evidence/`，包括登录页、各用户 Canvas 截图
和不包含凭据的 `result.json`。
Windows 侧验证了 localhost 和用户子域名的 HTTP 连通性；实际登录与页面渲染
由 Linux Chromium 验证。现有 `verify-openhands` CLI 不支持直接接入此 Casdoor
部署，因此使用单独、可复现的部署检查，未修改该验证技能及其 feature map。

## 部署验收

1. Windows 浏览器打开入口，未登录时跳转 Casdoor；伪造身份不能访问 API。
2. 用户 A、B 均可创建沙箱，修改各自工作区并恢复自己的会话。
3. A 无法通过资源 ID、文件路径、HTTP 或 WebSocket 读取或控制 B 的资源。
4. `/opt/openhands` 内的公共文件可读、不可写；其中其他用户的数据不可读。
5. 当前用户工作区可写，容器删除重建后文件和会话仍保留。
6. 沙箱不能访问管理后端的控制凭据、Docker socket 或其他用户沙箱。
7. 登出或切换账号后，不显示前一个用户在浏览器中缓存的数据。
8. Casdoor、管理后端和沙箱重启后身份映射和持久化数据保持一致。

## 用户沙箱中的 VS Code

Agent Server 1.66.0 镜像已包含 code-server。沙箱启用 OH_ENABLE_VSCODE，
并从 config/defaults.json 读取编辑器端口和路径。Canvas 会话右栏顶部的
VS Code 按钮会在用户浏览器新标签页打开 IDE。
HTTP 和 WebSocket 通过 Casdoor 网关转发至当前用户沙箱，编辑器端口不发布。
编辑器和 Canvas 使用同一工作区，并共享该用户的浏览器 origin，因此仅安装可信扩展。
编辑器随 Agent Server 启动，当前没有空闲回收。现有容器须重建并复用 workspace
和 state 挂载，才能应用启用设置。
