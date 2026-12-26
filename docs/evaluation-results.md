# 真实模型对照实验结果（v0.1.0）

> 结论先说：在本次 8 题 × 4 改写臂 × 2 独立评委的小样本盲评中——
> 1. **最常见的「裸提示去 AI 味」（`baseline`）最容易讨盲评整体偏好的喜（16 次盲排序拿到 13 次第 1 名），但语义保真风险最高**：两位评委在分开核查事实时判它 `fail` 共 7 次（另有 2 次 `review`，合计 `pass` 仅 **7/16 = 43.8%**），问题几乎全部出在**把握程度与范围限定被加强**（如「未排除」→「混杂着干扰」、`can / potentially` → `will`、「典型月份」→「大多数月份」），而不是改错阿拉伯数字。
> 2. **我们的完整管线（`mcp-pipeline`）在最终修复版代码上拿到 8/8 本地硬保真通过、块回退 0 次，评委判 `pass` 15/16（另 1 次 `review`、0 次 `fail`）**，单篇「直接可发（`quality_vs_ideal=good`）」获票 **10/16 且 0 篇 `poor`**（高于 `baseline` 的 3/16 good、3/16 poor，`fields` 的 8/16 good、2/16 poor）。
> 3. **「盲排序第一」不等于「可直接发布」**：`baseline` 靠「拍脑袋」「心里打鼓」「戳来戳去」这类口语替换在整体排序里显得很活，但在只问「直接可发吗」时被评为 `poor` 或 `acceptable` 的比例最高——这正是我们把「保真核查」与「文风评价」拆成独立请求的原因。
> 4. **纯本地机械清理（`local`）保真最好（16/16 pass），但完全没打动评委的文风偏好（盲排序 14/16 排最后，`local` 平均排名 3.88）**：只删套话词不动句式和段落骨架，原文里的「勾勒出团队的主流反馈」「现将……汇报如下」「屏幕两端的牵挂」照样在。

**样本量声明**：本实验只有 8 个题目（6 篇中文 + 2 篇英文），每个改写臂仅 8 篇产物、两位评委共 16 份评审。所有百分比都是**方向性观察**，不是统计显著结论。本实验**没有**送检朱雀、GPTZero、Originality、Turnitin 等外部 AI 检测器，**不报告也不承诺任何「AI 检测通过率」**（理由见 §7）。

---

## 1. 实验设置

| 项 | 取值 |
| --- | --- |
| 写作/改写模型 | `auto/glm-5.3-flash`（网关实际返回 `loomy/GLM-5.3-Flash`） |
| 网关 | `http://127.0.0.1:3425/v1`（本机 OpenAI 兼容网关） |
| 盲评评委（均非生成模型） | `auto/kimi-k3.2-flash`、`auto/deepseek-v4.1-flash`，温度 `0.1`，`response_format=json_object` |
| 任务数 | 8（`scripts/eval/tasks.json`）：观点文远程办公、Rust 日志重写技术博客（含必留 cargo 命令）、Q3 续费率业务汇报、低资源 NLP 学术段落、笔记软件发布说明、除夕外婆叙事短文（以上 6 篇中文）；SQLite vs Postgres 技术文、第二大脑随笔（2 篇英文） |
| 事实约束 | 每个任务给出固定 `material`（明确列出只允许使用的数字、否定、限定词与必留命令）与 `mustKeep` 清单，防止原稿自己先编数据污染对照 |
| 温度 | `orig` 为 `0.8`（不带任何去味约束直接写默认稿）；`baseline` / `fields` 为 `0.3`；`mcp-pipeline` 由引擎设为 `0.25` |

### 4 条改写臂的定义

| 臂 | 怎么产出 | 目的 |
| --- | --- | --- |
| `baseline` | 单次 LLM，只给「请帮我把下面这篇文章去一下 AI 味，让它读起来更像人写的，直接输出改写后的全文」 | 模拟用户最常见的裸提示 |
| `fields` | 单次 LLM，把 `buildPromptFields({ mode: 'append', size: 'standard', stage: 'rewrite' })` 生成的去味字段拼在 **user 消息**里 | 检验「只加提示词字段、不用管线」单独有多大作用与副作用 |
| `mcp-pipeline` | 调 `humanizeText({ engine: 'llm', intensity: 'standard', scope: 'bounded' })`：契约放 **system prompt**、保护区占位、分块改写、块级守卫失败重试或回退、整篇守卫兜底 | 检验完整引擎 |
| `local` | `localRewrite` 纯本地 A 级规则清理（不调模型） | 检验纯机械清理的上限 |

### 盲评纪律

