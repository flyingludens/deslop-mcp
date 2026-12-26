# deslop-mcp — 去 AI 味 MCP 服务

一个标准 MCP（Model Context Protocol）stdio 服务，围绕三件事做：

1. **给文本去 AI 痕迹 / 生成无 AI 腔的文本**：三层方案并用——写前提示词约束、纯本地安全清理、带事实守卫的分块 LLM 改写；改坏数字或代码会自动重试，救不回来就保留那一段原文。
2. **分析评估文字的 AI 味并给出润色报告**：46 条带证据分级的规则 + 句长/段长/同构分布指标，给出「AI 写作特征指数」、逐条原文位置与改法、防误改保护清单、可下载的 Markdown 润色报告，并支持改写前后对比验收。
3. **为提示词加入去 AI 味字段**：把「写得像人话」拆成具体可执行的约束写进提示词，按体裁（观点文、技术文档、学术、商务、社媒、小说、公文）调节语域，支持精简/标准/完整三档长度、原提示词冲突检测与作者语气样本学习。

> **重要边界（先说清楚）**
> - `aiToneScore`（AI 写作特征指数，0–100）衡量的是「常见 AI 模板套路在文中的密度」，**不是 AI 生成概率**，也不承诺通过朱雀、GPTZero、Originality、Turnitin 等任何外部检测器。公开对照实验已证明：纯本地去套话能让内部套话分大降，但外部检测器判分可能几乎不变。
> - 「一、二、三」小标题、「这意味着 / 换句话说」、引列表的冒号（「原因如下：」）、正文问句、被动句、破折号（低密度）**不被当作 AI 铁证**。它们出现在专门的「X 级防误改保护」或「F 级模型指纹」里，防止越改越像机器。
> - 本服务**只做编辑，不鉴定作者身份**。

---

## 一、安装与构建

要求 Node.js **20 或更高版本**（开发环境实测 Node 24.16）。

```bash
cd /path/to/deslop-mcp
npm install          # 或用 pnpm install（见下方说明）
npm run build        # 编译 TypeScript 到 dist/
npm test             # 构建并运行全部测试（当前 61 条）
```

产物入口：`dist/index.js`（已在首行带 `#!/usr/bin/env node`）。

CLI 自检：

```bash
node dist/index.js --version
# 输出：0.1.0
node dist/index.js --help
```

**关于包管理器**：
- `npm install` 直接可用。
- 若使用 `pnpm` 且遇到 `ERR_PNPM_IGNORED_BUILDS: esbuild` 提示：这是 pnpm 默认拦截依赖安装脚本的保护机制，`esbuild` 只被 `tsx`（跑测试时用）间接依赖，`npm run build` 和正式运行 `node dist/index.js` 用的是 `tsc` 和 Node 原生 ESM，不受影响。
- 中文分词用了可选依赖 `@node-rs/jieba`。若当前平台装不上这个可选原生包，代码会自动回退到内置正则分词，服务照常启动。

**本地 LLM 配置（可选）**：不配任何环境变量也能用全部功能（走 `local` 引擎、`guided` 工作单和提示词字段）。如果想让 MCP 服务自己直接调模型出深度改写稿（`engine="llm"`），配置以下环境变量：

| 环境变量 | 说明 | 示例 |
| --- | --- | --- |
| `DESLOP_LLM_BASE_URL` | OpenAI 兼容接口根地址（`/v1`） | `https://api.openai.com/v1` 或 `http://127.0.0.1:3425/v1` |
| `DESLOP_LLM_MODEL` | 模型 id | `gpt-4.1-mini` 或网关模型名 |
| `DESLOP_LLM_API_KEY` | API 密钥（本机免鉴权网关可留空） | 在配置文件的 `env` 中显式传入 |
| `DESLOP_LLM_TIMEOUT_MS` | 单次请求超时毫秒（默认 `60000`，长文建议 `180000`） | `180000` |

