/**
 * X 级：已被实证否决或存在强烈体裁/误报边界的「流行 AI 味规则」。
 *
 * 为什么单独建这张表：
 * 很多去 AI 味工具把「一、二、三小标题」「这意味着」「设问句」「比喻」「被动句」当成必删黑名单。
 * lieflat 的 270 对同题同事实配对复测显示，前三条在配对后反转（人类更多）；CCL / 人类写作常识也支持
 * 保留问句、比喻、被动句的真实功能。
 *
 * 这里的条目**永不执行改写、不扣「AI 写作特征指数」的正向分**，只出现在分析报告的「防误改保护」里：
 * 既向用户解释「我知道这个流行说法，但实证不支持删它」，也供 LLM 改写提示词显式豁免。
 */
import type { RuleDefinition } from './types.js';

export const X_RULES: RuleDefinition[] = [
  {
    id: 'zh-x-ordinal-heading',
    tier: 'X',
    category: 'debunked-myth',
    label: '序数词小标题（一、二、三 / 第一、第二）',
    evidence: 'debunked',
    source: 'lieflat 270 对同题同事实配对复测：人类文章含序数小标题比例 8.6%，AI 4.9%（反向）',
    weight: 0,
    reason: '配对实验推翻了「AI 爱用一二三编号」：人类作者同样常用，AI 真正多的是「分节数量多」，不是编号本身。',
    suggestion: '保留。若整篇分节过碎（C 级段落切分指标偏高），调整的是分节合并，不是删编号。',
    reference: '人类 8.6% vs AI 4.9%（配对后反向）',
    patterns: [/(?:^|\n)\s*(?:#{1,6}\s*)?[一二三四五六七八九十]+[、.]\s*\S+/g],
  },
  {
    id: 'zh-x-means-that',
    tier: 'X',
    category: 'debunked-myth',
    label: '「这意味着 / 换句话说」复述句',
    evidence: 'debunked',
    source: 'lieflat 270 对配对复测：人类 0.027/千字，AI 0.016/千字，三项口径全部反向',
    weight: 0,
    reason: '实测人类比 AI 更爱用「这意味着/换句话说」做解释性复述，删了反而偏离人类习惯。',
    suggestion: '保留；只有同一判断在同段里被换词复述三次以上且无新信息时才压缩。',
    reference: '人类 0.027 vs AI 0.016 每千字',
    patterns: [/(?:这意味着|换句话说|也就是说)[，,]/g],
  },
  {
    id: 'zh-x-list-lead-colon',
    tier: 'X',
    category: 'debunked-myth',
    label: '「如下 / 包括以下几点：」引列表冒号',
    evidence: 'debunked',
    source: 'lieflat 270 对配对复测：人类 0.225/千字 vs AI 0.008–0.032/千字，人类高一个量级',
    weight: 0,
    reason: '目录式、清单式写作的正常引导句，人类使用频率远高于 AI。',
    suggestion: '保留（只有“一句话总结：/核心是：”这类讲课腔结论冒号才进 B 级）。',
    reference: '人类 0.225 vs AI 0.008–0.032 每千字',
    patterns: [/(?:原因|优势|方法|步骤|特点|条件)(?:如下|包括以下几点|有以下几点)[：:]/g],
  },
  {
    id: 'zh-x-questions',
    tier: 'X',
    category: 'debunked-myth',
    label: '正文设问与问句小标题',
    evidence: 'debunked',
    source: '配对语料统计（lieflat RESEARCH 汇总）：问句人类为 AI 的约 17 倍',
    weight: 0,
    reason: '设问与追问是真人作者推动论述的常见手法。只有紧跟「Question? Answer.」式机械自问自答的英文节奏才单独提示。',
    suggestion: '保留真正引导读者思考的问题；不要为了「去 AI 味」把问句全改成陈述句。',
    reference: '人类约为 AI 的 17 倍',
    patterns: [/[^。！？\n]{2,32}[？?]/g],
  },
  {
    id: 'zh-x-metaphor',
    tier: 'X',
    category: 'debunked-myth',
    label: '比喻与拟人（非滥用普通比喻）',
    evidence: 'debunked',
    source: '配对语料统计：人类比喻频率约为 AI 的 2.4 倍；模型间对比喻贴切度判断共识仅 0–40%，只能人审',
    weight: 0,
    reason: '人类写作大量使用比喻。脚本无法可靠判断比喻好不好，只把「隐喻装饰代替直白说法」（Anthropic 点名的 mannered prose）留作 B 级具体搭配提示，其余比喻不碰。',
    suggestion: '默认保留；只在人审觉得「为了比喻而比喻、遮住了本来要说的意思」时手动调整。',
  },
  {
    id: 'zh-x-passive',
    tier: 'X',
    category: 'debunked-myth',
    label: '被动句（「被」字句）',
    evidence: 'debunked',
    source: 'CCL 2023 / 配对语料：被动句频次无显著人机差异',
    weight: 0,
    reason: '在施事者未知、不重要或公文规范句式中，被动句是准确表达；强改主动句反而可能虚构施事者（如把「数据被损坏」改成「我们损坏了数据」）。',
    suggestion: '保留，除非原文已给出明确施事者且主动句明显更清楚。',
    reference: '无显著差异',
    patterns: [/[一-鿿]{1,8}被[一-鿿]{1,10}(?:了|过|掉)?[。，！？]/g],
  },
  {
    id: 'zh-x-tricolon-zh',
    tier: 'X',
    category: 'debunked-myth',
    label: '句内排比 / 三项并列本身',
    evidence: 'debunked',
    source: '配对语料：人类句内三项并列并不低于 AI（排比修辞本身正常）',
    weight: 0,
    reason: '人类演讲与政论同样使用三项并列；要区分的是「相邻整句结构高度同构且连续三组」（见 B/C 同构指标），而不是见三就砍。',
    suggestion: '只有排比内容空洞、凑数或跨句结构高度重复时才处理。',
    patterns: [/[一-鿿]{3,8}，[一-鿿]{3,8}，(?:更是|也是|更是为了)?[一-鿿]{3,8}[。！]/g],
  },
  {
    id: 'zh-x-exact-number-myth',
    tier: 'X',
    category: 'debunked-myth',
    label: '「AI 缺精确数字 / 概括替代」信息缺失论',
    evidence: 'debunked',
    source: 'lieflat 二次复核：同题配对后精确数字差异 δ=−0.06；「概括替代」对称口径 24.7% vs 26.0% 净零，原文数字保留 98%',
    weight: 0,
    reason: '配对前「AI 数字是人类 3 倍」是话题混杂假象；二次复核显示 AI 并不系统性缺数字。为「显得像人」硬编细节才是真危险。',
    suggestion: '绝不为了让文章「有细节感」编造数字或场景；原文概括就保留概括。',
  },
];

export const X_WHITELIST_TERMS = [
  { term: '闭环', note: '闭环反馈、闭环控制、闭环管理是控制论/管理学术语；只提示无具体所指的「形成商业闭环」。' },
  { term: '抓手', note: '工程/物理语境（机械抓手、夹爪）与「着力点」实义用法保留。' },
  { term: '赋能', note: '技术栈、框架能力描述中的具体赋能对象明确时，不机械替换。' },
  { term: '这意味着', note: '实测人类用得比 AI 多，明确列入保护。' },
  { term: '换句话说', note: '解释性复述连接词，保留。' },
  { term: '首先', note: '表达真实先后顺序时保留，只对全文每段都「首先/其次/最后」机械开头提示复核。' },
];