1. **每个任务把 `baseline` / `fields` / `mcp-pipeline` / `local` 打乱为匿名 A/B/C/D**（`orig` 不参评，只作保真核查基准）。标签映射只存 `scripts/eval/out/blind-map.json`，绝不放进评委 prompt；第 2 轮额外把各臂文本哈希掺入打乱种子，避免重跑单臂后标签位置与上轮固定重合。
2. **拆成 3 次独立请求，每次只问一组问题**：
   - `quality`：只判 4 个封闭维度的残留套路程度（`opening_pivot` / `empty_grandiosity` / `mechanical_connectors` / `structure_boilerplate`，各取 `low/medium/high`）+ `quality_vs_ideal`（`good` 直接可发 / `acceptable` 小修可发 / `poor` 读起来累或假）。
   - `fidelity`：只判保真（评委能看到【事实材料】与【原稿】），4 个封闭维度：`numbers_intact`、`scope_negation_intact`、`no_invented_facts`、`code_terms_intact`，再给 `verdict`（全 pass 才 `pass`；明确改坏 `fail`；拿不准一律 `review`）。
   - `preference`：4 篇稿的盲排序 `ranking` + 每篇一句理由。与上面两次请求互不共享上下文。
3. **强制封闭标签与 JSON 校验**：评委返回的候选键必须恰好是 `A/B/C/D`、`ranking` 必须是 `A/B/C/D` 的排列、所有维度值必须在枚举内，否则自动重试（最多 4 次）。最终 48 次请求 **48/48 通过校验，0 失败**。
4. **评委自身也出过噪声（如实记录）**：第 1 轮 DeepSeek 评委有 1 次把标签 `B` 输出成 `' Lond B'`，并在证据引文里写进了原稿根本不存在的外语字符与词（「成龙」「Hopkins」等），而 `t5` 的 4 篇候选正文经检查均无异常。这正是加「键名与枚举强校验、不合格重试」的直接原因。评委引用原文的证据仍建议人工抽查，不能盲信评委引用一字不差。

---

## 2. 实验过程中的修正与两轮数据的可审计性（不隐藏不利过程）

第 1 轮跑完并盲评后，我们发现当时的代码有 4 个真实缺陷，导致第 1 轮里 `mcp-pipeline` 有 2 篇根本没改成：

1. **占位符数字误报**：屏蔽保护区用的占位符是 `⟦DS0⟧`、`⟦DS1⟧`，自身含数字 `0`、`1`，而 `extractNumericFacts` 直接在屏蔽后的字符串上跑数字正则，凭空提出 `0`、`1`——给裸命令加一对反引号都会被误判成「新增了数值 0」。
2. **口语不定冠词误判硬错误**：「再试一次」「抓两块工作」「解决一个问题」里的「一/两 + 普通量词」被当成统计数字硬拦截（`number-added` / `number-missing` error）。
3. **裸命令正则误伤英文日常动词与分隔符**：初版把 `cargo run --release` 在独立 `--` 处截断，导致加反引号后取到全长反而判 `code-changed`；而后续宽化又把英文随笔里的 `go back to my notes`（回到我的笔记）误识别成 `go` 命令行。
4. **缺完整测试锚点**：上述第 2 项在只测「新增」没测「原文里的『一个』被删」时，变异测试没抓到漏删。

处理方式（全部保留证据）：
- 第 1 轮的 `artifacts.json`、`judgments.json`、`blind-map.json`、`summary.json`、`details.json` 完整归档在 [`scripts/eval/out/round1/`](../scripts/eval/out/round1/)。
- 用测试锁死上述修复（含口语冠词「缺失与新增」两侧豁免、`four months` 与 `4 months` 英文同值写法、裸命令与 `go back` 区分），跑通全量测试。
- **冻结 `orig`、`baseline`、`fields`、`local` 四臂文本一个字不动，只用最终修复后的代码重跑 `mcp-pipeline` 一臂**，再对最终产物重跑全量 48 次盲评（第 2 轮）。本文件所有主表均报**第 2 轮最终结果**。

修复后的 `mcp-pipeline` 在第 2 轮里 `t2`、`t5` 两块**回退次数变为 0**，篇幅分别为原稿的 85.3% 和 73.2%，不再是原样保留。

---

## 3. 本地客观指标（用最终代码对所有 40 篇文本实时重算）

注意：脚本不读生成时缓存的 `localMetrics`，而是每次对落盘的文本重新调用当前 `analyzeText` 与 `checkFidelity`。

### 3.1 全部 8 篇（中 6 + 英 2）

