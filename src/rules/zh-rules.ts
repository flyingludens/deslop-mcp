/**
 * 中文规则库。
 * 原则：
 *  1. A 级 localFix 只做「删掉后事实、否定、归属、情态完全不变」的操作，宁可少改。
 *  2. 否定限定（某种程度上、可能、通常）绝不删。
 *  3. 技术实义词（闭环反馈、闭环控制）和真实原因排除（不是因为权限，而是因为只读）设豁免或提示复核。
 *  4. 统计数据引用 lieflat-less-ai-tone 的公开研究数字（原文 CC BY-NC，此处只引统计结论并注明出处，不复制其规则文案）。
 */
import type { RuleDefinition } from './types.js';

const SRC_LIEFLAT = 'lieflat-less-ai-tone 629篇对照+270对同题同事实配对复测（公开统计数字，CC BY-NC 原文未复制）';
const SRC_SEP = 'sepia 中文校准（HC3-Chinese CCL 2023 与台媒新闻语料统计）';
const SRC_ED = '编辑规范共识（Humanizer-zh MIT / shuorenhua MIT / qu-ai-wei MIT / no-ai-slop MIT）';
const SRC_VENDOR = '厂商官方 prompting 指南（OpenAI GPT-6 / Anthropic Fable 5 & Opus 5，经 sepia 整理）';