也可以不写全局环境变量，在调用 `humanize_text` 时通过工具入参 `api: { baseUrl, model, apiKey, timeoutMs }` 单次指定。

---

## 二、接入各 MCP 客户端

### 1. Claude Desktop

编辑配置文件（macOS: `~/Library/Application Support/Claude/claude_desktop_config.json`；Windows: `%APPDATA%\Claude\claude_desktop_config.json`），合并下面内容（把路径换成你机器上的绝对路径）：

完整示例见 [examples/claude-desktop-config.json](./examples/claude-desktop-config.json)。

```json
{
  "mcpServers": {
    "deslop": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/deslop-mcp/dist/index.js"],
      "env": {
        "DESLOP_LLM_BASE_URL": "http://127.0.0.1:3425/v1",
        "DESLOP_LLM_MODEL": "auto/glm-5.3-flash",
        "DESLOP_LLM_API_KEY": "YOUR_KEY_IF_NEEDED",
        "DESLOP_LLM_TIMEOUT_MS": "180000"
      }
    }
  }
}
```

不配 `env` 时，在 Claude Desktop 里：调 `humanize_text` 若客户端支持 MCP sampling 会直接借 Claude 模型改；不支持时会返回本地清理稿和一份可直接发给 Claude 改写的 `brief` 工作单。保存后**完全退出并重启 Claude Desktop**。

### 2. Cursor

编辑 `~/.cursor/mcp.json`（全局）或项目内 `.cursor/mcp.json`，格式与上面相同（顶层键 `mcpServers`，`command: "node"`，`args` 指向 `dist/index.js` 绝对路径）。

### 3. Claude Code（CLI）

在终端执行（把路径换成绝对路径）：

```bash
claude mcp add deslop -e DESLOP_LLM_BASE_URL=http://127.0.0.1:3425/v1 -e DESLOP_LLM_MODEL=auto/glm-5.3-flash -- node /ABSOLUTE/PATH/TO/deslop-mcp/dist/index.js
```

Claude Code 支持 MCP prompts，可以直接用 `/mcp__deslop__humanize` 等斜杠命令。

### 4. DeepSeek Harness（DSH）

DSH 的配置方式与 Claude Desktop **完全不同**，实测依据来自本机安装的 `@deepseek-ai/dsh-mcp-client` 官方 README：

- DSH 用 Cordis patch 配置文件 `~/.dsh/profiles/<profile 名>/cordis.patch.yml`（桌面版通常是 `desktop`），顶层是一个 YAML 数组。
- 每个 MCP server 是数组中的一项：`name: '@deepseek-ai/dsh-mcp-client'` + `config: { serverName, transport: stdio, command, args, env, ... }`。
- 工具注册到模型侧的名字是 **`mcp__deslop__humanize_text`** 这种带前缀的形式。
- DSH 的 MCP 客户端**不支持 MCP prompts 模板，也不支持 MCP sampling**，但会把 server 的 `instructions` 拼进系统提示词（我们的 `instructions` 约 1.1KB，已写明无 sampling 时的工作流）。
- `toolCallTimeoutMs` 默认只有 **60000（60 秒）**，跑多段 LLM 改写容易超时被砍断，**建议显式设为 `300000`**。
- stdio 子进程会剥离父进程环境变量中名字含 `KEY` / `TOKEN` / `SECRET` / `PASSWORD` 的项，所以 API key 必须写在下方的 `env` 里。

把下面片段**追加**到 `cordis.patch.yml` 的顶层数组里（完整可拷贝文件见 [examples/dsh-cordis.patch.yml](./examples/dsh-cordis.patch.yml)，本项目不会替你改 `~/.dsh` 下的文件）：