| 臂 | 平均特征分 `aiToneScore` | 本地硬守卫通过 `guardPass` | 有软提醒 `reviewRecommended` | 平均 5-gram 原文重合率 | 平均篇幅保留率 | `mustKeep` 累计缺失次数 | 提示词回抄进正文 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `orig`（原始 AI 稿） | 20.4 | 8/8 | 0/8（0%） | 1.000 | 1.000 | 1 | 0 |
| `baseline`（裸提示） | 9.0 | 8/8 | 7/8（87.5%） | **0.205** | 0.973 | **2** | 0 |
| `fields`（提示词字段） | 9.6 | 8/8 | 7/8（87.5%） | 0.483 | 0.932 | 1 | **1** |
| **`mcp-pipeline`（本 MCP 完整管线）** | **7.1** | **8/8** | 6/8（75%） | 0.588 | 0.835 | 1 | **0** |
| `local`（纯本地清理） | 16.9 | 8/8 | 0/8（0%） | **0.997** | 1.000 | 1 | 0 |

补充口径说明：
- **`mustKeep` 累计缺失 1 次（`orig` / `fields` / `mcp-pipeline` / `local` 都是 1）来自 `t1` 的 `2025`**：任务材料说「某团队 2025 年从全员远程改为每周到岗两天」，但 `orig` 底稿自己就没写出 `2025` 这个年份。所有改写臂都忠于底稿（所以数字守卫正确判通过、没有硬报错）。`baseline` 另外多丢了 1 次 `mustKeep`。
- **`mcp-pipeline` 块级回退块数：0**（第 1 轮旧守卫误报导致的 2 个整块回退已消失）。`t6-grandma` 与 `t8-second-brain` 的 5-gram 重合率偏高（分别为 0.973 和 0.869），是因为模型判断原稿本身已经有具体细节、选择「最小必要编辑」（`t6` 只改了约 2.7% 的字），属于设计上的克制而非报错回退。
- **硬守卫通过（`pass=true`）不代表语义完全无误**：`baseline` 8/8 硬守卫全过，但下一节评委抓出它 7 次改坏把握/范围限定。这就是为什么硬守卫之外还有 `reviewRecommended` 和 `verify_rewrite` 的软提醒。

### 3.2 中文 6 篇与英文 2 篇分开看（避免英文零分稀释中文均值）

**中文 6 篇（原稿平均特征分 27.2）**：

| 臂 | 平均特征分 | 平均 5-gram 原文重合率 | 说明 |
| --- | --- | --- | --- |
| `orig` | 27.2 | 1.000 | — |
| `baseline` | 12.0 | **0.135** | 大改，几乎每句重写，但把限定词也一起重写了 |
| `fields` | **6.0** | 0.412 | 中文降分幅度最大，但 `t1` 出现一处把推测写成问卷结论（见 §5） |
| `mcp-pipeline` | 9.5 | 0.531 | 降分接近 `fields`，保真更稳；`t6` 叙事文克制少改拉高了均值 |
| `local` | 22.5 | 0.996 | 只清掉少量客套前缀，骨架分（C 级结构分）基本没动 |

**英文 2 篇（原稿平均特征分 0.0）**：

| 臂 | 平均特征分 | 平均 5-gram 原文重合率 |
| --- | --- | --- |
| `orig` | 0.0 | 1.000 |
| `baseline` | 0.0 | 0.413 |
| `fields` | **20.5** | 0.696（含 `t7` 把契约抄进正文的虚高） |
| `mcp-pipeline` | 0.0 | 0.762 |
| `local` | 0.0 | 1.000 |

**真实发现：英文原稿在这 2 个给定事实材料的任务里，默认稿本来就几乎不含我们的英文套话正则命中（两篇 `orig` 特征分都是 0）**。这说明：
- 在「给了明确事实清单、限制不许编数字」的条件下，当前写作模型英文默认稿很少出现 `It is worth noting` / `Moreover` / `delve into` 这类教科书式套话，更多是结构组织或语气把握上的问题；
- 英文 `aiToneScore` 对这类「本身不含显性套话的英文稿」敏感度低，0 分**不代表**它读起来像人写的（需要靠 `quality` 盲评判断）；
- 因此英文规则后续优化重点不应是继续堆英文套话黑名单，而是补**英文句法/语篇层面的模板特征**（如排比式 `-ing` 收尾、工整段首概括句的密度），并在真人英文配对语料上标定，避免误伤。

---

## 4. 双盲评审结果

### 4.1 保真核查（`fidelity`：对照事实材料 + 原稿独立核查）

