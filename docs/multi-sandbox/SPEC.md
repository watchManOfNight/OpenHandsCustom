# SPEC · 多沙箱 + 可插拔沙箱后端（技术规格）

> 状态：草案（核心决策已确认）
> 关联需求：[`PRD.md`](./PRD.md) · 评审辅助：[`../../.pr/multi-sandbox.html`](../../.pr/multi-sandbox.html)

## 1. 概述

把 WSL 多用户控制面从"Docker 编排 + 1:1 租户绑定"（`TenantSandboxes`）拆成两层：

- **SandboxRegistry** —— 生命周期无关的沙箱注册表，主键 `(tenantId, sandboxId)`。
- **SandboxProvider** —— 可插拔后端接口；`DockerProvider` 管生命周期，`K8sPodProvider` 不管。

路由键从 `tenantId` 改为 `tenantId + sandboxId`，其余对外契约（`/api/*`、`/sockets/*`、OIDC 登录）不变。

## 2. 现状（grounded）

| 环节 | 现状 | 位置 |
|---|---|---|
| 身份→租户 | `tenantDirectoryId(issuer, sub)` = sha256 | `docker/sandbox-mounts.mjs:9` |
| 沙箱编排 | `ensure(tenantId)` 建/复用唯一容器 `oh-sandbox-<tenantId>` + 网络 `oh-tenant-<tenantId>` | `docker/control-plane/tenants.mjs:24,69-70` |
| 凭据 | 每租户随机 `apiKey`+`encryptionKey`，存 `${tenantId}.json` | `tenants.mjs:60-61` |
| Docker 配置 | bind mount + tmpfs 遮蔽 + 非 root + drop caps | `docker/sandbox-mounts.mjs:48-67` |
| 路由 | `ensure(tenantId)` → `proxy.web(…, { target })` | `docker/control-plane/server.mjs:241,255` |
| 前端 backend | `Backend[]` 已 1:N | `src/api/backend-registry/types.ts:4` |

## 3. 目标架构

```
浏览器(每用户) → gateway server.mjs
                   │ authenticate()（不变）
                   ▼
              SandboxRegistry.resolve(tenantId, sandboxId)   ← 键多了 sandboxId
                   │
                   ▼
              SandboxProvider（接口）
                ├─ DockerProvider ── Docker socket ── 容器（管生命周期）
                └─ K8sPodProvider ── 发现源(网盘→平台API) 取 pod 连接信息
```

## 4. 数据模型

### 4.1 沙箱引用（注册表条目）

```ts
interface SandboxRef {
  tenantId: string;      // sha256([issuer, sub])
  sandboxId: string;     // 用户内唯一，default 为迁移来的老沙箱
  provider: "docker" | "k8s-pod";
  status: "registered" | "active" | "unreachable";
  ref: SandboxRefSpec;   // provider 专属定位信息
}

type SandboxRefSpec =
  | { kind: "docker" }                    // 容器与 key 由 DockerProvider 建/维护（沿用 ${tenantId}.json）
  | { kind: "k8s-pod"; podId: string };   // 连接信息从发现源获取，不落库原始 key

// resolve() 结果（运行时拼装，非持久化）
interface ResolvedTarget {
  target: string;    // http://<宿主IP>:<宿主端口>
  apiKey: string;    // 该 pod agent-server 的 session key（从发现源取）
}
```

### 4.2 持久化

- 现状：每租户一个 `${tenantId}.json`（`tenants.mjs:60-61`）。
- 目标：每租户一个 registry 文件/表，含该租户所有 `SandboxRef`。
- 迁移：把现有 `${tenantId}.json` 读成一条 `{ sandboxId:"default", provider:"docker", … }`，容器名/网络名向后兼容（`default` 映射回 `oh-sandbox-<tenantId>`）。

### 4.3 发现源（K8s pod 连接信息的来源）

pod 侧把连接信息发布到外部发现源；OpenHands 不落库原始 key，使用时现取。

| 阶段 | 发现源 | 形态 |
|---|---|---|
| 早期 | 共享挂载网盘 | 读网盘上的 pod 连接信息文件 |
| 后期 | 独立平台 | 调平台 API 查询 |

发现源返回的统一形状：`{ host, port, apiKey }`（宿主 IP、宿主端口、agent session key）。

## 5. 接口定义

```ts
interface DiscoverySource {
  lookup(podId: string): Promise<{ host: string; port: number; apiKey: string }>;
}
// 实现：SharedDiskDiscovery（早期，读共享网盘）/ PlatformApiDiscovery（后期，调平台 API）

interface SandboxProvider {
  readonly kind: "docker" | "k8s-pod";
  // 返回"怎么连到这个沙箱"；解析失败抛不可达，绝不隐式创建
  resolve(tenantId: string, ref: SandboxRefSpec): Promise<ResolvedTarget>;
  register(tenantId: string, sandboxId: string, ref: SandboxRefSpec): Promise<void>;
  unregister(tenantId: string, sandboxId: string): Promise<void>;
  // 生命周期方法仅 DockerProvider 实现；K8sPodProvider 抛 NotSupported
  ensure?(tenantId: string, sandboxId: string): Promise<ResolvedTarget>;
  destroy?(tenantId: string, sandboxId: string): Promise<void>;
}

interface SandboxRegistry {
  list(tenantId: string): Promise<SandboxRef[]>;
  get(tenantId: string, sandboxId: string): Promise<SandboxRef | null>;
  resolve(tenantId: string, sandboxId: string): Promise<ResolvedTarget>;
  register(tenantId: string, ref: SandboxRef): Promise<void>;
  unregister(tenantId: string, sandboxId: string): Promise<void>;
}
```