```yaml
- id: mcp-deslop
  name: '@deepseek-ai/dsh-mcp-client'
  config:
    serverName: deslop
    transport: stdio
    command: node
    args:
      - /ABSOLUTE/PATH/TO/deslop-mcp/dist/index.js
    toolCallTimeoutMs: 300000
    startupTimeoutMs: 30000
    env:
      DESLOP_LLM_BASE_URL: 'http://127.0.0.1:3425/v1'
      DESLOP_LLM_MODEL: 'auto/glm-5.3-flash'
      DESLOP_LLM_API_KEY: ''      # 本机免鉴权网关可留空；公网 API 用 !!js process.env.你的变量名
      DESLOP_LLM_TIMEOUT_MS: '180000'
```

**在 DSH 中推荐的两种用法**：
- **一步到位（推荐）**：在配置里填好上面 `DESLOP_LLM_*`，对模型说「用 `mcp__deslop__humanize_text` 把这段文字去 AI 味，`engine` 传 `"llm"`」——MCP 服务内部直接调模型分块改写 + 保真守卫，一次拿成稿。
- **不额外花 API 钱、让当前会话模型自己改**：不配 `DESLOP_LLM_*`（或不传 `engine="llm"`），让模型按工具返回的 `brief.readyToUsePrompt` 改写原稿，然后它必须自动调 `mcp__deslop__verify_rewrite` 验收后再把终稿给你。我们的 `SERVER_INSTRUCTIONS` 已经把这条纪律写给模型了。

---

## 三、四个核心工具（Tools）

所有工具同时返回：
- `content[0].text`：给人/模型直接读的 Markdown 报告或说明；
- `structuredContent`：结构化 JSON 数据，方便程序处理与自动验收。
- 参数校验失败或运行异常时返回 `isError: true` 加中文可读原因，不会把子进程弄崩。

### 1. `humanize_text` — 给文本去 AI 味

| 参数 | 类型 / 默认 | 说明 |
| --- | --- | --- |
| `text` | string（必填） | 待处理正文 |
| `genre` | enum，默认 `general` | `general`（通用）、`essay`（观点/公众号）、`tech`（技术）、`academic`（学术）、`business`（汇报/商务）、`social`（社媒）、`fiction`（小说叙事）、`official`（公文） |
| `engine` | enum，默认 `auto` | `auto`（sampling → API → local+brief）、`local`（纯本地 A 级清理）、`llm`（直连 LLM 分块改写+守卫）、`guided`（本地初稿 + 宿主改写工作单） |
| `intensity` | `light` / `standard`（默认）/ `deep` | 轻度只去套话；标准兼顾句内改写；深度允许合并碎段、调结构（事实条目仍全保留） |
| `scope` | `in-place` / `bounded`（默认）/ `structural` | 编辑范围：原位词句 / 限定改写 / 允许结构重组 |
| `styleSample` | string，可选 | 1–3 段作者本人写的文字样本，用于模仿句长与口吻节奏（严禁搬运其中事实） |
| `protectedTerms` | string[]，可选 | 必须原样保留的专名、术语、品牌名 |
| `forbiddenTerms` | string[]，可选 | 明确不希望出现的词 |
| `targetLanguage` | string，可选 | 指定改写后的目标语言（默认保持原文语言） |
| `api` | object，可选 | `{ baseUrl, model, apiKey, timeoutMs }` 单次覆盖模型接口配置 |

**`structuredContent` 关键字段**：`rewrittenText`、`engineUsed`、`beforeScore`、`afterScore`、`scoreDelta`、`edits`（本地改了哪些词）、`fallbackBlocks`（哪些段因保真失败或调用失败回退了原文及原因）、`fidelity`（保真报告）、`brief`（`readyToUsePrompt` 工作单）、`nextStepForAgent`、`notice`。

### 2. `analyze_ai_tone` — 分析评估 + 润色报告（不改稿）