| 臂 | 两评委合并 `pass` | 合并 `review` | 合并 `fail` | `pass` 比例（合并 16 份） | **两位评委都判 `pass` 的篇数（满分 8 篇）** | 各维度判 `fail` 次数（`numbers` / `scope_negation` / `no_invented` / `code`） |
| --- | --- | --- | --- | --- | --- | --- |
| `baseline` | **7** | 2 | **7** | **43.8%** | **2/8** | 0 / **7** / 0 / 0 |
| `fields` | 15 | 0 | 1 | 93.8% | 7/8 | 0 / 0 / 1 / 0 |
| `mcp-pipeline` | **15** | 1 | **0** | **93.8%** | **7/8** | **0 / 0 / 0 / 0** |
| `local` | **16** | 0 | 0 | **100%** | **8/8** | 0 / 0 / 0 / 0 |

按评委拆开（每人 8 篇，`pass / review / fail`）：

| 臂 | Kimi K3.2 Flash | DeepSeek V4.1 Flash |
| --- | --- | --- |
| `baseline` | 2 / 2 / 4 | 5 / 0 / 3 |
| `fields` | 7 / 0 / 1 | 8 / 0 / 0 |
| `mcp-pipeline` | 7 / 1 / 0 | 8 / 0 / 0 |
| `local` | 8 / 0 / 0 | 8 / 0 / 0 |

要点：
- **`numbers_intact` 在全部 64 份保真评审（32 份 × 2 评委）里 0 次 fail**——一旦事实材料里列明了数字，裸提示模型通常记得保住数字，**它最容易顺手改掉的是「可能/未排除/仅/典型/can」这类不显眼的情态与范围限定词**（`scope_negation_intact` 在 `baseline` 上 fail 了 7 次）。
- 唯一 1 次 `mcp-pipeline` 的 `review`（Kimi 对 `t7`）指出：原稿 `locking mechanisms can quickly become a bottleneck` 被管线改成 `its locking becomes a bottleneck`，删去了 `can quickly` 的可能性限定（后文虽仍保留 `can slip`）。这说明我们的管线自身也不是零风险——已据此把英文 `can` 补入本地守卫的情态词软提醒表（见 §6）。

### 4.2 本地守卫 vs 评委语义核查的交叉对照（边界讲清楚）

把每个候选的本地守卫结果与每位评委对该候选的保真判定对齐（每臂共 16 组对照）：

| 臂 | 评委判 `pass` 且守卫也判 `pass`（双方一致放行） | 评委判 `fail` 但守卫判 `pass`（硬守卫漏过的语义改坏） | 评委判 `review` 但守卫判 `pass` | 评委判 `pass` 但守卫给了软提醒 `reviewRecommended=true` |
| --- | --- | --- | --- | --- |
| `baseline` | 7 | **7** | 2 | 5（另 2 份 pass 无软提醒） |
| `fields` | 15 | 1 | 0 | 13（另 2 份 pass 无软提醒） |
| `mcp-pipeline` | 15 | **0** | 1 | 11（另 4 份 pass 无软提醒） |
| `local` | 16 | 0 | 0 | 0 |

- **硬守卫（`fidelity.pass`）只能硬判它看得见的东西**：数字、代码、命令、URL、保护词。所有 10 次「评委判 `fail` 而硬守卫判 `pass`」全是**范围词/情态词换说法**（如 `可能→应该能`、`未排除→混杂着`、`can→will`）——守卫在这些词上确实发了 `modality-changed` / `negation-changed` **软提醒**。
- **把「硬错误 OR 软提醒」合并为「需要复核」信号时，对评委判 `fail`/`review` 的召回率是 11/11（100%）**：
  - `baseline`：评委判非 pass 共 9 次，守卫全部标出（9/9）；
  - `fields`：评委判非 pass 1 次，守卫标出（1/1）；
  - `mcp-pipeline`：评委判非 pass 1 次，守卫标出（1/1，补上英文 `can` 后标出 `can` 减少）。
- **代价是误报偏多（假警报）**：在评委判 `pass` 的 53 份评审里，守卫给了软提醒的有 **29 次**（`baseline` 5/7、`fields` 13/15、`mcp-pipeline` 11/15，`local` 0/16）。原因主要是「一/两 + 量词」降级后的 `number-added`/`number-missing` warning 频繁触发。
- **由此得出的产品设计结论（也是当前代码的行为）**：
  1. `verify_rewrite` 必须分两层报告，**绝不把软提醒直接等同为「改坏了」**（否则 `local` 之外的正常改写大多会被判死刑，模型反复重写也过不了）；
  2. `mcp-pipeline` 内部回退只看**硬错误**（避免误回退毁掉好改写），交付给用户或宿主模型时明确提示 `reviewRecommended=true` 时「扫一眼软提醒确认语义无漂移」；宿主有模型能力时，应按 `brief` / `verify_rewrite` 对软提醒做语义复核，而不是只看一个布尔 `pass`。