/** 句首位置判断辅助：before 去掉空白后是空串、换行后、或紧跟句末标点 */
function atSentenceStart(before: string): boolean {
  const t = before.trimEnd();
  return t.length === 0 || /[。！？!?；\n：:]$/.test(t) || /[“"「]$/.test(t);
}

function upperFirst(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

export const ZH_RULES: RuleDefinition[] = [
  // ───────────────────────── A 级：本地可安全清理 ─────────────────────────
  {
    id: 'zh-a-notice-opener',
    tier: 'A',
    category: 'cliche-opener',
    label: '提示性套话前缀',
    evidence: 'editorial-consensus',
    source: SRC_ED,
    weight: 2,
    reason: '「值得注意的是/需要指出的是」只是提醒读者注意，删掉不影响后面的判断本身。',
    suggestion: '直接说后面的结论。',
    patterns: [/(值得注意的是|需要注意的是|需要指出的是|不可忽视的是|显而易见的是|不难看出)[，,][ \t]*/g],
    exempt: (_m, before) => !atSentenceStart(before),
    localFix: (_m, before) => (atSentenceStart(before) ? '' : undefined),
  },
  {
    id: 'zh-a-kickoff-opener',
    tier: 'A',
    category: 'cliche-opener',
    label: '起手式垫话',
    evidence: 'paired-experiment',
    source: `${SRC_LIEFLAT}；起手式在语义层为 AI 3.2×`,
    weight: 3,
    reason: '「说白了/说穿了/先说结论」是开场手势，替读者宣布「我要说重点了」，本身不携带信息。',
    suggestion: '删去起手词，直接给内容。',
    reference: '语义层 3.2×（lieflat 公开研究）',
    patterns: [
      /(?:^|(?<=[。！？\n]))[ \t]*(说白了|说穿了|简单说|简单来说|长话短说|先说结论|开门见山地说)[，,:：][ \t]*/g,
      /一句话(?:总结|概括|说清(?:楚)?|讲透)[：:][ \t]*/g,
    ],
    localFix: (matched, before) => {
      if (/一句话/.test(matched)) {
        return atSentenceStart(before) ? '' : undefined;
      }
      return '';
    },
  },
  {
    id: 'zh-a-chatbot-open',
    tier: 'A',
    category: 'chatbot-residue',
    label: '助手对话残留（开场/收尾客套）',
    evidence: 'cross-model-stable',
    source: 'RLHF 助手腔特征；跨模型共有',
    weight: 5,
    reason: '聊天框里的礼貌开场和收尾属于对话过程，不属于文章正文。',
    suggestion: '整句删除（确认它不承担正文信息时）。',
    patterns: [
      /(?:^|\n)\s*(?:当然可以|没问题|好的|好嘞)[！!。]?\s*(?:以下是|下面是|我为你(?:准备|整理|写)|这就为你)?[^\n。]{0,24}[：:]\s*(?=\n|$)/g,
      /(?:希望(?:以上(?:内容|信息|建议)?|这些(?:建议|内容)?|这篇文章)?对你(?:有所)?帮助[！!。]?|如果(?:你)?还有(?:其他|任何)?问题[，,]?(?:随时(?:告诉我|问我|联系))?|欢迎(?:随时)?(?:提问|交流|留言补充))[！!。]?/g,
      /(?:^|\n)\s*(?:当然可以[！!。]|没问题[！!。]|我很乐意(?:为您|为你)(?:效劳|帮忙)[！!。])\s*(?=\n|$)/g,
    ],
    exempt: (matched) => {
      // 豁免「有问题随时告诉我」出现在正文讲客户服务场景时：若前后谈客服/工单/售后则不删
      return false;
    },
    localFix: (matched, before, after) => {
      // 若上下文明显在讨论客服话术本身（引号外「客服」「话术」紧贴），保守不删
      const ctx = before.slice(-12) + after.slice(0, 12);
      if (/客服|话术|模板|例句|示例/.test(ctx)) return undefined;
      // 保留段落分隔：若吃掉了一个换行就留一个换行
      const newlines = (matched.match(/\n/g) ?? []).length;
      return newlines > 0 ? '\n\n' : '';
    },
  },
  {
    id: 'zh-a-light-verb',
    tier: 'A',
    category: 'light-verb-nominal',
    label: '轻动词「进行」壳',
    evidence: 'editorial-consensus',
    source: SRC_ED,
    weight: 1.5,
    reason: '「进行了优化/做了分析」里的「进行」不承担动作含义，动作本身在后面的名词里。',
    suggestion: '把「进行了 X」改成「做了 X」或直接把动词提出来（如「优化了流程」需语义确认宾语）。',
    patterns: [
      /进行了?(?:(?:全面|深入|系统|详细|进一步)的)?([一-鿿]{0,6}(?:分析|测试|检查|评估|验证|讨论|调研|研究|优化|调整|处理|梳理))/g,
    ],
    exempt: (_m, before) => {
      // 「对……进行了……」/「没有进行」等前置语境不动，避免「对缓存做了检查」读感别扭时误伤
      return /(?:对|关于|把)$/.test(before);
    },
    localFix: (matched) => {
      const m = matched.match(/^进行(了)?(.*?)([一-鿿]{0,6}(?:分析|测试|检查|评估|验证|讨论|调研|研究|优化|调整|处理|梳理))$/);
      if (!m) return undefined;
      const [, le, mid, verbObj] = m;
      const prefix = le ? '做了' : '做';
      // mid 为空时直接接宾语：进行了缓存检查 → 做了缓存检查
      const connector = mid ? `${mid}的` : '';
      return `${prefix}${connector}${verbObj}`;
    },
  },
  {
    id: 'zh-a-hollow-blessing',
    tier: 'A',
    category: 'inflated-significance',
    label: '无信息口号收尾短句',
    evidence: 'editorial-consensus',
    source: SRC_ED,
    weight: 2.5,
    reason: '「未来可期」「让我们拭目以待」单独成句时没有新事实、新条件或新判断。',
    suggestion: '删去；若原文想表达期待，写出具体期待什么事、什么时间。',
    patterns: [/(?:^|(?<=[。！？\n]))(?:让我们拭目以待|未来可期|让我们共同期待(?:未来)?|明天会更美好)[！!。]?/g],
    localFix: () => '',
  },
  {
    id: 'zh-a-puff-prefix',
    tier: 'A',
    category: 'cliche-transition',
    label: '自我标榜重要性的过渡语',
    evidence: 'editorial-consensus',
    source: SRC_ED,
    weight: 1.5,
    reason: '「更重要的是」「更关键的是」在原文并无主次对比铺垫时属于人为拔高；若确有比较对象需保留。',
    suggestion: '若上下文没有明确比较对象，删去提示壳。',
    patterns: [/(?:更(?:重要|关键)的是|尤其值得注意的是)[，,][ \t]*/g],
    exempt: (_m, before) => {
      const prev = before.slice(-45);
      return /重要|关键|基础|前提|虽然|尽管/.test(prev);
    },
    localFix: (_m, before) => {
      if (!atSentenceStart(before)) return undefined;
      return '';
    },
  },
  {
    id: 'zh-a-duplicated-intensifier',
    tier: 'A',
    category: 'inflated-significance',
    label: '程度副词叠床架屋',
    evidence: 'editorial-consensus',
    source: '语言学常识：「至关重要/前所未有/独一无二」本身已含极值',
    weight: 1,
    reason: '「至关重要」已经是极值，再加「非常/极其」只是叠强度。',
    suggestion: '保留一个程度表达即可。',
    patterns: [/(?:非常|极其|十分|无比)(?:至关重要|前所未有|独一无二)/g],
    localFix: (matched) => matched.replace(/^(?:非常|极其|十分|无比)/, ''),
  },

  // ───────────────────────── B 级：建议改写（需语义判断） ─────────────────────────
  {
    id: 'zh-b-fake-contrast',
    tier: 'B',
    category: 'fake-contrast',
    label: '「不是 A 而是 B」翻案腔',
    evidence: 'paired-experiment',
    source: SRC_LIEFLAT,
    weight: 4,
    reason: 'AI 爱先立一个没人主张的「A」再翻案到「B」来制造张力；配对复测中 AI 为 0.94/千字、人类 0.22/千字（约 4 倍差）。注意：若 A 是读者真实存在的怀疑（如权限不足、网络故障），则是有效排除，应保留。',
    suggestion: '直接说 B；若是排除真实误解，保留否定对象，不要改成「不是因为 X」的修辞空壳。',
    reference: 'AI 0.94 / 人类 0.22 每千字（配对复测，跨模型稳定）',
    patterns: [
      /(?:并)?不是[^。！？\n，]{1,24}[，,](?:而)?是[^。！？\n]{1,36}/g,
      /不在于[^。！？\n，]{1,20}[，,]而在于[^。！？\n]{1,36}/g,
      /(?:不仅|不只是|不止是)[^。！？\n，]{1,22}[，,]更(?:是|在于|意味着)[^。！？\n]{1,36}/g,
      /与其说(?:是)?[^。！？\n，]{1,24}[，,]不如说(?:是)?[^。！？\n]{1,36}/g,
    ],
  },
  {
    id: 'zh-b-prompt-colon',
    tier: 'B',
    category: 'prompt-colon',
    label: '结论/提示语冒号（讲课腔）',
    evidence: 'paired-experiment',
    source: `${SRC_LIEFLAT}；厂商 slop 指南亦禁 Bottom Line: 结构`,
    weight: 3,
    reason: '「核心在于：」「一句话总结：」是在给读者发听课指令。引列表的「原因如下：」不是信号（人类用得更多，见 X 级），这里特意不收录引列表句式。',
    suggestion: '去掉提示标签，用一句话把结论说清楚，或用句号衔接。',
    reference: '语义层约 2.1×（lieflat 公开研究）',
    patterns: [
      /(?:核心(?:在于|是)|关键(?:在于|是)|重点(?:在于|是)|本质(?:在于|是)|问题(?:在于|是)|答案(?:是)?|原因(?:在于|是)|结论(?:是|在于)|秘诀(?:在于|是))[:：][ \t]*/g,
      /(?:一句话总结|简单说就是|归根结底一句话)[:：][ \t]*/g,
    ],
    exempt: (_m, before) => {
      // 定义式、表格标题、代码注释等：前面紧贴 Markdown 粗体标记视为版式标签，降权由粗体规则处理
      return before.endsWith('**');
    },
  },
  {
    id: 'zh-b-exhaustive-list-lead',
    tier: 'B',
    category: 'parallelism',
    label: '说明书式分类预告',
    evidence: 'editorial-consensus',
    source: SRC_ED,
    weight: 2.5,
    reason: '「可以分为以下几个维度/方面」把正文切成课件目录；读者需要的是分类标准或结论本身。',
    suggestion: '直接写第一类或核心判断；若分类标准本身重要，写出分类依据。',
    patterns: [
      /(?:主要)?(?:可以)?(?:分为|归纳为|总结为|概括为)以下(?:几个|三大|四大|五个)?(?:方面|维度|层面|类别|要点)/g,
      /(?:涵盖|包含|涉及)(?:了)?(?:多个|诸多|各种)不同(?:维度|层面|方面)/g,
    ],
  },
  {
    id: 'zh-b-trans-dang',
    tier: 'B',
    category: 'translation-ese',
    label: '「当…时/的时候，」前置壳',
    evidence: 'paired-experiment',
    source: `${SRC_LIEFLAT}（4 种翻译腔之一）`,
    weight: 2,
    reason: '英文 When... 直译留下的前置框架；中文更常按事情发生顺序直接说动作。',
    suggestion: '若不强调精确时点，改成「…之后/…时」后置或两句顺承（先…再…）。注意：「当时」作时间副词不在此列（正则已避开）。',
    patterns: [/(?:^|(?<=[。！？\n]))当[^。！？\n，]{3,36}(?:的时候|时)[，,]/g],
    exempt: (m) => /^当时/.test(m),
  },
  {
    id: 'zh-b-trans-duiyu',
    tier: 'B',
    category: 'translation-ese',
    label: '「对于…来说 / 就…而言」前置话题壳',
    evidence: 'paired-experiment',
    source: `${SRC_LIEFLAT}（4 种翻译腔之一）`,
    weight: 2,
    reason: '英文 For... / In terms of... 的壳子。当后句主语本来就是「对于」后面的对象时，这个壳完全多余。',
    suggestion: '若后句主语就是它，直接以该对象作主语开头（如「对于用户来说，用户更关心速度」→「用户更关心速度」）。',
    patterns: [
      /(?:^|(?<=[。！？\n]))对于[^。！？\n，]{2,22}(?:来说|而言)[，,]/g,
      /(?:^|(?<=[。！？\n]))就[^。！？\n，]{2,22}而言[，,]/g,
      /对[^。！？\n，]{2,18}(?:来说|而言)[，,](?=[^\n]{0,30})/g,
    ],
  },
  {
    id: 'zh-b-trans-roadsign',
    tier: 'B',
    category: 'connective-chain',
    label: '句首路标词连发（然而/因此/此外）',
    evidence: 'paired-experiment',
    source: `${SRC_LIEFLAT}（句首连环路标）；CCL 2023 并列/连词偏高（注：CCL 连词总口径存在内部矛盾，故此处只看句首路标重复）`,
    weight: 1.2,
    reason: '英文 Moreover / Therefore / However 对应的中文句首连接词在 AI 稿里密集充当路标，连续出现时文章像在按模板拼装。',
    suggestion: '句与句之间若逻辑已经顺承，直接删连接词；用主语承接或动作先后表达关系。',
    patterns: [
      /(?:^|(?<=[。！？\n]))(?:然而|因此|此外|与此同时|另一方面|总而言之|综上所述|由此可见|总的来说|总体而言)[，,][ \t]*/g,
    ],
  },
  {
    id: 'zh-b-long-attr',
    tier: 'B',
    category: 'translation-ese',
    label: '过长前置定语（多重「的」字套叠）',
    evidence: 'paired-experiment',
    source: `${SRC_LIEFLAT}（过长前置定语 Cliff's δ +0.48/+0.54）`,
    weight: 2.5,
    reason: '一个名词前面挂三四十个字再加两三个「的」，读者要憋到最后才知道说的是什么。',
    suggestion: '拆成短句：先说主语做什么，再用一句补充修饰信息。',
    reference: 'Cliff δ +0.48 / +0.54（两轮同向）',
    patterns: [
      /[^，。！？；：\n]{10,34}的[^，。！？；：\n]{8,30}的(?:[^，。！？；：\n]{1,16})的/g,
      /[^，。！？；：\n]{26,60}的(?:方案|系统|方法|能力|机制|体验|过程|框架|模式|生态)/g,
    ],
  },
  {
    id: 'zh-b-dunhao-chain',
    tier: 'B',
    category: 'parallelism',
    label: '顿号密集并列（≥3 项堆砌）',
    evidence: 'paired-experiment',
    source: `${SRC_LIEFLAT}（顿号密集 1.45×）与 CCL 2023（句均并列短语 AI 0.729 vs 人类 0.251）`,
    weight: 1.5,
    reason: '连续列举抽象名词显得全面，但读者抓不住重点；若各项之间本有主次或因果，并列反而抹平了关系。具体物品/参数的客观枚举则正常，脚本只给轻提示。',
    suggestion: '若是抽象口号并列，挑出真正重要的一项说透；若是具体物件、接口名或参数的客观罗列，保留。',
    reference: '1.45×（lieflat）；句均并列短语 AI 0.729 vs 人类 0.251（CCL 2023）',
    patterns: [
      /[一-鿿A-Za-z0-9]{2,8}(?:、[一-鿿A-Za-z0-9]{2,8}){2,}(?=[的，。；])/g,
    ],
    exempt: (m) => {
      // 纯具体名词（带数字、英文标识符、文件扩展名）或菜单式客观枚举，降权豁免由分析层处理
      return /\d|[A-Za-z]{3,}/.test(m) && m.length > 18;
    },
  },
  {
    id: 'zh-b-grandiose-context',
    tier: 'B',
    category: 'inflated-significance',
    label: '宏大背景铺垫',
    evidence: 'editorial-consensus',
    source: SRC_ED,
    weight: 3,
    reason: '「随着…的不断发展」「在…的大背景下」用时代趋势代替具体起因，几乎任何话题都能套。',
    suggestion: '换成具体时间、事件或数据变化（只用原文已有的信息，不要编）。',
    patterns: [
      /在[^，。！？\n]{2,20}的(?:大背景|时代背景|时代浪潮|浪潮)下[，,]/g,
      /随着[^，。！？\n]{2,28}(?:的不断发展|的飞速发展|的快速发展|的日益普及|的迅猛崛起|的兴起)[，,]/g,
      /在(?:当今|如今)(?:这个)?[^，。！？\n]{2,24}(?:时代|社会|环境)中[，,]/g,
    ],
  },
  {
    id: 'zh-b-inflate-phrase',
    tier: 'B',
    category: 'inflated-significance',
    label: '拔高意义与空洞升华',
    evidence: 'editorial-consensus',
    source: SRC_ED,
    weight: 3,
    reason: '普通事实被拔到里程碑、范式跃迁、文化符号的高度，但句子没有给出支撑这个新判断的证据。',
    suggestion: '把评价落回事实本身：它具体改变了什么指标、谁的行为或哪一步流程。作者明确的主观评价可以保留，但去壳直说。',
    patterns: [
      /奠定了(?:坚实|牢固|重要)(?:的)?基础/g,
      /注入了(?:新的?|源源不断(?:的)?)?(?:活力|动能|动力)/g,
      /开启了[^，。！？\n]{0,16}的(?:新篇章|新纪元|新时代)/g,
      /(?:具有|有着)(?:里程碑式|划时代|里程碑意义)的?(?:意义)?/g,
      /重要性(?:不言而喻|毋庸置疑)/g,
      /(?:意义|影响)(?:深远|重大而深远)/g,
      /带来了前所未有(?:的)?(?:变革|机遇|改变|可能性)/g,
      /(?:范式跃迁|范式革命|降维打击|生态级|颠覆式创新)/g,
      /(?:这|它)(?:不仅|不只)是[^，。！？\n]{1,18}[，,]更(?:是|代表着|象征着)[^，。！？\n]{1,24}/g,
    ],
  },
  {
    id: 'zh-b-buzzword-context',
    tier: 'B',
    category: 'bureaucratic-puffery',
    label: '商业/互联网黑话泛用（空泛搭配）',
    evidence: 'paired-experiment',
    source: 'lieflat 配对复测显示「赋能/闭环/抓手」单词黑名单 δ≈+0.10 不显著，故只对空泛搭配低权重提示、绝不按词一刀切；qu-ai-wei 指出「闭环反馈」等技术术语须保留',
    weight: 2,
    reason: '问题不在词本身，而在用它代替「具体谁做什么、做到什么程度」。「形成业务闭环」若后文不讲怎么闭，就是空泛黑话；「闭环反馈控制」是技术术语，已自动豁免。',
    suggestion: '说出具体动作和结果。例如「形成闭环」→ 写出「谁在什么条件下做哪一步、结果回到哪里」。',
    reference: '单词黑名单 δ≈+0.10（不显著），所以只看搭配、不按词封杀',
    patterns: [
      /(?:形成|打造|构建|实现|跑通)(?:商业|业务|产品|服务|数据|营销|增长)?闭环/g,
      /赋能(?:千行百业|各行各业|生态|业务增长|组织|伙伴)/g,
      /(?:核心|关键|重要)(?:抓手|切入点|发力点)(?![^，。]{0,4}(?:在|是)[^，。]{4,})/g,
      /组合拳|颗粒度(?:更细|细化|对齐)/g,
    ],
    exempt: (m, _before, after) => {
      if (/闭环/.test(m) && /^(反馈|控制|回路|系统)/.test(after)) return true;
      return false;
    },
  },
  {
    id: 'zh-b-vague-attribution',
    tier: 'B',
    category: 'vague-attribution',
    label: '模糊归因与无源权威',
    evidence: 'cross-model-stable',
    source: '厂商 slop 指南与编辑共识（Humanizer-zh / shuorenhua / no-ai-slop）',
    weight: 3,
    reason: '「研究表明」「专家指出」「业内人士认为」借权威撑腰却不给可核查出处。注意：删掉归属直接留结论会改变命题强度，属于篡改事实边界。',
    suggestion: '补具体机构、报告名、作者或年份；确实补不出时，保留原归属和不确定性，并在正文外提示「此处来源待核实」，绝不能删成裸断言。',
    patterns: [
      /(?:有)?研究表明[，,:：]|(?:众多|许多|不少)?(?:行业)?专家(?:指出|认为|表示|建议)[，,]?/g,
      /(?:业内人士|业界人士|相关人士)(?:普遍认为|指出|认为|透露)[，,]?/g,
      /(?:普遍|广泛)(?:认为|达成共识|认可)的是?[，,]?/g,
      /(?:据)?(?:相关|最新|权威)?数据(?:显示|表明)[，,:：]/g,
      /众所周知[，,]/g,
    ],
  },
  {
    id: 'zh-b-emphasize-frame',
    tier: 'B',
    category: 'cliche-opener',
    label: '强调框「真正…的是」',
    evidence: 'editorial-consensus',
    source: 'OpenAI/Anthropic 官方反 slop 指令（反「This isn’t about X. It’s about Y.」）与编辑观察',
    weight: 2,
    reason: '「真正重要的是」「真正的问题是」暗示其他人在看表面，只有作者看到了本质，是常见的视角表演。',
    suggestion: '直接陈述那个判断。',
    patterns: [
      /真正(?:重要|关键|核心|决定|可怕|有趣|难得)(?:的)?(?:，)?是/g,
      /问题(?:的)?(?:关键|本质|核心)(?:恰恰)?(?:就)?在于/g,
    ],
  },
  {
    id: 'zh-b-body-metaphor-verb',
    tier: 'B',
    category: 'inflated-significance',
    label: '拟人/比喻式动词滥用（非文学体裁）',
    evidence: 'vendor-guidance',
    source: 'Anthropic Fable 5 指南（有直白说法时不用比喻装饰，mannered prose）',
    genres: ['general', 'essay', 'tech', 'business', 'official'],
    weight: 1.5,
    reason: '「拥抱变化」「赋能生态」「撬动增长」「解码未来」把普通动作裹成形象动作，但没有增加信息。',
    suggestion: '换成具体动词（采用、支持、带动、分析）。技术领域的固定词（如「灰度发布」「熔断」「冷启动」）不要按本条误改。',
    patterns: [
      /拥抱(?:变化|未来|新时代|变革|趋势)/g,
      /撬动(?:增长|流量|市场|生态|用户)/g,
      /解码(?:未来|密码|基因|底层逻辑)/g,
      /(?:底层|底层逻辑)(?:思维|重构)?/g,
      /打造(?:极致|超预期|沉浸式)(?:体验|产品)/g,
    ],
  },

  // ───────────────────────── F 级：模型指纹（按密度与方向报告） ─────────────────────────
  {
    id: 'zh-f-em-dash',
    tier: 'F',
    category: 'dash-fingerprint',
    label: '破折号密度（分模型指纹）',
    evidence: 'paired-experiment',
    source: `${SRC_LIEFLAT}（分模型统计：Opus δ+0.95 / GPT δ−0.54，方向相反；中文 DeepSeek 5.16、Claude 4.25、GPT 0.11/千字，人类参考 0.83/千字）`,
    weight: 0.5, // 单处极轻，靠密度阈值放大（在 analyze 中处理）
    reason: '破折号本身不是错：人类也用，且不同模型方向完全相反（GPT 极少用、Claude/DeepSeek 爱用）。只有全篇密度明显偏高（>2/千字）时，才说明它成了惯用停顿手势。',
    suggestion: '保留用于补充说明或语义转折的破折号；把纯粹为了制造「金句停顿感」的破折号改成逗号或句号。',
    reference: '人类参考约 0.83/千字；DeepSeek 5.16、Claude 4.25、GPT 0.11/千字',
    patterns: [/——/g],
  },
  {
    id: 'zh-f-semicolon',
    tier: 'F',
    category: 'semicolon-fingerprint',
    label: '分号密度（GPT 系指纹）',
    evidence: 'paired-experiment',
    source: SRC_LIEFLAT,
    weight: 0.4,
    reason: '分号在 GPT 系模型中显著偏多（配对复测 AI 1.51 vs 人类 0.77/千字，δ+0.80），但它也是正常的标点。只在句内分号连成排比串时提示。',
    suggestion: '若分号连接的是完整长句且前后逻辑松散，改为句号；公文或法律条目的分项列举保留分号。',
    reference: 'AI 1.51 vs 人类 0.77 每千字（分模型差异大）',
    patterns: [/；/g],
    exempt: (_m, before) => {
      // 列表项尾分号（前面一行是编号或短项）豁免
      const lastLine = before.split('\n').pop() ?? '';
      return /^\s*(?:[-*]|\d+[.、)])/.test(lastLine);
    },
  },

  // ───────────────────────── H 级：人审/语义候选 ─────────────────────────
  {
    id: 'zh-h-over-claim-academic',
    tier: 'B',
    category: 'academic-overclaim',
    label: '学术过度断言与夸大措辞',
    evidence: 'editorial-consensus',
    source: 'academic-humanizer（MIT）学术写作规范：主张强度必须匹配证据强度',
    genres: ['academic'],
    weight: 3.5,
    reason: '学术写作看重证据边界：「证明」「首次」「突破性」需要严格证据支撑；日常语义的「显著」若没有统计检验支撑，读者会误解为 statistically significant。',
    suggestion: '有实验/理论依据用「表明/显示/验证」，「证明」仅用于严格证明或数据支持充分时；无统计检验的「显著提升」改为具体提升幅度或「有所提升」。',
    patterns: [
      /(?:首次|率先)(?:提出|实现|发现|证明)(?!了?[「"「]?)/g,
      /(?:突破性|颠覆性|革命性)(?:的)?(?:进展|成果|突破|发现|方法)/g,
      /证明了(?:[^，。]{1,16})(?:有效|优越|可行)性/g,
      /(?:填补(?:了)?(?:国内外)?空白|国际领先|世界领先|国内首创)/g,
      /(?:显著|大幅度)提升(?!了?\s*\d)(?!.*(?:p\s*[<=>]|显著性检验))/g,
    ],
  },
  {
    id: 'zh-h-fiction-tell',
    tier: 'H',
    category: 'fiction-tell',
    label: '叙事旁白点题 / 代读者总结情绪',
    evidence: 'corpus-measured',
    source: 'StoryScope（arXiv:2604.03136）：AI 叙事者点题 77% vs 人类 52%；非虚构体裁不加载此规则',
    genres: ['fiction'],
    weight: 2.5,
    reason: '小说里旁白替读者总结「这就是成长/人性」会抹掉读者自己体会的空间（注意：StoryScope 测的是英文小说，迁移到中文只作候选提示）。',
    suggestion: '优先用人物动作、物件或对话收束；直接情绪词在中文里反而自然，不要为了「去 AI 味」硬造身体反应。',
    patterns: [
      /(?:这一刻|直到这时|此刻)，?他(?:终于)?(?:明白|懂得|意识到)了/g,
      /原来[，,]这(?:才)?就是/g,
      /(?:这|那)(?:就)?是(?:所谓)?(?:成长|人性|生活|命运|爱情)的?(?:意义|模样|代价|真谛)/g,
      /(?:仿佛|像)(?:在)?(?:诉说|低语|嘲笑|嘲弄|回应)着/g,
    ],
  },
  {
    id: 'zh-h-academic-hedging-connective',
    tier: 'B',
    category: 'academic-overclaim',
    label: '学术段首连接词模板',
    evidence: 'editorial-consensus',
    source: 'academic-humanizer（MIT）',
    genres: ['academic'],
    weight: 2,
    reason: '「此外」「与此同时」「值得注意的是」在学术摘要/引言里频繁开场，把文献罗列变成机械清单。',
    suggestion: '用具体的研究对象或方法名开头，例如把「此外，张三等（2023）提出…」改为「张三等（2023）还针对…提出了…」。',
    patterns: [/(?:^|(?<=\n))(?:此外|同时|与此同时|另一方面|值得注意的是)[，,]/g],
  },
];

// 防止未使用告警（保留给后续 A 级大小写清理复用）
void upperFirst;