| 参数 | 说明 |
| --- | --- |
| `text`（必填） | 要分析的文本 |
| `genre`（可选） | 同上，影响体裁豁免与参考区间 |
| `protectedTerms`（可选） | 要求保护不提示改写的术语 |
| `compareText`（可选） | 传入润色后的版本，额外输出 `compare`（前后分数差、保真结果、验收结论 verdict） |
| `format`（可选，默认 `markdown`） | `markdown` 时 `content[0].text` 是完整可读报告；`json` 时 `content[0].text` 是格式化 JSON。两种情况下 `structuredContent` 都是完整结构化对象 |
| `includeSemanticChecklist`（可选，默认 true） | 是否附带需要人或模型读上下文确认的语义检查清单（比如「这里是不是假因果」「模糊归因能不能补具体来源」） |

**`structuredContent` 输出要点**：`aiToneScore`、`level`、`scoreLabel`、`tierBreakdown`（A/B/C/F/H 分层统计）、`categoryBreakdown`（按类别给命中原文片段、行号、原因与改法建议）、`xProtection`（文中出现的被误传为 AI 特征的表达，告诉用户为什么**不用改**）、`metricReferenceRows`（句长 CV、段长等分布与参考值对比）、`topPriorities`（先做什么后做什么），以及 `protectionChecks`、`semanticChecklist` 等。完整的 Markdown 润色报告在 `content[0].text` 中（可直接存成 `.md` 文件）。DSH 等客户端读 `content[0].text` 就能拿到全部人类可读内容。

### 3. `enhance_prompt` — 给提示词加去 AI 味字段

| 参数 | 说明 |
| --- | --- |
| `prompt`（可选） | 用户已有的原始提示词；`mode=fields-only` 时可不传 |
| `genre`、`intensity` | 目标体裁与强度 |
| `size` | `compact`（约 300 字短约束）/ `standard`（默认，约 800 字）/ `full`（含完整样本与自检流程） |
| `mode` | `fields-only`（默认，只返回字段本身）/ `append`（拼在原提示词后）/ `merge`（融合去重并调和冲突） |
| `stage` | `draft`（默认，从零写新稿时预防）/ `rewrite`（改已有稿时用，更强调最小必要改动） |
| `voiceSample` | 作者自己的文风样本，提取句长、第一人称习惯、破折号密度等口吻画像写进字段 |
| `lang` | `auto`（默认，跟随 `prompt` 语言）/ `zh` / `en`：英文输出全英文约束，不夹中文 |
| `forbiddenTerms` / `protectedTerms` | 用户明确禁用 / 要求保留的词 |
| `toneHint` | 补充语气要求，例如「保留犀利观点，不要圆场」 |
| `format`（默认 `markdown`） | `markdown` 带标题与代码围栏说明；`text` 直接给纯提示词正文 |

`structuredContent` 返回 `promptText`（可直接拿去喂模型的完整提示词）、`fieldsOnly`（纯字段）、`warnings`（冲突或风险提醒，如「原提示词要求口语化，与学术体裁冲突」「不少于 2000 字的要求会诱导注水」）、`mergedNotes`（融合处理时改了什么及原因）、`voiceProfile`、`fieldsAddedChars`、`metadata`。

### 4. `verify_rewrite` — 改写验收与保真守卫

| 参数 | 说明 |
| --- | --- |
| `originalText`（必填） | 原稿全文 |
| `rewrittenText`（必填） | 改后稿（可以是 `humanize_text` 出的，也可以是宿主模型自己改的） |
| `genre` / `protectedTerms` | 同前 |
| `format`（默认 `markdown`） | `markdown` 时正文第一行给验收结论，下面接完整报告；`json` 时给 JSON 文本 |

`structuredContent` 返回：`ok`（等于 `fidelity.pass`）、`fidelity`（内含 `pass` 硬保真是否通过、`reviewRecommended` 是否有需人核对的软提醒、`issues` 精确到丢了什么数字/改了哪段代码/少了哪些否定词）、`scoreBefore` / `scoreAfter` / `scoreDelta`、`verdict`（验收结论文字）、`remainingCategories`（改后残留前 5 类问题）、`rewritePromptForRepair`（`ok=false` 时自动生成的一段修复提示词，可直接交给模型重改）。`ok === false` 时不建议直接交付。

