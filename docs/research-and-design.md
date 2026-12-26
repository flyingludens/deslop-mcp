# 去 AI 味 MCP：调研综述与设计方案

> 版本：v0.1.0（第一版可运行交付）
> 定位：文本编辑工具集，帮助把模板化的「AI 腔」改回具体、清楚、像真人写的文章。
> **不做的事**：不鉴定文本作者身份，不承诺通过朱雀、GPTZero、Originality、Turnitin 等任何外部 AI 检测器。

---

## 一、为什么要做这个，以及调研推翻的三个直觉

### 直觉 1：「去 AI 味 = 删掉赋能、闭环、抓手、值得注意的是」
调研结果：只对了一小半。

- 在上下文里能机械删掉、删掉不伤句意的提示性套话前缀（如「值得注意的是，」「说白了，」）确实有效，属于低风险清理。
- 但「赋能」「闭环」「抓手」这类词本身不是 AI 专属：人类行业文章和工程文档同样高频使用（「闭环反馈控制」「给插件系统赋能热加载」）。一刀切删词既伤专业表达，又对改变文章骨架毫无帮助。
- 真正的机器感更多来自**结构模具**：翻案腔（「不是 A，而是 B」）、假全面三段式、每段总起—分述—总结、提示语冒号（「核心在于：」）、连环连接词、把具体事实概括成空洞大词。

### 直觉 2：「把 AI 腔洗掉，外部 AI 检测器的 AI 率就会跟着掉」
调研结果：**内部特征分和外部检测器判定经常脱钩，不能互相替代。**

