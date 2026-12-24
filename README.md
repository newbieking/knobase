# 知序 Knobase · 企业知识工作台

[![CI](https://github.com/newbieking/knobase/actions/workflows/ci.yml/badge.svg)](https://github.com/newbieking/knobase/actions/workflows/ci.yml)

知序是一个面向企业团队的本地知识管理与 RAG（检索增强生成）问答平台。采用 **前端 + Java 业务服务 + Python AI 服务** 三层架构，支持文档上传解析、知识库管理、三路混合检索、级联重排与可追溯引用问答，并内置自动化评测回归门禁。

> 当前为单用户本地演示版本，不包含生产级身份认证与多租户隔离。

---

## 核心亮点与实测基线

基于 `24` 篇文档 / `79` 个片段 / **`192` 条评测用例**（详见 [docs/eval-baseline.md](docs/eval-baseline.md) 与 [docs/roadmap.md](docs/roadmap.md)）：

| 维度 | 实测结果 | 说明 |
|---|---|---|
| **离线混合检索** | `docHit@5 = 0.881` · `ndcg@10 = 0.797` · `passageRecall@5 = 0.866` | BM25 + TF-IDF + LSI 三路 RRF 融合 + 本地重排 |
| **检索延迟** | **均值 `6 ms` / P95 `32 ms`** | SQLite 持久索引按内容哈希缓存分段与向量 |
| **复述类召回（paraphrase）** | 纯词面 **`0.605`** → 离线 LSI **`0.674`** → 真实向量网关 **`0.930`** | 真实网关相对纯词面基线提升 **+32.5pp** |
| **CI 回归门禁** | GitHub Actions 独立校验 | 含综合指标门槛及 `paraphrase` 独立回归门（防止语义路静默失效） |
| **拒答与契约** | `[[REFUSAL:reason]]` 三态哨兵协议 | 区分 `answer` / `refusal` / 错误，避免无引用合理拒答被误判为 502 |

---

## 目录

- [系统架构](#系统架构)
- [技术栈](#技术栈)
- [项目结构](#项目结构)
- [功能模块](#功能模块)
- [快速启动](#快速启动)
- [测试与评测](#测试与评测)
- [API 概览](#api-概览)
- [配置说明](#配置说明)
- [数据模型](#数据模型)

---

## 系统架构

```
┌──────────────────────────────────────────────────────────┐
│                    浏览器 (Port 5173)                     │
│              React 19 + TypeScript + Vite                │
│                     /api 代理 ↓                          │
├──────────────────────────────────────────────────────────┤
│              Java 业务服务 (Port 9090)                    │
│         Spring Boot 3.4 · Spring JDBC · H2              │
│                                                          │
│  · 知识库 / 文档 / 会话 / 设置 CRUD                       │
│  · 文件校验与 Base64 转发                                 │
│  · 问答编排：组装上下文 → 调用 AI → 保存结果               │
│                     ↓ HTTP (127.0.0.1)                   │
├──────────────────────────────────────────────────────────┤
│              Python AI 服务 (Port 9001)                   │
│             FastAPI · LangChain · numpy                  │
│                                                          │
│  · 文件解析 (PDF / DOCX / TXT / MD / CSV)                │
│  · BM25 + TF-IDF + 语义三路检索 + 倒数秩融合              │
│  · 本地 SQLite 索引缓存分段与向量                         │
│  · LLM 生成式问答 (LangChain ChatOpenAI)                  │
│  · 无 API Key 时降级为原文摘录检索                        │
└──────────────────────────────────────────────────────────┘
```

**请求链路**：浏览器 → Vite 代理 `/api` → Java 业务服务 → Python AI 服务

- **文件上传**：Java 校验扩展名与大小 → Base64 编码发送到 Python `/internal/parse` 获取提取文本 → 调用 `/internal/chunk` 用同一个分片器取片段数 → 入库
- **知识问答**：Java 根据数据库中的可用文档构建上下文 → 发送到 Python `/internal/query`（携带分段与检索设置）→ 获取答案与引用 → 保存会话

---

## 技术栈

| 层级 | 技术 | 版本 |
|------|------|------|
| 前端 | React, TypeScript, Vite | React 19, TS 5.7, Vite 6 |
| 前端 UI | Lucide React, React Markdown | - |
| 业务服务 | Java, Spring Boot, Spring JDBC | Java 17, Spring Boot 3.4.9 |
| 业务数据库 | H2 文件数据库 | 嵌入式 |
| AI 服务 | Python, FastAPI, Uvicorn | FastAPI ≥0.118 |
| LLM 编排 | LangChain（ChatOpenAI 生成 / Embeddings 嵌入 / DocumentCompressor 重排） | langchain-core ≥0.3, langchain-openai ≥0.3 |
| 语义检索 | numpy（截断 SVD 潜在语义路 + 向量缓存） | numpy ≥2 |
| 持久索引 | SQLite（标准库 `sqlite3`，分段与向量缓存） | 嵌入式 |
| 文件解析 | pypdf, python-docx | - |
| 配置管理 | python-dotenv | ≥1.0 |

---

## 项目结构

```
knobase/
├── frontend/                           # 前端工程（React 19 + TypeScript + Vite）
│   ├── index.html                      # 前端入口 HTML
│   ├── package.json                    # 前端依赖与脚本
│   ├── vite.config.ts                  # Vite 配置（代理 /api → Java 9090）
│   ├── tsconfig.json                   # TypeScript 配置
│   └── src/                            # 前端源码
│       ├── main.tsx                    # React 挂载入口
│       ├── App.tsx                     # 根组件：导航、路由、全局状态
│       ├── types.ts                    # TypeScript 类型定义
│       ├── api.ts                      # API 请求封装与工具函数
│       ├── ui.tsx                      # 通用 UI 组件（Badge, Brand, Modal 等）
│       ├── styles.css                  # 全局样式与设计系统
│       ├── Dashboard.tsx               # 概览页：统计卡片、趋势图、快捷入口
│       ├── Library.tsx                 # 知识库管理 + 文档列表
│       ├── Chat.tsx                    # AI 问答：会话管理、消息流、引用展示
│       └── Workspace.tsx               # AI 助手、数据分析、工作空间设置
│
├── backend/
│   ├── business-service/               # Java 业务服务
│   │   ├── pom.xml                     # Maven 依赖（Spring Boot 3.4.9）
│   │   └── src/main/
│   │       ├── java/com/knobase/business/
│   │       │   ├── BusinessApplication.java    # Spring Boot 启动类
│   │       │   ├── ApiController.java          # REST 控制器（/api/*）
│   │       │   ├── ApiModels.java              # 请求/响应 Record 定义
│   │       │   ├── ApiErrorHandler.java        # 全局异常处理
│   │       │   ├── ApiException.java           # 业务异常
│   │       │   ├── WorkspaceService.java       # 核心业务逻辑
│   │       │   ├── WorkspaceRepository.java    # 数据访问层（Spring JDBC）
│   │       │   ├── AiClient.java               # Python AI 服务 HTTP 客户端
│   │       │   └── SeedData.java               # 演示数据初始化
│   │       ├── resources/
│   │       │   ├── application.properties      # 服务配置
│   │       │   ├── schema.sql                  # 数据库建表语句
│   │       │   └── seed/documents.json         # 演示文档正文（业务与评测共用的唯一语料）
│   │       └── src/test/java/com/knobase/business/
│   │           └── BusinessApiIntegrationTest.java   # 集成测试（MockMvc + 桩 AI 服务）
│   │
│   └── ai-service/                     # Python AI 服务
│       ├── app.py                      # FastAPI 主应用（解析、分段、检索、向量缓存、问答）
│       ├── requirements.txt            # Python 依赖
│       ├── .env.example                # LLM / Embedding 网关与索引路径配置模板（复制为 .env）
│       ├── .index/                     # 本地 SQLite 检索索引（运行时生成，已 gitignore）
│       ├── eval/
│       │   ├── dataset.jsonl           # Golden set：192 条问答用例
│       │   └── run_eval.py             # 指标脚本 + markdown 报告 + 回归门
│       ├── test_app.py                 # 服务端单元测试
│       └── test_eval.py                # 评测集与指标守护测试
│
├── docs/
│   ├── roadmap.md                      # 迭代路线图与 S1/S2 实测结论
│   └── eval-baseline.md                # 检索评测基线（由 eval.run_eval 生成）
│
└── dist/                               # 前端构建产物
```

---

## 功能模块

### 1. 概览仪表盘 (Dashboard)

- 知识库总数、文档总数、知识片段数、问答次数统计卡片
- 近 30 天查询量与 Token 用量趋势图
- 最近活动流（上传、问答、创建等操作记录）
- 系统健康状态（业务服务 + AI 服务实时监测，含检索索引就绪状态与缓存片段数）
- 快捷入口：创建知识库、上传文档、开始问答

### 2. 知识库管理 (Library)

- **创建/编辑知识库**：名称、描述、颜色标识、标签、可见范围（团队/私有）
- **文档浏览**：按知识库筛选，展示文档列表与知识片段数
- **文档导入**：
  - 文件上传：支持 PDF、DOCX、MD、TXT、CSV，单文件 ≤10MB，批量 ≤5 个
  - 文本粘贴：直接输入 Markdown 或纯文本内容
- **文档预览**：查看已解析的文本内容，支持一键下载提取结果
- **重新索引**：按当前分段设置重建知识片段
- **删除操作**：支持单文档或批量删除，级联清理关联数据

### 3. 文档中心 (Documents)

- 全局文档列表视图，跨知识库展示所有文档
- 文件类型图标、大小、片段数、更新时间
- 上传、预览、删除、重新索引操作

### 4. AI 问答 (Chat)

- **知识范围选择**：可选全部知识库或限定单个知识库
- **对话管理**：自动创建会话，携带最近 50 条历史消息作为上下文（模型端再看最近 6 条）
- **引用追溯**：每条回答标注来源编号 [1] [2]…，点击可查看文档名、页码、原文摘录与相关度评分
- **双模式运行**：
  - **Connected 模式**（配置了 API Key）：通过 LangChain ChatOpenAI 调用 LLM 生成式回答
  - **Local 模式**（无 API Key）：降级为 BM25 + TF-IDF + 语义检索的原文摘录
- **会话历史**：侧边栏展示历史对话，支持切换与删除
- **快捷操作**：从文档预览直接发起提问，自动填充问题与知识库范围

### 5. AI 助手 (Agents) — BETA

- 预置助手角色模板，快速启动特定场景的问答
- 一键跳转到问答页并带入预设问题与知识库

### 6. 数据与评估 (Analytics)

- 查询统计：总次数、周环比变化、平均延迟、成功率
- 趋势图表：近 30 天查询量与 Token 用量
- 活动日志：所有操作的审计记录

### 7. 工作空间设置 (Settings)

- 工作空间名称
- 检索参数配置：
  - 分段大小 (chunkSize)：128 ~ 8192 字符预算（按字符计，含句级重叠；默认 650）
  - 返回条数 (topK)：1 ~ 20
  - 生成温度 (temperature)：0.0 ~ 2.0
  - 混合检索开关 (hybridSearch)
  - 重排序开关 (reranking)

---

## 快速启动

### 方式一：Docker Compose 一键启动（推荐）

无需本地安装 Node / Java / Python，默认以离线检索模式启动（如需连接 LLM / Embedding / Rerank 网关，可在根目录创建 `.env` 并填入对应变量）：

```bash
docker compose up --build -d
```

启动后访问 `http://localhost:5173`。停止并清理容器可执行 `docker compose down`（H2 数据库与 SQLite 检索索引通过命名卷持久化）。

### 方式二：本地手动启动

#### 环境要求

- **Node.js** ≥ 18
- **Java** 17+
- **Maven** 3.8+
- **Python** 3.11+

### 1. 启动 Python AI 服务

```bash
cd backend/ai-service

# 创建虚拟环境（首次）
python -m venv .venv
.venv/Scripts/activate        # Windows
# source .venv/bin/activate   # macOS/Linux

# 安装依赖
pip install -r requirements.txt

# 配置 LLM（可选，不配置则使用本地摘录检索模式）
cp .env.example .env
# 编辑 .env 填入 LLM_API_KEY、LLM_BASE_URL、LLM_MODEL_ID
# 语义召回可选配 EMBEDDING_*（OpenAI 兼容 /v1/embeddings）；模型重排可选配 RERANK_*；不配则走离线链路

# 启动服务 → http://127.0.0.1:9001
python app.py
```

### 2. 启动 Java 业务服务

```bash
cd backend/business-service

# 启动服务 → http://127.0.0.1:9090
mvn spring-boot:run
```

首次启动会自动创建 H2 数据库文件并注入演示数据（6 个知识库、24+ 份文档）。

### 3. 启动前端开发服务器

```bash
cd frontend

# 安装前端依赖（首次）
npm install

# 启动开发服务器 → http://localhost:5173
npm run dev
```

Vite 会自动将 `/api` 请求代理到 Java 业务服务 (9090)。

---

## 测试与评测

```bash
# 前端类型检查与构建
cd frontend && npm run build

# Java 业务服务集成测试（MockMvc + 桩 AI 服务，不需要 Python 在跑）
cd backend/business-service && mvn verify

# Python AI 服务单元测试（app + 评测集守护，共 58 个）
cd backend/ai-service && python -m unittest discover
```

Windows 控制台输出中文报告前先设置 `PYTHONIOENCODING=utf-8`。

### 检索评测

评测直接跑在业务同一份代码与同一份语料上（`seed/documents.json`），无需启动任何服务：

```bash
cd backend/ai-service

python -m eval.run_eval --check-corpus                    # 片段数与分片器是否一致
python -m eval.run_eval                                   # markdown 报告
python -m eval.run_eval --out ../../docs/eval-baseline.md # 重新生成基线文件
python -m eval.run_eval --only paraphrase                 # 按用例类型或 id 过滤
python -m eval.run_eval --no-hybrid --json                # 对比检索开关
python -m eval.run_eval --min docHit@5=0.86 --max falseRefusal=0.15   # 回归门
python -m eval.run_eval --only paraphrase --min docHit@5=0.64         # 复述类单独立门
```

指标口径：`docRecall` / `docHit` / `passageRecall` / `rr`(MRR) / `ndcg` 取 @1/@3/@5/@10；
`refusal`（应拒答且确实无引用）、`falseRefusal`（可答却被拒）、`answerCoverage`
（本地摘录答案覆盖期望要点的比例）。当前基线与解读见 `docs/eval-baseline.md` 和
`docs/roadmap.md` 的 S1/S2 结论。

CI（`.github/workflows/ci.yml`）跑上面三条 job，并在 AI 服务 job 里以
`docHit@5 ≥ 0.86`、`ndcg@10 ≥ 0.78`、`passageRecall@5 ≥ 0.85`、`refusal ≥ 0.45`、
`falseRefusal ≤ 0.15` 作为回归门，另外把复述类单独设门（`--only paraphrase`，
`docHit@5 ≥ 0.64`）——综合门槛会被 exact 类的高分掩盖，语义路静默失效时不会报警；
评测用 `RAG_INDEX_PATH` 指向 runner 临时目录，不污染工作区。

---

## API 概览

### 前端 → Java 业务服务 (`/api`)

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/bootstrap` | 获取全量初始化数据（知识库、文档、会话、设置、统计） |
| GET | `/health` | 系统健康检查（业务服务 + AI 服务状态 + AI 索引状态 `aiIndex`/`aiChunks`） |
| POST | `/knowledge-bases` | 创建知识库 |
| PATCH | `/knowledge-bases/{id}` | 更新知识库 |
| DELETE | `/knowledge-bases/{id}` | 删除知识库（级联删除文档） |
| POST | `/documents` | 上传文件（multipart/form-data） |
| POST | `/documents/text` | 导入文本内容 |
| DELETE | `/documents/{id}` | 删除文档 |
| POST | `/documents/{id}/reindex` | 重新索引文档 |
| GET | `/documents/{id}/download` | 下载提取的文本 |
| POST | `/chat` | 发起知识问答 |
| GET | `/sessions` | 获取会话列表 |
| DELETE | `/sessions/{id}` | 删除会话 |
| PUT | `/settings` | 保存工作空间设置 |

### Java → Python AI 服务 (`/internal`)

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/health` | AI 健康检查：`status`、`mode`、`model`、`index`（ready/unavailable）、`indexedChunks`、`indexedDocuments`、`vectorCache`、`semantic`（最近一次检索实际走的路：gateway/lsi，网关失败后显示 lsi） |
| POST | `/internal/parse` | 解析文件（Base64），返回提取文本 |
| POST | `/internal/chunk` | 按检索侧同一分片器统计片段数，返回 `chunkCount` |
| POST | `/internal/index/purge` | 丢弃某文档的全部缓存分段与向量（文档删除或重建索引后由业务服务调用） |
| POST | `/internal/query` | 执行检索与问答，返回答案、引用、耗时 |

---

## 配置说明

### Python AI 服务 (.env)

```env
# LLM 模型网关配置（整个文件可省略，留空即本地摘录检索模式）
LLM_API_KEY=              # 留空则使用本地检索模式
LLM_BASE_URL=https://api.openai.com/v1   # OpenAI 兼容 API 地址
LLM_MODEL_ID=gpt-4o-mini                 # 模型标识
LLM_MODEL_NAME=GPT-4o mini              # 模型显示名称
LLM_TIMEOUT_SECONDS=25                   # 网关超时，取值被夹到 1~60 秒

# 语义召回配置（可选，两者同时填写才生效）
EMBEDDING_API_KEY=                       # 留空则语义路走离线 LSI
EMBEDDING_BASE_URL=https://api.openai.com/v1
EMBEDDING_MODEL_ID=                      # OpenAI 兼容 /v1/embeddings 的模型标识

# 模型重排配置（可选，三项同时填写才生效；留空则只用本地重排）
RERANK_API_KEY=                          # 留空则跳过模型重排
RERANK_BASE_URL=                         # DashScope 原生 text-rerank 完整地址，原样使用（不做路径补全）；如 https://dashscope.aliyuncs.com/api/v1/services/rerank/text-rerank/text-rerank
RERANK_MODEL_ID=                         # 重排模型标识（单次最多 30 个候选，超时 10 秒即回落到本地序）

# 本地检索索引（SQLite）路径，留空则用 backend/ai-service/.index/retrieval.db
RAG_INDEX_PATH=
```

支持任何 OpenAI 兼容的 API 端点（OpenAI、Azure OpenAI、本地 Ollama、vLLM 等）。
注意 DeepSeek 等只提供补全、不提供 `/v1/embeddings` 的网关无法开启向量路——此时语义召回
仍由离线 LSI 承担，`/health` 的 `semantic` 字段会显示 `lsi`。

### Java 业务服务 (application.properties)

```properties
server.port=9090                                    # 业务服务端口
knobase.ai.base-url=http://127.0.0.1:9001           # AI 服务地址
knobase.ai.timeout-seconds=90                       # AI 请求超时
spring.datasource.url=jdbc:h2:file:./data/knobase   # H2 数据库路径
knobase.seed.enabled=true                           # 是否注入演示数据
```

### 前端 (vite.config.ts)

```typescript
server: {
  port: 5173,
  proxy: { '/api': { target: 'http://127.0.0.1:9090' } }
}
```

---

## 数据模型

### 数据库表结构 (H2)

| 表名 | 说明 |
|------|------|
| `knowledge_bases` | 知识库：名称、描述、颜色、标签、可见范围 |
| `documents` | 文档：所属知识库、类型、大小、片段数、提取文本 |
| `chat_sessions` | 对话会话：标题、消息历史 (JSON) |
| `workspace_settings` | 工作空间设置（单行 JSON） |
| `activities` | 活动日志：类型、标题、描述、时间 |
| `daily_stats` | 每日统计：查询数、成功数、Token 数、延迟 |
| `app_meta` | 元数据（种子数据版本标记） |

### 检索流程

```
用户提问
  ↓
本地 SQLite 索引按内容哈希取片段（未命中才重新分段并回写）
  ↓
中文分词（单字 + Bigram + 拉丁词）
  ↓
┌──────────┬──────────────┬──────────────────┐
│ BM25 关键词 │ TF-IDF 余弦    │ 语义路（LSI / 向量） │
└────┬─────┴──────┬───────┴────────┬─────────┘
     ↓   加权倒数秩融合 (RRF，三路)    ↓
     └────────┬───────────┘
              ↓
      级联重排（本地覆盖率/短语 → 配置后交模型打分）
              ↓
      去重 + 上下文预算裁剪
              ↓
      组装 Prompt → LLM 生成回答
              ↓
      解析引用编号 → 返回答案 + 引用
```

- **混合检索**：BM25 捕捉关键词精确匹配，TF-IDF 余弦相似度与语义路各自成榜，按权重做三路 RRF 融合
- **语义路**：默认用截断 SVD 的离线 LSI（零外部依赖、结果可复现）；配置 `EMBEDDING_*` 后换成 OpenAI 兼容
  `/v1/embeddings` 的真向量，片段向量按内容哈希缓存在本地索引里
- **持久索引**：分段结果、词频与向量统一落在 SQLite，键含分段器版本与 `chunkSize`，文档改动即失效，
  因此检索延迟不再随语料规模线性增长；索引不可写时自动退回内存计算。缓存读回要求分段清单完整
  （半份缓存会被重建），容量淘汰以整篇文档为单位，文档删除或重建索引后业务服务会调用
  `/internal/index/purge` 清掉该文档的全部缓存
- **拒答判据**：词面完全无证据即拒答；只有模型校准过的向量相似度（逐条片段都要 ≥ `VECTOR_EVIDENCE_FLOOR`，
  不是只看榜首）能在零词面证据时单独召回，LSI 分数因量级随语料规模漂移不享有这个权利
- **中文分词**：针对中文文本特性，采用单字 + 双字组合 (Bigram) 的分词策略，配合自定义停用词表
- **重排序**：先按查询术语覆盖率与短语精确匹配做本地重排；配置 `RERANK_*` 后取本地 Top-30 交给模型
  打分重排，响应非法或超时即整单回落到本地序，且不再混入未评分的尾部候选
- **上下文预算**：控制送入 LLM 的总文本量（默认 5000 字符），避免超出 Token 限制
