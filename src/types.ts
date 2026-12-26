/**
 * 全项目共享的基础类型。本文件不依赖任何业务模块。
 */

export const GENRES = [
  'general',
  'essay',
  'tech',
  'academic',
  'business',
  'social',
  'fiction',
  'official',
] as const;
export type Genre = (typeof GENRES)[number];

export const GENRE_LABELS: Record<Genre, string> = {
  general: '通用中文/英文文本',
  essay: '随笔、公众号观点文、评论',
  tech: '技术博客、开发文档、产品说明',
  academic: '学术论文、基金申请、技术报告',
  business: '工作汇报、商务邮件、方案与简报',
  social: '社交媒体、社区帖子、短文评论',
  fiction: '小说、故事、叙事文本',
  official: '公文、通知、公告、正式函件',
};

export type Lang = 'zh' | 'en' | 'mixed';

/**
 * 规则分级按「改动风险与证据性质」划分，而不是按「像不像 AI」划分：
 * - A：机械安全清理。局部删除或替换不触碰事实与观点，允许 local 引擎直接执行（仍受豁免条件约束）。
 * - B：建议改写。需要重组句式或调整措辞，local 只报告建议，由模型或用户执行。
 * - C：分布特征。句长节奏、段落结构、词汇丰富度等，只能整篇观察，报告不逐处强改。
 * - F：模型指纹。不同模型方向相反（如破折号、分号），只报密度与方向，仅在显著超标时提示。
 * - H：人审/语义复核候选。机器无法确定，交封闭标签问卷或用户判断。
 * - X：已被实证否决的流行规则。永不执行改写、不计入正向 AI 味扣分，只在报告「防误改」区展示。
 */
export type RuleTier = 'A' | 'B' | 'C' | 'F' | 'H' | 'X';

export type Category =
  | 'cliche-opener'
  | 'cliche-transition'
  | 'fake-contrast'
  | 'inflated-significance'
  | 'vague-attribution'
  | 'prompt-colon'
  | 'translation-ese'
  | 'parallelism'
  | 'connective-chain'
  | 'light-verb-nominal'
  | 'synonym-rotation'
  | 'chatbot-residue'
  | 'formatting-tic'
  | 'dash-fingerprint'
  | 'semicolon-fingerprint'
  | 'rhythm-uniformity'
  | 'paragraph-fragmentation'
  | 'lexical-monotony'
  | 'english-slop'
  | 'academic-overclaim'
  | 'fiction-tell'
  | 'bureaucratic-puffery'
  | 'debunked-myth';

export const CATEGORY_LABELS: Record<Category, string> = {
  'cliche-opener': '套话铺垫与起手式',
  'cliche-transition': '路标式过渡与套话收尾',
  'fake-contrast': '翻案腔与虚假对比',
  'inflated-significance': '拔高意义与空洞升华',
  'vague-attribution': '模糊归因与假共识',
  'prompt-colon': '提示语冒号与讲课腔',
  'translation-ese': '翻译腔句式',
  parallelism: '机械并列与同构排比',
  'connective-chain': '连接词连环与段落模板',
  'light-verb-nominal': '轻动词壳与名词化',
  'synonym-rotation': '同义轮换与指称漂移',
  'chatbot-residue': '对话助手残留与过程旁白',
  'formatting-tic': '排版习惯（粗体标签/表情符号标题）',
  'dash-fingerprint': '破折号密度（模型指纹）',
  'semicolon-fingerprint': '分号密度（模型指纹）',
  'rhythm-uniformity': '句长节奏均匀度',
  'paragraph-fragmentation': '分段与切节方式',
  'lexical-monotony': '用词重复与词汇变化',
  'english-slop': '英文高频 AI 套话',
  'academic-overclaim': '学术过度断言与宣传词',
  'fiction-tell': '叙事说教与情绪代写',
  'bureaucratic-puffery': '公文式空泛排场',
  'debunked-myth': '已否决流行规则（防误改保护）',
};

export type EvidenceLevel =
  | 'paired-experiment' // 同题同事实配对实验支持（最强）
  | 'corpus-measured' // 语料库实测相关（受话题/年代限制）
  | 'cross-model-stable' // 跨模型方向一致
  | 'vendor-guidance' // 厂商官方提示词指南点名
  | 'editorial-consensus' // 多家人工编辑规则共识，缺量化对照
  | 'debunked'; // 配对实验已推翻或反转

export interface TextSpan {
  start: number;
  end: number;
  text: string;
  line: number;
}

export interface SentenceInfo extends TextSpan {
  index: number;
  paragraphIndex: number;
  charCount: number;
}

export interface ParagraphInfo {
  index: number;
  start: number;
  end: number;
  line: number;
  text: string;
  charCount: number;
  isHeading: boolean;
  headingLevel?: number;
  isListItem: boolean;
  isQuoteBlock: boolean;
}

export interface TokenMatch {
  ruleId: string;
  tier: RuleTier;
  category: Category;
  span: TextSpan;
  /** 命中的最小片段（用于展示，不含整句过多上下文） */
  matched: string;
  /** 建议改法或方向（不是最终定稿） */
  suggestion: string;
  reason: string;
  /** 本地规则若支持确定性替换，给出替换文本；undefined 表示必须语义改写 */
  localReplacement?: string;
  weight: number;
}