最直观的公开证据来自开源项目 [`fengxingxuerong/quaiwei`](https://github.com/fengxingxuerong/quaiwei)（MIT，`master` 分支 README「2026-12-17 真实效果验证」一节）：

- 样本：NLPCC 2025 DetectRL 中文开发集 100 篇机器稿 + 100 篇真人稿。
- 该项目自己的套话代理指数从 **20.25 降到 8.05**（表面套话少了一大半）；
- 但外部检测器「小鱼」的平均分仅从 **99.99 变到 99.29**，过 50 线的比例是 **100 篇 → 100 篇（100% → 100%）**，几乎纹丝不动；另一家「Yibo365」从 58.57 降到 44.94（57 篇 → 45 篇过线），有变化但也不彻底。
- 同一 README 顶部还写明：配对盲测里改后稿被判「更像人」的票数比例**随评委席位不同在 56.5%～94.1% 之间剧烈波动**；盲评绝对分也只从 76.2 到 68.9，23 篇里有 17 篇仍被评委判像 AI。

旁证：非母语写作者的检测器假阳性极高。Liang et al. (2023, [arXiv:2304.02819](https://arxiv.org/abs/2304.02819)) 对 91 篇非英语母语者 TOEFL 作文测试 7 个商用检测器，平均假阳率达 **61.22%**，仅因为非母语者用词困惑度偏低；用模型把词汇润色得更丰富后，同一批作文的假阳率反而降到 11.77%。这说明不少检测器测的是**语言分布/词汇丰富度**，不是「是不是人写的」。

**本项目的结论**：`aiToneScore` 只叫 **「AI 写作特征指数」**——衡量常见模板套路在文本中的出现密度。它是一个**编辑体检分**，不是 AI 概率，和任何外部检测器没有换算关系。所有分数输出（工具返回、Markdown 报告、MCP `instructions`）都写明这句话，并有测试守住。

### 直觉 3：「很多被传得很神的 AI 特征（一二三小标题、这意味着、问句、破折号、缺数字）可以直接写进黑名单」
调研结果：其中一批被大样本配对实验**直接推翻**。

最系统的证据来自 [`larashero3-dotcom/lieflat-less-ai-tone`](https://github.com/larashero3-dotcom/lieflat-less-ai-tone)（**CC BY-NC 4.0** 许可）公开的 `RESEARCH.md`（本项目只引用其公开统计结论与出处，**未复制其规则文案原文**；其原始语料因版权原因不入库，第三方只能复用方法无法逐篇核验语料）：

- **第一轮（629 篇非配对对照）**：AI 与人类文章的题目、事实、长度不同，得出「AI 爱用一二三小标题（3.1×）」「AI 爱复述『这意味着』（2.6–5.3×）」「AI 缺精确数字」等结论。
- **第二轮（270 对同题、同事实、同长度配对复测）**：人类 270 篇，AI 侧 GPT-5.6 ×135 + Claude Opus 4.6 ×135 分开统计，90 项脚本指标跑 Wilcoxon + Cliff's δ，语义层约 43 万次判断。**三条第一轮结论被推翻**：
  - **序数词小标题反转**：人类文章出现比例 **8.6%**，AI 只有 **4.9%**。AI 真正多的是「切的小节多」（小标题密度中位 AI 1.26/千字 vs 人类 0.32/千字），不是「一二三」这个编号。
  - **「这意味着 / 换句话说」反向**：人类 **0.027/千字** vs AI **0.016/千字**，人类更爱用复述衔接。
  - **「AI 缺精确数字」不成立**：配对后数字密度差异消失（δ ≈ −0.06）；语义层初测的「概括替代 24.7%」在改成对称口径后也是净零（更含糊 24.7% vs 更具体 26.0%，原数字保留率 98%），该规则整条撤销。
- **分母陷阱（同类实例）：「问句小标题 AI 是人类 32 倍」**：
  - 按「每千字问句小标题数」算是 32 倍；但 AI 平均每篇 10 个小标题、人类只有 1–2 个。
  - 换成「问句小标题占全部小标题的比例」，AI **2.7%**、人类最高 **3.6%**，差异直接消失。
  - 标题冒号同理：按每千字算是 15.7 倍，按占小标题比例算只有 1.7 倍且人类组间差异大于人机差异（7.7%～62.1%）。
- **模型指纹方向相反（F 级）**：破折号每千字密度 Claude 为 4.25、DeepSeek 为 **5.16**、人类为 0.80、GPT 只有 **0.11**。配对复测中破折号合并效应「不显著」，拆开是 GPT δ = −0.54 / Opus δ = +0.95——方向相反的两个真信号合并抵消成假阴性。分号也是 GPT 偏高的模型特征，不是「人类通用特征」。

---

## 二、现有开源方案横评与许可边界

下表中的许可证已通过各仓库根目录 `LICENSE` 文件或 GitHub API 逐一核实（核实日期见本仓库交付时间）。

| 项目 | 形态与核心方法 | 许可证（已核实） | 值得吸收的点 | 局限（为什么不直接照搬） |
| --- | --- | --- | --- | --- |
| [blader/humanizer](https://github.com/blader/humanizer) | Agent Skill（`SKILL.md`），源于维基百科 [Signs of AI writing](https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing)，v3 收敛为 25 条模式 + 语气校准 | MIT | 品类定义者；提出喂作者样例做语气校准（voice calibration）；强调「缺信息就提问」而非硬编 | 纯文本规则清单，靠宿主 LLM 自觉执行；无内置打分、无保真硬守卫、无自动回归测试 |
| [op7418/Humanizer-zh](https://github.com/op7418/Humanizer-zh) | `blader/humanizer` 汉化版，24 条模式 + 五维打分（35/50 阈值） | MIT | 把英文 slop 对应到中文场景；引入分维度评分意识 | 五维主观分容易变成模型自评表演；未剔除「一、二、三」「这意味着」等被配对实验推翻的项 |
| [hardikpandya/stop-slop](https://github.com/hardikpandya/stop-slop) | 极简 Skill，8 条规则 + 12 项快检，全文约 2.6KB | MIT | 极省上下文窗口，适合常驻 system prompt | 规则颗粒度粗（偏英语），更新频率低；无中文处理与保真保护 |
| [MrGeDiao/shuorenhua](https://github.com/MrGeDiao/shuorenhua) | 中文规则 Skill + 三级改动范围 + 硬指标基准（65 条待改善 + 58 条正常文本） | MIT | 强调「正常文本误改 0」、逐条撤销、每条改动打【等义/猜的/删除】标签；评审纪律严格 | 仍以 LLM 逐条执行为主；`quaiwei` 引用其基准提到误改样本主要出在模型猜补 |
| [petergyang/no-ai-slop](https://github.com/petergyang/no-ai-slop) | 三模式 Skill：改写 / 只检测（dry-run 不改稿）/ 反讽对照；强调保留作者语气 | MIT | 「只报告不改稿」模式非常实用（我们的 `analyze_ai_tone` 与 `engine="guided"` 对应）；反讽对照可用于测试 | 英语为主；无程序化坐标与代码保护区 |
| [LifelongLazyLearner/qu-ai-wei](https://github.com/LifelongLazyLearner/qu-ai-wei) | 中文去 AI 味 Agent Skill（五语 README） | MIT | 中文规则覆盖面较广（注意与 `baibanbao/qu-ai-wei`、`fengxingxuerong/quaiwei` 同名撞车区分） | 纯 Skill 文本清单，宿主执行一致性取决于模型 |
| [Nanako0129/sepia](https://github.com/Nanako0129/sepia) | 基于 12 篇论文的三遍协议：叙事架构 → 话语流 → 表面文风；有模型指纹研究文档 | MIT | 「先骨架后表面」的次序正确：只改词句不改叙事与 discourse 骨架是换汤不换药；模型指纹要分开看 | 三遍协议全部交给 LLM 跑，token 消耗大、无程序化分块与数值锁 |
| [AIScientists-Dev/academic-humanizer](https://github.com/AIScientists-Dev/academic-humanizer) | 论文/基金申请专用去味 Skill（基于 `humanizer` 与 ARMS 标准） | MIT | 学术体裁不能强行口语化：不能为了「像人」删掉 hedging（may/suggest）或加语气词 | 仅覆盖学术文体；无事实/数值守卫 |
| [fengxingxuerong/quaiwei](https://github.com/fengxingxuerong/quaiwei) | Electron + Web + CLI + Skill 应用，内置启发式代理分 + 外部检测器 HTTP 钩子 + 数字/格式守卫（23 条不变式） | MIT（默认分支 `master`，GitHub API 与 LICENSE 已核实） | 诚实披露外部检测器实验（内部 20.25→8.05，外部「小鱼」100→100）；LLM 改写保真事故披露透明（自报 LLM 臂 17 篇中 13 篇含原文没有的评价或细节） | 重型桌面应用，不是标准 MCP server；作者自述守卫仍停在字面/形态层，防不住「20 日前后 → 20 号以前」这类范围漂移 |
| [larashero3-dotcom/lieflat-less-ai-tone](https://github.com/larashero3-dotcom/lieflat-less-ai-tone) | 带大样本配对统计依据的中文规则 Skill（283 万字级语料、270 对配对复测） | **CC BY-NC 4.0（禁止商业使用、禁止无署名演绎再分发）** | 用配对实验推翻流行伪规则；区分「指纹指标（分模型）」与「普适规则」；指出分母陷阱与六次测量失误 | 非 MIT，**本项目零代码/文案复制**，仅在文档与注释中引用公开统计数字并注明出处；原始语料不公开 |

其他阅读过的资料（均未复制代码）：
- [CCL 2023 中文人机文本对比研究（`2023.ccl-1.46`）](https://aclanthology.org/2023.ccl-1.46/)：6,586 对平行问答语料（人类 vs GPT-3.5）。参考事实：人类句长标准差更大（词级 9.248 vs 6.729；字级 15.150 vs 12.842）、AI 分段更碎（平均 3.681 段 vs 1.442 段）、并列短语更多（句均 0.729 vs 0.251）、相邻句实词重复更高（0.831 vs 0.481）。注意这是 **2023 年 GPT-3.5 问答体裁**，不能直接当 2026 年所有体裁的硬阈值。
- [Base Models Look Human（arXiv:2605.19516）](https://arxiv.org/abs/2605.19516)：未经指令微调的基座模型输出比 RLHF 指令模型更像人——提示「AI 味」很大程度上是 **RLHF 助手对话腔与全面客观表演**带来的，而不只是词汇问题。
- [Mitchell et al. 2023 DetectGPT（arXiv:2301.11305）](https://arxiv.org/abs/2301.11305)：AI 文本倾向处于模型概率局部极大值附近；解释了为什么只同义换词常常仍在同一概率盆地内。
- 官方提示词指南：[Anthropic Prompt Engineering](https://docs.anthropic.com/en/docs/build-with-claude/prompt-engineering/overview)、[OpenAI Prompt Engineering Guide](https://platform.openai.com/docs/guides/prompt-engineering) 与 [GPT-4.1 Prompting Guide](https://cookbook.openai.com/examples/gpt4-1_prompting_guide)：支持「给出正例与反例、明确做什么而非只列禁令、把事实约束与风格约束写清楚、避免相互矛盾的修饰要求」。

### 横评总结：市场上缺什么
1. **Skill 类**（star 最高的一批）本质都是「写给 LLM 看的 Markdown 清单」：没有程序化坐标、代码保护、数值硬守卫、自动测试，效果完全看宿主模型当天的心情。
2. **带守卫的应用类**（如 `quaiwei`）证明了保真守卫与外部检测对照的必要性，但它是重型 GUI/CLI 软件，不是一个可以被 Claude Desktop / Cursor / DSH 即插即用的标准 MCP 服务。
3. 几乎没有项目认真做**「前置提示词去味字段」与「写后验收」分离**：写完再改永远比写的时候不往模板里滑费劲。

---

## 三、证据分级：六层规则体系（A / B / C / F / H / X）

当前规则库共 **46 条注册规则**（运行 `ALL_RULES` 实测：A 10、B 24、F 3、H 1、X 8；C 级作为篇章统计特征在 `analyze.ts` 单独计算），全部附带 `tier`、`category`、`evidence`、`reason`、`suggestion`、`weight` 字段。

| 层级 | 名称 | 含义与处理策略 | 举例（规则 ID 可在 `deslop://rules` 资源中查） |
| --- | --- | --- | --- |
| **A** | 机械可安全清理 | 删掉或极简替换后句意与事实不变；`local` 引擎只跑这一层，且在屏蔽代码/URL 后的文本上操作 | `zh-a-cliche-opener`（值得注意的是，/众所周知，）、`zh-a-chatbot-open`（当然可以，以下是……）、`zh-a-light-verb`（进行了优化 → 优化了 / 优化）、程度词叠床架屋；英文 `en-a-staged-opener`、chatbot residue |
| **B** | 建议改写（需句意判断） | 真信号但机械替换会伤句意或误伤正常表达；只报告 + 给建议，由 LLM/guided 改写 | 翻案腔「不是 A 而是 B」（排除真实技术原因的「不是 X 故障，而是 Y 耗尽」有专门豁免，不是硬删）、提示语/结论冒号（「核心在于：」，区别于 X 级引列表冒号）、空泛拔高与口号收尾、模糊归因（「专家认为」「研究表明」无出处）、英文 `not just X, but Y` / `highlighting` 尾句 / `delve` / `tapestry` 等 |
| **C** | 篇章/节奏分布特征 | **只报告 + 给弱参考分，绝不逐句强改**。硬改句长方差会制造新模板 | 句长 CV 过低（<0.34 且句数 ≥8）、平均段长 <65 字的碎段堆叠、小标题/正文段比例 >0.45（分母是正文段而非字数）、三连以上同构句组、连续 ≥3 段以连接词开头 |
| **F** | 模型指纹（看密度与方向） | 只报密度和模型差异，**阈值未到不扣分**。破折号 >2/千字、分号 >3/千字才提示 | 破折号密度、分号密度；Claude/DeepSeek 偏高而 GPT 偏低，绝不设「见破折号就删」 |
| **H** | 人审提示 | 可能是 AI 味也可能是正常体裁要求，交人或模型结合上下文判断 | 学术夸大词（首次/突破性/填补空白——在有实验支撑时可保留，无支撑时降调）、小说「tell 情绪词」 |
| **X** | 已否决流行规则（防误改保护） | **永不计入 `aiToneScore`，永不触发本地改写**。出现在报告里专门告诉用户「这些常被拉黑的东西其实是人也在用的」，并列出白名单词（如「闭环反馈」） | `X_RULES`（8 条）：「一、二、三」序数小标题、「这意味着 / 换句话说」、引列表冒号「原因如下：」、正文问句/设问、被动句、普通比喻、缺精确数字、「赋能/闭环/抓手」机械单词黑名单 |

### 为什么要单独设 X 级？
市面上的去 AI 味工具最常见的伤害不是「没改干净」，而是**把本来没病的地方改坏**：
- 把人类习惯的「一、二、三」改成花哨小标题，反而更像 AI 硬凹结构；
- 把「因为……所以……」里的「这意味着」删光，逻辑链断裂；
- 为了「有精确数字」去编造 68%、73% 这类原文不存在的百分比（`quaiwei` 自报的 LLM 臂 17 篇里 13 篇加料就是这么来的）。

X 级在架构上把「不要碰」显式编码进扫描器与测试，而不是只写在提示词里祈祷模型遵守。

---

## 四、架构设计：三层混合，为什么不是纯规则也不是纯 LLM

```
用户输入
  │
  ├─ 1. 写前：enhance_prompt ───────────► prompt/fields.ts + style-contract.ts
  │     （给提示词注入分体裁去味字段，事先预防模板化）
  │
  ├─ 2. 写后体检：analyze_ai_tone ──────► rules/matcher.ts（先屏蔽保护区）+ analyze/*
  │     （46 条规则扫描 + 语料统计 + X 级防误改说明 + 行号定位 + Markdown 报告）
  │
  └─ 3. 改写：humanize_text ────────────► rewrite/engine.ts（三档引擎）
        ├─ engine="local"   ：纯本地 A 级机械清理（零 LLM 调用、零语义风险承诺限于脚本范围）
        ├─ engine="llm"     ：分块 + 占位符屏蔽 + LLM 逐块改写 + 每块保真守卫（失败重试 1 次，再失败回退该块原文）
        ├─ engine="auto"    ：优先 MCP sampling → 其次 DESLOP_LLM_* 直连 API → 回退 local + brief 工作单
        └─ engine="guided"  ：本地清理初稿 + 结构化改写工作单（brief.readyToUsePrompt）交给宿主模型改
                                                                    │
                         改完用 verify_rewrite ◄────────────────────┘
                         （保真守卫 checkFidelity + 前后特征分对比 compare + verdict）
```

### 1. 保护区屏蔽（`src/text/shield.ts`）
在扫描与 LLM 改写前，用 `⟦DS0⟧`、`⟦DS1⟧` 占位符替换以下内容：
- 围栏代码块、front matter、缩进代码块、行内代码；
- URL、Markdown 链接地址（保留链接显示文字参与语言检查）、图片、表格行、HTML 标签；
- LaTeX 公式、引用块（`>` 开头整行，别人说的话不该被我们改文风）、长直接引语。

关键实现保证：
- `restore()` 按占位符精确回填，兼容模型输出 `⟦ DS0 ⟧` 空格变体；
- `toOriginalOffset()` 用逐字符映射表把屏蔽文本下标换算回**原文真实下标**和**原文行号**，保证代码块后面的第 10 行命中，报告里写的就是第 10 行（有端到端测试锁定）；
- **跨占位符正则命中的处理**：例如 `当然可以，下面是用 \`pip install\` 安装的方法：` 这一整行命中 A 级客套正则，但它的匹配跨度包含了 `pip install` 的占位符。此类命中**只报告、绝不执行本地机械替换**，防止删整行时把代码一起吞掉（有专门测试与变异验证）。

### 2. 分块改写（`src/rewrite/engine.ts` 的 `splitIntoChunks` / `stitchChunks`）
为什么不把整篇塞给 LLM 一次改？
- 长文一次性改写时，模型前半段改得勤、后半段敷衍或直接省略，而且一改就把数字顺嘴改了；
- 按段落原子切分（每块目标 ≤1600 字，代码围栏永不拆断，超长按句末标点二次切），每块独立调模型，互不影响；
- 每个块切分都记录原文精确 `start/end` 偏移，满足 `stitchChunks(text, chunks, unchangedMap) === text`（有单测断言）；
- 每块最多重试 2 次：第一次失败把具体失败原因（如「缺少数值 42%」）追加进 prompt 让模型修正；第二次仍失败则**回退该块原文**，并在 `fallbackBlocks` 中如实报告。宁可某一段还带着 AI 味，也不交付一段改坏了数字的假稿。

### 3. 保真守卫（`src/rewrite/guard.ts` 的 `checkFidelity`）
分**硬错误（error，`pass=false`）**与**软提醒（warning，`reviewRecommended=true`）**：

- **硬错误（直接拦截/回退）**：
  - 非空原文被改成空串；
  - 原文数值丢失（非等价改写口径）或新增统计数字：百分比、金额、小数、日期、版本号、≥3 的中文数量、阿拉伯数字；
  - 代码块/行内代码/命令行内容被改动或丢失（剥掉反引号比对内容，所以给原文裸命令补反引号格式不算改代码）；
  - URL 增删改；
  - 用户通过 `protectedTerms` 指定的品牌名/术语/人名丢失。
- **软提醒（不强行回退，但提醒宿主或人核对）**：
  - 否定词减少（`不/未/没有/无/not yet/cannot` 等）、情态与范围限定词减少（`可能/或许/仅/只/部分/尚未/may/might/could/potentially/only/at least/typical` 等，英文按单词边界匹配，见 `src/text/segment.ts` 的 `MODALITY_TERMS`）；
  - 篇幅变化过大（保留率 <0.75 或 >1.15）；
  - Markdown 标题数量变化；
  - 口语不定冠词变化：中文「一次 / 一个 / 两块（工作）」里的「一/两」常是不定指而非统计事实。实测裸提示改写时，模型把「再评估」写成「再试一次」非常普遍，早期一律判 `number-added` error 会大量误杀自然改写，因此降为 warning 交语义复核；而「已经有 3 家公司、提升 40%」这类编造仍硬拦截。

**如实声明的已知边界**：
1. **范围语义漂移抓不全**：「本月 20 日前后」改成「本月 20 号以前」，数字 `20` 还在、否定词没变，字符串守卫只会放行（测试里明确锁定这一行为并写明边界）。这类漂移必须靠两层兜底：提示词里明确列「前后/左右/以内/至少/不超过」不可改 + `verify_rewrite` 报告提示用户核对限定词；若接语义评审模型可进一步提高召回。
2. **删空泛句与删事实句的边界**：`local` 引擎只删被验证的客套与套话前缀，不删事实句；`llm` 引擎在 `bounded` scope 下允许删纯空话独立句，所以篇幅保留率低于 0.75 会触发 `reviewRecommended` 提醒而不是硬判死。

### 4. 提示词去味字段（`src/prompt/fields.ts` + `style-contract.ts`）
对应用户第三个需求：不是事后洗稿，而是写的时候就不写成那样。
- 三种模式：`fields-only`（只拿字段）、`append`（原提示词后追加）、`merge`（合并并清理原提示词里「请去除所有 AI 痕迹」「像真人一样自然」这类无效口号，同时检测冲突指令）。
- 冲突检测举例：原提示词写「要求口语化」但体裁是 `academic` → 限制口语化程度，防止给论文塞「说白了」「咱们」；原提示词写「多用排比」→ 加调和说明；原提示词写「不少于 1500 字」→ 提醒最低字数指标会逼模型注水。
- 三档长度 `compact`（短文/社媒，省 token）< `standard` < `full`（深度改写/复杂文体）。
- 支持 `voiceSample`（喂 1–3 段用户自己写的文字）：统计句长均值/标准差、高频双字搭配、破折号密度，提取「作者语感画像」放进字段，并明令**只学节奏与口吻，严禁把样本里的数字和经历搬进新文章**（防止风格样本污染事实）。
- 支持 `lang: 'en'` 输出**纯英文**字段（英文提示词不夹中文标题，有测试断言无 CJK 字符）。

### 5. 与 DeepSeek Harness（DSH）及通用 MCP 客户端的兼容设计
根据本机安装的 DSH 包 `@deepseek-ai/dsh-mcp-client` 的 README 与代码核实：
- **MCP prompts 不受支持**：DSH 不注册 MCP prompt 模板。所以本项目既提供 3 个标准 `prompts`（给 Claude Desktop 等支持的宿主用），又把同样的能力做成 4 个**工具**（任何宿主都能调），并在工具返回值中附带 `brief.readyToUsePrompt` 与 `nextStepForAgent`。
- **不支持 MCP sampling**：DSH 客户端初始化 `capabilities: {}`，不会响应 `sampling/createMessage`。因此 `humanize_text` 会检查 `server.server.getClientCapabilities()?.sampling`：支持 sampling 就走宿主模型；不支持时走 `DESLOP_LLM_*` 直连 API，没配 API 则回退 `local+brief` 并告诉宿主「请按 brief 改写原稿后调用 `verify_rewrite` 验收」。`SERVER_INSTRUCTIONS` 也把这条工作流写清楚了（DSH 会把 server `instructions` 作为字面文本拼进系统提示词，上限 `maxInstructionBytes = 32768` 字节；本项目 instructions 约 1.1KB，远低于上限）。
- **stdio 环境变量剥离**：DSH 拉起 stdio 子进程时剥离父进程环境变量中名字含 `KEY|PASSWORD|SECRET|TOKEN` 和 `DSH_*` 的项。所以 API key 不能只靠用户 shell 里的 `OPENAI_API_KEY` 导出，必须在 DSH 配置的 `env` 中显式传 `DESLOP_LLM_API_KEY`（或用 `!!js` 表达式），或直接用免鉴权本机网关。
- **默认调用超时 60 秒**：DSH `toolCallTimeoutMs` 默认 `60,000`ms，LLM 分块改写可能超过 60 秒，因此示例配置里显式设为 `300000`。
- **stdout 纯净**：`src/index.ts` 在 stdio 模式下只写 MCP 协议帧到 stdout，启动日志写 stderr（否则客户端 JSON-RPC 解析会崩）。

---

## 五、评分公式与评审纪律

### 1. `aiToneScore` 计算（`src/analyze/analyze.ts`）
不是拍脑袋一个总和，而是由四块加总后截断到 0–100：
- **规则密度分（上限 48）**：A 级按 `weight × 1.0`，B/H 级按 `weight × 1.15` 累加，除以每千字单位（短文按至少 200 字平滑，防一句话被打满分）后乘 3.2，封顶 48。
- **覆盖广度分（上限 14）**：命中规则种类数 `(uniqueRules - 1) × 2` 封顶 14。只重复一种口癖和八种套路齐发不是一回事。
- **C 级结构分布分（`computeCScoresAndRows`）**：句长过齐（+4）、碎段过多（+5）、小标题过密（+4）、三连同构句（1 组 +5，≥2 组 +10）、连续段首连接词链（+5～+8）、相邻句实词重复 >0.72（+3，学术/非小说体裁，弱参考）。所有阈值都留了体裁豁免（公文 `official`、社媒 `social`、小说 `fiction` 豁免部分项）。
- **F 级指纹分**：破折号超出 2/千字、分号超出 3/千字的部分才计小权重分，并减去问句缓冲项（真人适度提问不是罪）。篇幅 <120 字时整体乘 0.72 平滑。
- 等级划分：`<20` low（局部自然）、`20–44` moderate（有模板痕迹）、`45–71` high（模板腔较重）、`≥72` very_high。

### 2. LLM 评审纪律（用于盲评实验，不内嵌进本地打分冒充客观分）
吸收 `shuorenhua` 与盲评方法的经验，实验评审脚本 `scripts/eval/run-judging.mjs` 遵守：
1. **按维度拆成三次独立调用**：`quality`（4 个封闭残留维度 + 成稿质量档）、`fidelity`（4 个事实核对维度 + 综合 verdict）、`preference`（只按「像真人写的」盲排序）。绝不一次抛 20 条要求让模型糊一个总分。
2. **标签封闭**：如 `low / medium / high`、`pass / fail / not_applicable`；综合判定里「没抓现行但不敢打包票」必须选 `review`。
3. **必须引证据**：每个判断要求引用具体原句短语，减少凭第一印象打分。
4. **保真与文风分开判**：改得再像人也可能是编故事编出来的，所以 `fidelity` 单独一次调用、独立给指令「不评文风，只核事实」。
5. **评委与作者分离**：写作与改写统一用 `auto/glm-5.3-flash`（映射实际模型 `loomy/GLM-5.3-Flash`），评委用另外两个模型 `auto/kimi-k3.2-flash` 与 `auto/deepseek-v4.1-flash`，避免「自己改的自己夸」。候选顺序按固定哈希种子打乱成匿名 A/B/C/D，映射表单独存盘不进提示词。

---

## 六、测试与实验验证

### 1. 自动化测试（`npm test`）
- 命令：`npm run build && node --import tsx --test --test-force-exit --test-concurrency=4 tests/*.test.ts`
  - **为什么显式加 `--test-concurrency=4`**：在本机 Node v24.16.0 上实测，`--test` 默认按 CPU 核数高并发拉起 `tsx` 子进程并叠加 `--test-force-exit` 时，运行器收尾阶段会 100% CPU 空转超过 3 分钟不退出；固定并发为 4 后全量在 2 秒左右跑完。`--test-force-exit` 保留，防组件句柄未释放导致挂起。
- 断言纪律：全部使用 `assert.equal` / `assert.deepEqual` / `assert.match`，不用裸 `assert.ok`。
- 覆盖内容：
  - `text-shield.test.ts`：屏蔽往返逐字相等、空格变体恢复、偏移映射、代码块后行号正确、保护区零命中、跨占位符禁止本地替换、分句（`e.g.` / `i.e.` / `v1.2.3` 不误切）、段落定位。
  - `guard.test.ts`：数字篡改拦截、编造数字拦截、中文同值数字豁免、口语冠词豁免（且 3 家/40% 仍硬拦截）、范围漂移已知边界锁定、代码补反引号不误判而改命令报错、URL/保护词拦截、空输出拦截。
  - `analyze-local.test.ts`：AI 样本分高于人类叙事样本、X 级不推分、被动句不误判、compare 前后对比、F 级密度阈值、英文 slop 命中、空输入不崩、local 幂等与正常文本零误改。
  - `prompt-engine.test.ts`：提示词三模式、merge 清口号、长度递增、英文纯英文无中文、冲突警告、voiceSample、模型回抄契约剥离、分块与拼接精确还原、LLM 篡改数字两次回退原文、首次篡改重试救回。
  - `mcp-stdio.test.ts`：真实 spawn `node dist/index.js` 走 JSON-RPC stdio 测 4 个工具、3 个 prompts、2 个 resources、server instructions、错误返回 `isError: true` 人话形状。
- **变异测试（故意造违规确认变红再恢复）已实际执行**：
  - 违规 1：把 `guard.ts` 数字缺失的 `'error'` 改成 `'warning'` → `guard.test.ts` 的「改掉数字判 pass=false」准确变红（退出码 1）；恢复后全绿。
  - 违规 2：去掉 `matcher.ts` 的 `!crossesPlaceholder` 限制（允许跨保护区占位符本地替换）→ `text-shield.test.ts` 的「跨越代码/URL 占位符的正则命中只报告不机械替换」准确变红（退出码 1，`pip install` 被吞）；恢复后全绿。
  - 第一次尝试变异时我们发现「代码注释里的套话删不掉」本来就由屏蔽层保证、没测到跨占位符正则，于是专门设计了带行内代码的跨占位符用例再验证，确保测试真的在守边界而不是碰巧绿。
  - 违规 3：把裸命令正则放宽为任意 `go|cargo + 词`（会把英文 `go back to my notes` 误判成命令）→ `guard.test.ts` 2 条测试（含新写的「英文日常动词 go back 不被误判」）准确变红；恢复后 14/14 绿。
  - 违规 4：去掉口语不定冠词缺失侧豁免 → 第一轮测试**没变红**，暴露出原测试只测了「新增一次/一个」、漏测了「原文的『一个』被删」这一侧；补上「解决一个发布流程问题 → 解决发布流程问题」断言后准确变红，再恢复全绿。这也说明**只写正例不测缺失方向会让单向豁免悄悄失效**。

### 2. 真实模型对照实验（详见 `docs/evaluation-results.md`）
8 个不同体裁任务（6 中文 + 2 英文，覆盖观点文、技术博客含命令、业务汇报、学术摘要、版本发布说明、叙事故事），每个任务给一份明确事实材料（含限定词、否定、必留命令）：
- 生成时不给去味指令，产出 `orig`；
- 同一写作模型、温度 0.3 下对比 4 条改写臂：
  - `baseline`：用户最常用的裸提示「帮我把这段文字的 AI 味去掉」；
  - `fields`：单次 LLM 调用 + 我们 `enhance_prompt` 的提示词字段；
  - `mcp-pipeline`：完整 `humanizeText(engine='llm')` 管线（system 契约 + 分块 + 占位保护 + 块级守卫回退）；
  - `local`：纯本地 A 级清理（不调模型）。
- **实验过程中的修正与可审计性**：第 1 轮跑完后发现旧守卫存在三个真实误报——屏蔽占位符 `⟦DS0⟧` 里的 `0` 被当成新增数字、「一个/两块」被当成硬统计数字、英文 `go back to my notes` 被裸命令正则误判为代码命令。这导致第 1 轮 `mcp-pipeline` 在 `t2`、`t5` 上整块回退成原文（924/924、747/747 字未改）。我们修复了这 3 个 bug（并加测试锁住），把第 1 轮全部产物、盲评和汇总归档到 `scripts/eval/out/round1/`，随后**冻结 `orig`、`baseline`、`fields`、`local` 四臂不动，只用修复后的代码重跑 `mcp-pipeline` 一臂并重跑全量盲评**（避免新旧产物混在同一场盲评里）。两轮原始数据都完整保留供核查，详见 `docs/evaluation-results.md`。

---

## 七、后续人工优化指南（从哪里下手、怎么验证不回归）

### A. 想增删或修改一条规则
1. 中文词法/句式规则改 [src/rules/zh-rules.ts](../src/rules/zh-rules.ts)，英文改 [src/rules/en-rules.ts](../src/rules/en-rules.ts)，被否决的流行规则加进 [src/rules/x-rules.ts](../src/rules/x-rules.ts)。
2. 一个规则对象的字段含义：
   - `id`：全局唯一（kebab-case，以 `zh-a-`、`zh-b-`、`en-b-` 等前缀标明语言与级别）；
   - `tier`：`A`（必须配 `localFix` 且保证只动纯套话）/ `B` / `F` / `H` / `X`（X 不写 `localFix`）；
   - `patterns`：正则数组，**加 `g` 标志**；注意正则在屏蔽占位符后的文本上匹配，凡 `.{0,30}` 这类通配跨度都可能跨过 `⟦DS0⟧`（跨过就不会被本地替换，但仍会被报告）；
   - `exempt(matched, before, after, fullText)`：返回 `true` 表示豁免（如真实因果排除「不是因为网络故障，而是因为连接池满」）；
   - `weight`：单处权重，普通 A 级 3–5，B 级 3–6，别随手给 20（密度分上限只有 48，单条权重过大会让一句话刷爆分数）。
3. **改规则前的纪律**（来自 `lieflat` 六次测量失误的教训）：
   - 先抽 20 条真实命中出来肉眼读，看是不是正则写宽了；
   - 涉及标题、列表等结构元素的指标，分母用「同类元素总数」而不是「每千字」；
   - 分别按不同模型来源统计，别把 Claude 的癖好当成所有 AI 的共性；
   - **绝不把没验证过的「口语词越多越好」「句长越乱越好」加进权重**（补「就/了/呢」无法验收，硬加语气词会毁学术与技术文）。
4. 改完执行：
   ```bash
   npm run build
   npm test
   ```
   再到 `tests/analyze-local.test.ts` 加一条正例（能命中）和一条反例（相似正常表达不命中）测试；关键保护逻辑做一次临时变异确认测试变红后恢复。

### B. 想调总分权重、阈值或 C 级门槛
- 总分权重与平滑系数集中在 [src/analyze/analyze.ts](../src/analyze/analyze.ts) 的 `analyzeText`（约第 160–205 行：`ruleDensityScore` 的系数 3.2 与上限 48、`breadthScore` 系数 2 与上限 14、F 级阈值、`level` 分档 20/45/72）。注意同文件下方有一个内部快速重算函数用于局部对比，改主公式时**同步检查该函数**，避免主报告与 `compare.scoreAfter` 两把尺子不一致。
- C 级分布阈值在同文件 `computeCScoresAndRows`（约第 403–465 行）：句长 CV `<0.34`、段均长 `<65`、小标题比 `>0.45`、同构句组与连接词链门槛都在这一段，注释里写了对应文献口径。
- 语料统计指标定义（CV、同构句判定、实词重合度）在 [src/analyze/metrics.ts](../src/analyze/metrics.ts) 的 `computeCorpusStats`。
- 保真守卫严格程度在 [src/rewrite/guard.ts](../src/rewrite/guard.ts) 的 `checkFidelity`：篇幅保留率阈值（0.75 / 1.15）、否定词与限定词降幅阈值、口语冠词豁免正则。调严了记得跑 `prompt-engine.test.ts` 里的重试与回退测试。

### C. 想标定属于自己领域/模型的阈值（推荐做法）
公共语料阈值有模型保质期（GPT-3.5 的结论到 GPT-5 时代已有多处失效）。正确标定流程：
1. 收集**同一批题目与事实材料**分别由人写和由目标模型写的配对样本（建议每领域 ≥30 对），不要用现成不同话题的两堆文章对比（话题混杂是 `lieflat` 第一轮翻车的根源）。
2. 对每条规则统计「每千字密度」或「占同类结构比例」，用配对检验（Wilcoxon）+ Cliff's δ 看效应量（`|δ| ≥ 0.33` 再考虑立规则），并**按模型分别报**，方向相反的项归入 F 级指纹。
3. 只把跨模型方向一致、人类组内波动不大的项放进 A/B；人类写得比 AI 还多的项坚决放 X 级防误改。
4. 用 `local` 引擎在正常人类文章集上跑误改率：目标是**正常文本零机械误改**（误改一处就收窄 `exempt` 或降级到 B）。

### D. 想复跑或扩展真实模型实验
```bash
# 1. 编辑 scripts/eval/tasks.json 增删题目与事实材料（mustKeep 列出必须保留的关键数值/命令）
# 2. 构建后运行生成（支持断点续跑，已生成的臂自动跳过；如需重跑某臂，删 scripts/eval/out/artifacts.json 里对应键）
npm run build
node scripts/eval/run-generation.mjs

# 3. 运行双评委盲评（可用环境变量指定网关与模型）
DESLOP_EVAL_JUDGES=auto/kimi-k3.2-flash,auto/deepseek-v4.1-flash node scripts/eval/run-judging.mjs
```
结果文件保存在 `scripts/eval/out/`：`artifacts.json`（原稿与各臂成稿）、`blind-map.json`（匿名标签映射）、`judgments.json`（两位评委的原始 JSON 判定与证据引文）。

### E. 如果以后想接外部检测器做盲测
可以做，但必须守住三条：
1. **分成独立实验轨道**：外部检测器通过率单开一份报告，**绝不反过来改 `aiToneScore` 的公式去凑检测器**，否则又会回到「为了过检测器把文章改得更怪」的老路。
2. **同题对照 + 真人基线**：每批改写稿必须配同一检测器下的真人原文分数（`quaiwei` 的数据显示 100 篇真人原稿里也有 14 篇被「小鱼」判过 50 线，不看基线会高估工具效果）。
3. **注意送检合规与隐私**：调用第三方检测器 API 会把用户文本发给外部服务器，必须在工具说明与配置里让用户显式开启并自己提供接口地址，默认配置绝不自动上传任何文本。