---

## 四、MCP Prompts 与 Resources（供支持的客户端使用）

- **Prompts**：`humanize`（去 AI 味改写指令模板）、`analyze_tone`（体检分析指令模板）、`deslop_prompt`（给写作任务加去味字段）。DSH 不支持 MCP prompts，忽略即可，对应能力用上面的工具都能拿到。
- **Resources**：
  - `deslop://rules`：全部 46 条规则的 JSON 目录（id、层级、类别、证据等级、说明、权重）。
  - `deslop://methodology`：方法论说明 Markdown，讲清楚分数是什么、X 级保护为什么存在、为什么改写要走守卫。

---

## 五、已知能力边界（请在使用前了解）

1. **分数不是检测器通过率**：`local` 引擎清完套话，`aiToneScore` 可能掉很多，但文章的段落骨架没动，外部 AI 检测器未必买账。要动骨架请用 `engine="llm"` 或 `guided`。
2. **范围词漂移靠「软提醒 + 人/模型复核」，不只看 `pass`**：实测里裸提示去 AI 味最常改坏的是「未排除→混杂着干扰」「可能→应该能」「can→will」，这类改动数字都在，硬守卫 `pass` 会放行；软提醒 `reviewRecommended` 在实验里把评委抓出的 11 次非 pass 全部标了出来（11/11），但误报也偏多（评委判 pass 的 53 次里有 29 次也亮了软提醒）。所以 `verify_rewrite` 返回 `ok=true` 但 `fidelity.reviewRecommended=true` 时，建议按 `issues` 里的软提醒条目扫一眼原句，而不是只看 `ok`。
3. **不替你编造事实**：原文写「大家都觉得慢」而没给数据，好的去味是写成「用户反馈加载慢」，而不是编一个「82% 的用户认为加载超过 3 秒」。本工具的守卫会拦截后者。
4. **体裁豁免不是免死牌**：公文、法律通知、论文方法部分本来就需要正式句式，系统已按体裁降低部分规则的敏感度并禁用口语化诱导，但不会保证公文读起来像朋友圈。

---

## 六、开发与复现

```bash
npm run build      # 编译到 dist/
npm test           # 全量测试（含真实 stdio 协议子进程测试，--test-force-exit --test-concurrency=4）

# 真实模型对照实验（脚本独立于编译产物，通过编译后的 dist/ 调引擎）
node scripts/eval/run-generation.mjs   # 生成原稿 + 4 臂改写稿（断点续跑）
node scripts/eval/run-judging.mjs      # 两个独立模型盲评三组维度
node scripts/eval/summarize.mjs        # 汇总本地指标与盲评结果
```

- 调研综述、被推翻的流行规则、开源项目横评与人工调参指南：见 [docs/research-and-design.md](./docs/research-and-design.md)。
- 真实模型实验结果与盲评数据：见 [docs/evaluation-results.md](./docs/evaluation-results.md)。
- 许可证：[MIT + NO CLAUDE License（MITNC-1.0）](./LICENSE)（`SPDX-License-Identifier: LicenseRef-MITNC-1.0`）：对除 Anthropic 及其关联方、Claude 模型/产品/爬虫/训练管线（Excluded Party）以外的所有人开放标准 MIT 宽松权限（**允许商业使用**、修改、分发与再授权）；未经版权持有人书面许可，Excluded Party 不得访问、复制、训练、评测或以任何方式使用本项目。注意这里的 `NC` 指 **NO CLAUDE**，不是「非商业（Non-Commercial）」。规则注释里出现的 `(MIT)` 字样是对上游开源参考项目的许可来源标注，不代表本仓库许可证。参考项目中 `lieflat-less-ai-tone` 为 CC BY-NC 4.0，本项目未复制其规则文案或代码，仅引用公开统计结论并注明出处。
