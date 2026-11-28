# PRD · 多沙箱 + 可插拔沙箱后端（Docker 容器 / K8s Pod）

> 状态：草案（核心决策已确认）
> 关联技术规格：[`SPEC.md`](./SPEC.md) · 评审辅助：[`../../.pr/multi-sandbox.html`](../../.pr/multi-sandbox.html)

## 1. 背景与问题

当前 WSL 多用户部署（`docker-compose.wsl.yml` + `docker/control-plane/`）把两个概念焊死：

1. **一个用户只能有一个沙箱** —— 网关按 `tenantId` 建/复用唯一一个 Docker 容器（`docker/control-plane/tenants.mjs:24` `ensure(tenantId)`）。
2. **沙箱后端只有 Docker 一种** —— 网关直接打 Docker socket 建容器、配 mount、管生命周期。

由此产生的两个痛点：

- 用户无法同时拥有多个隔离沙箱（多项目 / 多环境 / 不同镜像）。
- 无法接入**外部已有的执行环境**（如 K8s 集群里已经 provision 好的 pod），必须由 OpenHands 自己建容器。

## 2. 目标与非目标

### 目标

| 编号 | 目标 |
|---|---|
| G1 | 用户 : 沙箱 = **1 : N** |
| G2 | 沙箱 : 会话 = **1 : M**（保持现状，每个沙箱一个 agent-server 承载多会话） |
| G3 | 沙箱后端**可插拔**：Docker 容器（管生命周期）+ K8s Pod（不管生命周期）并存 |
| G4 | K8s pod 由**外部**创建/管理，OpenHands 只做"注册/注销 + 使用/不使用" |
| G5 | 多租户隔离不被破坏（用户之间、沙箱之间） |

### 非目标（本期明确不做）

- ❌ 不管理 K8s pod 生命周期（建/删/pause/resume/重启）。
- ❌ 不改 agent-server 的对外 REST/WS 契约。
- ❌ 不自造沙箱运行时（pod 内跑开源 agent-server 镜像，连接信息由外部发现源提供）。
- ❌ 不实现跨用户共享沙箱。
- ❌ 不实现沙箱内自动扩缩容 / 调度。

## 3. 用户故事

- **US1**：作为用户，我可以**注册多个沙箱**，并在它们之间切换。
- **US2**：作为用户，我可以把一个**已存在的 K8s pod** 注册成我的沙箱；pod 的连接信息（key/端口/宿主地址）由外部平台发布，OpenHands 自动发现。
- **US3**：作为用户，我在**每个沙箱里可以开多个会话**，会话之间隔离（文件、历史互不可见）。
- **US4**：作为平台运维，我**不负责 K8s pod 的创建与销毁**；pod 被外部删掉后，OpenHands 只需把该沙箱标记为不可达。

## 4. 功能需求

### FR1 · 沙箱注册表

- FR1.1 以 `(tenantId, sandboxId)` 为主键维护用户的沙箱列表。
- FR1.2 支持注册、注销、查询、激活（选中）。
- FR1.3 每条记录含：provider 类型、目标地址、凭据、状态。

### FR2 · 可插拔 Provider

- FR2.1 定义统一 `SandboxProvider` 接口（解析/注册/注销）。
- FR2.2 `DockerProvider`：完整生命周期（建/启/停），迁移自现有 `TenantSandboxes`。
- FR2.3 `K8sPodProvider`：**只管注册/使用**，不建不删不重启 pod。

### FR3 · K8s pod 连接信息发现

- FR3.1 pod 侧把连接信息（agent key、pod 端口、宿主 IP:port）**发布到外部发现源**。
- FR3.2 发现源两种形态：**早期**共享挂载网盘（读文件）；**后期**独立平台 API。
- FR3.3 `K8sPodProvider` 通过发现源获取连接信息；OpenHands **不落库原始 key**，使用时现取（可短 TTL 缓存）。
- FR3.4 注册 = 记录"哪个 pod 是哪个用户的哪个沙箱"；使用 = 从发现源取连接信息并路由。

### FR4 · 路由与鉴权

- FR4.1 网关按 `tenantId + sandboxId` 选择目标沙箱（取代现在的只按 `tenantId`）。
- FR4.2 每沙箱注入各自的 session key，互不串用。
- FR4.3 现有 `/api/*`、`/sockets/*` 路径保持不变，只改目标选择逻辑。

### FR5 · 前端

- FR5.1 `Backend` 增加 `sandboxId` 维度。
- FR5.2 提供"注册沙箱 / 切换沙箱"入口。
- FR5.3 沙箱列表按用户持久化、按 origin 隔离（沿用现有 localStorage 隔离）。

## 5. 非功能需求

| 编号 | 需求 |
|---|---|
| NFR1 隔离 | Docker 沙箱沿用现有挂载+遮蔽策略；K8s pod 由 pod 自身保证（volume/securityContext/NetworkPolicy）。注册表必须显式记录 provider 类型，避免用 Docker 假设对待 K8s pod。 |
| NFR2 安全 | 每沙箱独立凭据；网关继续剥离客户端传入的 auth 头后注入沙箱 key（`server.mjs:135`）。 |
| NFR3 可观测 | pod 被外部删除后，注册表能标记"已注册但不可达"（健康探测），而非崩溃或误重建。 |
| NFR4 兼容 | 现有单沙箱部署的用户无感知迁移：老数据自动成为一条 `sandboxId="default"` 的记录。 |

## 6. 验收标准（可测试）

- **AC1**：同一用户注册 2 个沙箱后，能在两者间切换；会话分别落在对应沙箱，文件互不可见。
- **AC2**：注册一个已存在的 K8s pod 后，OpenHands 从发现源（网盘/平台 API）取到连接信息，能正常开会话、跑命令、收 WebSocket 事件。
- **AC3**：不提供任何 K8s API 凭据也能完成 AC2（只读发现源，不碰 K8s）。
- **AC4**：外部删除该 pod 后，切换/使用该沙箱得到"不可达"提示，OpenHands 不尝试重建 pod。
- **AC5**：老部署升级后，原有用户仍能登录并恢复原有会话（迁移无感）。
- **AC6**：用户 A 无法通过任何接口访问用户 B 的沙箱（多租户隔离回归通过）。

## 7. 分期与优先级

| 阶段 | 内容 | 优先级 |
|---|---|---|
| P0 | 注册表抽象 + 路由键改为 `tenantId+sandboxId` + DockerProvider 迁移（等价重构，行为不变） | 必须 |
| P1 | K8sPodProvider（发现源=共享网盘，纯注册+路由） | 必须 |
| P2 | K8sPodProvider 发现源切换到平台 API | 应当 |
| P3 | 前端沙箱列表/注册/切换完整 UX | 必须（与 P1 同步） |

## 8. 已确认决策

| 问题 | 决策 |
|---|---|
| sandboxId 承载方式 | **子域名** `u-<tenant>-<sandbox>.localhost:8000` |
| pod 连接信息来源 | pod 把 key/端口/宿主 IP:port 发布到**独立平台**；早期先写到**共享挂载网盘**，OpenHands 通过平台 API（后期）/网盘（早期）获取 |
| 默认沙箱 | **固定 `default`**（用户手动切换） |
| 发现源失败语义 | 标记 `unreachable`（不崩溃、不重建 pod） |
| 会话↔沙箱绑定 | 会话天然归属创建它的沙箱，不额外记录字段；前端按活动沙箱展示会话列表（切换沙箱 = 切换 backend） |