**兼容性结论**：这是控制面**内部接口重构**，对外 REST/WS 契约不变；agent-server、SDK、前端 backend 模型均无破坏性变更（前端仅加字段）。

## 6. 路由与鉴权改动（`server.mjs`）

| 现状 | 目标 |
|---|---|
| `sandboxes.ensure(session.tenantId, url.origin)`（:241） | `registry.resolve(session.tenantId, sandboxIdFromUrl(url))` |
| key 注入 `sandbox.apiKey`（:270） | 注入 `resolve()` 返回的该沙箱 key |
| WS：`ensure(tenantId)`（:306） | `resolve(tenantId, sandboxId)`（:306） |

`sandboxIdFromUrl(url)`：优先从子域名 `u-<tenant>-<sandbox>.localhost` 解析；缺失时回退 `default`。

## 7. 关键流程

1. **登录**：OIDC → `tenantId`（不变）→ 若未指定沙箱，回退 `default`。
2. **注册沙箱**（K8s pod）：`registry.register(tenantId, { provider:"k8s-pod", ref:{ podId } })` —— 只记 pod 标识，不落 key。
3. **解析/使用沙箱**：`K8sPodProvider.resolve` 调 `DiscoverySource.lookup(podId)` 现取 `{host, port, apiKey}`，返回 `ResolvedTarget`。
4. **切换沙箱**：前端切换 backend → 请求打到对应子域名 `u-<tenant>-<sandbox>.localhost` → 网关路由到目标沙箱。
5. **会话启动**：仍走 `/api/conversations`，落到选中沙箱的 agent-server（多会话隔离不变）。

## 8. 隔离与安全

- **DockerProvider**：沿用 `sandbox-mounts.mjs`（bind + tmpfs 遮蔽 + 非 root + drop caps + 独立网络）。
- **K8sPodProvider**：隔离由 pod 部署方保证（volume / securityContext / NetworkPolicy / namespace），OpenHands 不参与、不假设。
- **凭据**：每沙箱独立 key；网关 `stripClientAuth()`（`server.mjs:135`）删客户端 auth 头后注入目标沙箱 key。
- **边界警告**：两种 provider 的隔离保证**不一致**，registry 必须记录 provider 类型，禁止把 Docker 假设套到 K8s pod。

## 9. 复用结论（不自造）

- **K8s pod 沙箱**：pod 与连接信息发现由用户的**独立平台/网盘**承担，OpenHands 只做"发现源读取 + 路由"，不自写 pod 编排。可选复用 `kubernetes-sigs/agent-sandbox`（Apache-2.0，SDK 已对接 `AgentSandboxWorkspace`），但本期以"发现源"为主。
- **Provider 接口范式**：参考 DevPod（MPL-2.0）"每 provider 实现同一接口、client-only、BYO infra"；Daytona/Coder（AGPL-3.0）只借鉴架构，不内嵌代码。

## 10. 文件改动清单

| 文件 | 动作 | 说明 |
|---|---|---|
| `docker/control-plane/tenants.mjs` | ✏️ 拆 | Docker 编排迁到 DockerProvider；租户→沙箱映射交给 registry |
| `docker/control-plane/registry.mjs` | 🟢 新 | SandboxRegistry |
| `docker/control-plane/provider.mjs` | 🟢 新 | SandboxProvider 接口 + DockerProvider + K8sPodProvider |
| `docker/control-plane/discovery.mjs` | 🟢 新 | DiscoverySource：SharedDiskDiscovery（早期）/ PlatformApiDiscovery（后期） |
| `docker/control-plane/server.mjs` | ✏️ 改 | 路由键 `tenantId+sandboxId`；key 注入按沙箱 |
| `docker/sandbox-mounts.mjs` | ⚙️ 保留 | 仍归 DockerProvider |
| `src/api/backend-registry/types.ts` | ✏️ 改 | `Backend` 加 `sandboxId?` |
| 前端 沙箱列表/注册/切换 | 🟢 新 | 复用现有多 backend 能力 |
| `docs/WSL_MULTIUSER_DEPLOYMENT.md` | ✏️ 改 | 补多沙箱 + K8s pod 后端说明 |

## 11. 已确认决策

① `sandboxId` 用子域名；② pod 连接信息经独立平台（早期共享网盘）发现；③ 默认沙箱固定 `default`；④ 发现源失败 → 标记 `unreachable`（不崩溃、不重建 pod）；⑤ 会话天然归属创建它的沙箱，不额外记录字段——前端按活动沙箱（=活动 backend）展示会话列表，切换沙箱即切换 backend，复用现有 per-backend 会话列表/最近会话（`last-conversation-store.ts` 按 `backendId` 键）。

## 12. 风险

- **隔离保证不一致**（Docker 由 OpenHands、K8s 由部署方）→ registry 显式区分 provider。
- **状态漂移**（pod 被外部删除）→ health probe + `unreachable` 状态，不做生命周期动作。
- **前端身份模型**：backend 与 sandbox 必须一对一绑定，避免两套身份混用。