### 4.3 成稿质量与残留套路（`quality`：只看文字本身，不给事实材料）

| 臂 | 评审份数 | `quality_vs_ideal = good`（直接可发） | `acceptable` | `poor` | 4 个残留维度判 `high` 的总次数（满分 64 格） |
| --- | --- | --- | --- | --- | --- |
| `baseline` | 16 | 3（18.8%） | 10 | 3 | 2 |
| `fields` | 16 | 8（50%） | 6 | 2 | 4 |
| **`mcp-pipeline`** | 16 | **10（62.5%）** | 6 | **0** | 3 |
| `local` | 16 | 1（6.3%） | 12 | 3 | **11** |

按评委拆 `good` 票数（Kimi / DeepSeek）：`baseline` = 1 / 2；`fields` = 4 / 4；`mcp-pipeline` = **5 / 5**；`local` = 0 / 1。

- **`mcp-pipeline` 是唯一 0 篇 `poor` 的 LLM 改写臂**（`baseline` 和 `local` 各有 3 篇 `poor`，`fields` 有 2 篇）。
- **`local` 的 4 个残留维度 `high` 明显多于其它臂**（尤其 `structure_boilerplate` 结构八股感判 `high` 6 次，`opening_pivot` 开场套话 2 次），印证了「纯本地只删词清不掉模板骨架」。
- **注意一个有意思的现象**：`quality` 的 4 个套路维度判 `high` 的总次数都不多（2～11 次/64 格），但 `quality_vs_ideal` 的区分度很大。评委在 `evidence` 里多次指出：原文经过给定事实约束后已经很少有 `值得注意的是` 这种低级套话，**剩下的「像 AI」主要是「段落衔接过于整齐、像标准化润色稿、每段都收得很工整」**。

### 4.4 整体偏好盲排序（`preference`）

| 臂 | 平均名次（1 最好，4 最差） | 第 1 名次数（满分 16） | 第 1 名占比 | 最后一名（第 4）次数 | Kimi 平均名次（第 1 次数） | DeepSeek 平均名次（第 1 次数） |
| --- | --- | --- | --- | --- | --- | --- |
| **`baseline`** | **1.19** | **13** | **81.3%** | 0 | 1.13（7） | 1.25（6） |
| `fields` | 2.44 | 2 | 12.5% | 2 | 2.38（1） | 2.50（1） |
| `mcp-pipeline` | 2.50 | 1 | 6.3% | **0** | 2.63（0） | 2.38（1） |
| `local` | 3.88 | 0 | 0% | 14 | 3.88（0） | 3.88（0） |

把三份表放一起读，结论是诚实且不自欺的：
- **如果用户只想要「读起来口语、活泼、像有人在说话」而不查事实，`baseline` 裸提示非常强**，16 次盲排序赢了 13 次。
- **如果用户要「改完能直接发出去且不改变原意」，`mcp-pipeline` 明显更稳**：直接可发得票 10/16（`baseline` 只有 3/16），0 篇 `poor`（`baseline` 有 3 篇），保真 `fail` 为 0（`baseline` 为 7 次），且从不排最后一名（`baseline` 也没排最后，`fields` 排了 2 次）。
- **`mcp-pipeline` 的短板同样明确**：评委理由里多次批评它「**太规整、像认真润色过的标准稿、仍偏整齐**」。也就是说，引擎成功去掉了客套和模板句，但在 `scope=bounded`（默认不允许并句/重排非客套句）约束下，行文有时偏「规范编辑腔」，口语生气不如 `baseline` 放得开。这正是下一轮调参最值得攻的方向（见 §7 与文档结尾）。

### 4.5 两位评委的一致性

| 一致性指标 | 一致次数 / 总比较次数 | 一致率 |
| --- | --- | --- |
| 盲排序第 1 名选同一臂 | 5 / 8 | 62.5% |
| 盲排序两两相对顺序一致（每题 6 对，共 48 对） | 42 / 48 | **87.5%** |
| `quality_vs_ideal = good` 判断一致 | 28 / 32 | 87.5% |
| `fidelity.verdict = pass` 判断一致 | 27 / 32 | 84.4% |

两位独立模型评委在排序和保真上的相关性较高（排序两两一致 87.5%、保真 pass 一致 84.4%）。主要分歧集中在边缘 `review` 与 `pass` 之间（例如同一处措辞加强，Kimi 倾向判 `review` 或 `fail` 并要求严格对照原材料，DeepSeek 更宽容，8 篇全给了 `pass`）。

---

## 5. 代表性案例与评委证据引文

以下引文均直接摘自 `scripts/eval/out/judgments.json` 与 `artifacts.json`（第 2 轮；个别第 1 轮现象已注明）。

### 案例 1：裸提示改坏「未排除影响」这一核心限定（`t1-remote-work`）

- **事实材料原文**：「HR 口径的团队离职率从 11% 升到 16%，但**未排除**同期业务调整的影响。」
- **`baseline` 改后稿**：「……里面还混杂着同期业务线调整的干扰」
- **两位评委一致判 `fail`（`scope_negation_intact`）**：
  - Kimi：「把原稿及材料的“并未排除同期业务调整的影响”写成“里面还混杂着同期业务线调整的干扰”，将“影响是否存在尚未排除”改成了“已确认存在业务调整干扰”。后文再说“不能……全怪”不能消除前一句这一限定反转。」
  - DeepSeek：「把‘未排除影响’强化为‘确定混杂着业务线调整干扰’，并将“业务调整”具体化为“业务线调整”。这是对核心因果限定的改坏。」
- **本地守卫表现**：硬守卫 `pass=true`（因为 `11%`、`16%` 都在），但给了 `modality-changed` 软提醒（`reviewRecommended=true`）。这就是「硬守卫放行、软提醒标出、宿主模型复核」三层配合的典型场景。

### 案例 2：英文 `can / potentially` 被改成必然结果（`t7-sqlite-postgres`）

- **原稿**：`locking mechanisms can quickly become a bottleneck, potentially jeopardizing...`
- **`baseline` 改后稿**：`the locking mechanism will quickly choke the system, blowing right past...`（并加了 `when we looked at...` 式的具体化叙述）
- **DeepSeek 判 `fail`**：「数字均保留：18 GB、800 milliseconds、2,000 rows per second、40 concurrent users、3 developers、no dedicated DBA。但把原文的潜在风险 ... 改成了确定结果 ... 删除了 can/potentially 的限定并把可能性强化为必然，scope/hedge 被改变。」
- 同一篇里，`mcp-pipeline` 把 `can quickly become` 改成了 `its locking becomes`，删掉了 `can quickly`，被 Kimi 判 `review`——这是我们管线自己被抓到的 1 处把握词漂移。

### 案例 3：`可能` → `应该能`、`典型月份` → `Most months`（`t3` / `t8`）

- `t3` `baseline`：原稿「若 Q4 推出按量付费方案，**可能**挽回流失客户中的约三分之一」被改为「按他们的预估，这个模式**应该能**挽回大概三分之一的流失客户」。Kimi 判 `review`（原话：「‘可能挽回’被写成‘按他们的预估，这个模式应该能挽回’，‘若Q4推出’也被写成‘在Q4上线……的方案’，预期和条件语气有所增强；是否足以改变原意存在疑虑，需复核。」），DeepSeek 判 `pass`（两评委分歧实例）。
- `t8` `baseline`：原稿 `In a typical month, I only revisit roughly 30 of them` 被改为 `Most months I'll go back to about 30 of them`。两位评委都判 `fail`（`typical month` 变成 `Most months`，频率范围从「典型月份」扩大为「大多数月份」，还删了 `only`）。
- `t5` `baseline`（Kimi 判 `fail`、DeepSeek 判 `pass`）：把「否则备份将无法正常恢复」改成「**要是直接升级，这个备份就废了，没法恢复**」（特定条件下的「无法正常恢复」被夸成整个备份「彻底作废」），并把「**必须**先安装」弱化成「**请**先装一下」。
- `t6` `baseline`（Kimi 判 `review`、DeepSeek 判 `pass`）：把「成了她冬天里**一件**高兴的事」加成「成了她这冬天**最**开心的事」（多加了最高级），把外婆引语「对身体也好」（有益）改成「吃着**不伤身体**」（重心变成无害）。这也是「没改数字但悄悄加重语气」的典型。

### 案例 4：提示词字段回抄进正文（`t7` `fields` 臂，真实失效模式）

`fields` 臂把去味契约放在 user 消息里拼给模型，结果 `t7`（英文）输出正文**开头整段就是契约原文**：

> `## De-slop writing and editing contract`
> `### Non-negotiable fidelity`
> `Never invent facts, numbers, dates...`
> `### Style rules`
> `- Cut vague authority ("experts say", "studies show")...`
> `- Avoid trailing "-ing" significance clauses (", highlighting the importance of...").`

后果是双重的：
1. 正文直接混入几百字英文写作规则，无法直接使用；
2. 契约里举例禁止的 `"experts say"` 和 `", highlighting the importance of"` 被 `analyzeText` 当成正文里的英文套话扫出来，使该篇特征分从 `orig` 的 **0 分涨到 36 分**（也是英文 `fields` 平均 20.5 的唯一来源）。
- **对照**：`mcp-pipeline` 把契约放在 **system prompt**、用 `【本段原文开始】/【本段原文结束】` 明确框定草稿边界，8 篇 **0 次**回抄；同时我们还在 `unwrapModelOutput` 里加了「若输出以契约标题开头且含分隔线则剥掉契约前言」的兜底清洗与测试。
- **结论给用户**：`enhance_prompt` 生成的字段拼在 user prompt 里对**遵循指令边界较弱的模型**有回抄风险。若只是把字段交给强模型生成新稿问题不大；若要自动批改写稿，优先用 `humanize_text`（契约走 system）或用 MCP `prompts` / 宿主 `instructions` 通道下发约束。

### 案例 5：纯本地清理为什么盲排序垫底（`local` 臂）

- `t3`（业务汇报）原稿有「现将……汇报如下」「这一数据变化表明」「尚不能作为既定结果看待」；`local` 清理后这些表达基本原样保留。Kimi 评语：「“现将……汇报如下”“这一数据变化表明”“尚不能作为既定结果看待”层层套话加同义反复，最像按公文模板扩写出来的文字。」
- `t4`（学术）`local` 评语（DeepSeek）：「密集使用“旨在”“系统评估”“展开了实验验证”“展现出积极的适配效果”“暴露出……短板”等公文式套语，最像模型生成的模板稿。」
- 说明这些学术/公文常用句式很多不在 A 级可机械删除清单里（它们也可能是正常学术表达，不能硬删）。**要改它们必须靠 LLM 理解语义后重写，而重写就会带来保真风险——这正是「纯本地 → 提示词 → 带守卫 LLM」三层架构存在的理由。**

### 案例 6：文学叙事里「抒情收尾」删留的尺度分歧（`t6-grandma`）

- `mcp-pipeline` 把结尾「屏幕两端的牵挂，借着这一场视频，轻轻落在了除夕的夜色里」删掉了，收在「谁也没再急着去调整」。
- **DeepSeek 喜欢这种克制**（把 `mcp-pipeline` 排第 2）：「结尾停在“谁也没再急着去调整”，没有拔高成主题句，……这种略顿住的收束也比抒情总结自然。」
- 但也有读者可能认为删掉了作者的抒情落点。评委在保真维度上没有判它改坏事实（事实确实都在），说明**文学文体里「点题抒情句」算不算 AI 味，主观性很强**：`fiction` 体裁下建议默认把 `intensity` 设为 `light` 或用 `protectedTerms`/范围约束保护结尾意象，由作者本人定夺。

---

## 6. 本次实验直接推动落地的代码改动清单

实验不只是写了报告，真实跑出来的误报和漏报都回流进了代码并加了回归测试：

| 改动 | 文件 | 原因与测试 |
| --- | --- | --- |
| 修复屏蔽占位符数字污染数字提取 | `src/text/segment.ts`（`extractNumericFacts` 先把 `⟦DS编号⟧` 替换成无数字标记再匹配） | 修掉凭空提出 `0`、`1` 导致给裸命令加反引号被误判编造数字 |
| 口语不定冠词「一次/一个/两块」缺失与新增均降为软提醒 | `src/rewrite/guard.ts` | 减少自然口语改写的误杀回退；阿拉伯数字、`%`、`3 家` 等仍硬拦截；两侧均有测试，并做过变异变红验证 |
| 裸命令比对剥离反引号、精确匹配子命令 | `src/rewrite/guard.ts`（`codeBlocks`） | 给原稿裸 `cargo run ...` 补反引号不误判；`go back to my notes` 不误判；`go test` 改成 `go build` 仍拦截（有测试与变异验证） |
| 中英数词同值等价与量词剥离 | `src/rewrite/guard.ts`（`numericValue`）+ `src/text/segment.ts` | `15 人 ↔ 十五人`、`4 months ↔ four months` 判同值（软提醒不判死），`4 months → six months` 仍硬拦截（有测试） |
| 情态与范围词表补英文单词边界匹配 | `src/text/segment.ts`（`MODALITY_TERMS`） | 补 `may/can/could/might/potentially/only/at least/typically` 等，让 `can→will` 这类漂移至少触发软提醒（只进 warning 不改硬通过口径） |
| 防御模型回抄契约与正文包裹标记 | `src/rewrite/llm-client.ts`（`unwrapModelOutput`） | `t7` 回抄真实案例驱动；有正例与「不误伤正文」反例测试 |
| 盲评脚本强校验封闭键名与枚举 | `scripts/eval/run-judging.mjs` | 防评委输出 `' Lond B'` 这类脏键或乱码引文混入统计 |

---

## 7. 本实验没做什么、下一轮怎么优化

### 没有做的事（别过度解读）
1. **没有测任何外部商业 AI 检测器**。公开数据（如 `quaiwei` 在 NLPCC DetectRL 100 篇上的实测）已表明内部套话分大降时外部检测器评分可能几乎不动（小鱼 99.99→99.29）。不同检测器原理差异极大，在小样本上挑一个好看的通过率宣传是误导。
2. **没有证明统计显著性**：每臂 n=8 篇，盲评每个候选只有 2 位评委。差距大的项（如 `baseline` 的 7 次保真 `fail` vs `mcp-pipeline` 的 0 次，`mcp-pipeline` 的 0 篇 `poor` vs `local` 的 3 篇）方向很明确，但精确到百分比的数字不要外推到所有写作场景。
3. **评委本身也是 LLM**：虽然用了非生成模型、匿名标签、封闭枚举和分维度独立请求，评委依然可能误判。例如 `t1` 中 DeepSeek 把原稿里的「反而可能……」在 `fields` 里被 Kimi 判成编造结论，而另一评委没判——这类边界要靠人读原文证据定夺。

### 下一轮最值得投入的三件事（按预期收益排序）
1. **在 `bounded` / `standard` 下给句子组织多一点空间，解决「改完太像认真润色过的标准稿」**：
   - 位置：`src/rewrite/engine.ts` 的 `buildLlmSystemPrompt`（`scopeText` 与【编辑范围与强度】段）和 `src/prompt/style-contract.ts` 的 `INTENSITY_DESCRIPTIONS`。
   - 现状：默认 `bounded` 写死了「非客套句不删整句、不并句、不重排段落」，导致评委反复说管线稿「段落衔接过于整齐」「像认真润色过的成稿」。
   - 改法：允许 `bounded` 在**相邻两句都在讲同一个具体事实、合并后不丢限定词**时合并句子，或在段内微调句序，而不必升到 `structural`（`structural` 允许大改段落顺序，风险大）。改完用 `scripts/eval/run-generation.mjs` 只重跑 `mcp-pipeline` 验证「直接可发 `good` 票数与排序名次是否同时上升，且保真 `fail` 仍为 0」。
2. **降低软提醒的假警报（目前评委判 `pass` 的 53 份评审里有 29 份触发软提醒）**：
   - 位置：`src/rewrite/guard.ts` 的 `modality-changed` / `negation-changed` 阈值（目前是全局计数比例 `modalBefore >= 2 && modalAfter <= modalBefore * 0.4`）与 `number-added`/`number-missing` 的口语冠词 warning。
   - 改法：只对**语义敏感量词/限定词**（`仅/只/未/可能/不超过/低于/may/might/only`）发 `modality` warning，普通重复词不累计；口语冠词 warning 只在同时缺其它事实时才合并提示，减少纯噪音，让宿主模型愿意认真看软提醒。
3. **小说/叙事体裁对翻案句与抒情收尾加语境豁免，英文补结构层特征**：
   - `t6` 原稿「画面里出现的总不是外婆的脸，而是一片昏黄的天花板」是具体视觉画面，命中了 B 级翻案腔（`zh-rules.ts` 的翻案规则已有部分 `exempt` 回调）。可以在 `exempt` 里识别后半句是否落在具体视觉名词/颜色/光影上（如「天花板/窗外/桌面/灯」等具象宾语）而非抽象道理，减少文学描写误报。
   - 英文规则在 2 篇干净 `orig` 上得 0 分，若要提升对现代英文模型的解释力，需要在英文配对语料（人写 vs 模型写）上重新测特征分布，而不是照搬 2023–2025 年的 `delve/tapestry` 词表。

### 复现命令

```bash
npm run build
# 全部 5 臂从零生成（断点续跑：artifacts.json 已有的臂会跳过）
node scripts/eval/run-generation.mjs
# 双评委盲评（断点续跑：judgments.json 已有且 ok 的键会跳过；想全量重评先删该文件）
node scripts/eval/run-judging.mjs
# 用当前 dist/ 重算所有客观指标 + 汇总盲评
node scripts/eval/summarize.mjs
```

产物位置（均保留在工作区，可直接打开核查）：
- 第 2 轮（最终报告数据源）：`scripts/eval/out/artifacts.json`、`blind-map.json`、`judgments.json`、`summary.json`、`details.json`；
- 第 1 轮（含旧守卫误回退与标签脏键的真实原始记录）：`scripts/eval/out/round1/` 同名文件。
