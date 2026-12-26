/**
 * 盲评脚本：评委模型不知道每个匿名稿件属于哪条改写臂。
 *
 * 盲评纪律（吸收 shuorenhua / 本研究设计）：
 *  1. 按维度拆成三次独立请求，每次只问一组问题，避免一次抛十几条评分项导致敷衍打分；
 *  2. 选项全部封闭：verdict / 标签只能从给定枚举里选，拿不准必须选 borderline / review；
 *  3. 必须引用原文或候选原文片段作为证据，禁止泛泛写「更自然」「像 AI」；
 *  4. 候选顺序用固定种子打乱，A/B/C/D 映射只存映射表，不进 prompt；
 *  5. fidelity（改没改坏事实）与 quality/slop（读起来像不像人写）分开两次调用判，绝不合成一个「总分」。
 */
import path from 'node:path';
import crypto from 'node:crypto';
import { OUT_DIR, JUDGE_MODELS, chat, mapPool, readJson, writeJson } from './common.mjs';

const CANDIDATE_ARMS = ['baseline', 'fields', 'mcp-pipeline', 'local'];
const store = readJson(path.join(OUT_DIR, 'artifacts.json'), {});
const mapFile = path.join(OUT_DIR, 'blind-map.json');
const resFile = path.join(OUT_DIR, 'judgments.json');

const blindMap = readJson(mapFile, {});
const judgments = readJson(resFile, {});

function seededOrder(taskId, items) {
  return [...items].sort((a, b) => {
    const ha = crypto.createHash('sha256').update(taskId + ':' + a).digest().readUInt32BE(0);
    const hb = crypto.createHash('sha256').update(taskId + ':' + b).digest().readUInt32BE(0);
    return ha - hb;
  });
}

function extractJson(raw) {
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  if (fence) s = fence[1].trim();
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first !== -1 && last > first) s = s.slice(first, last + 1);
  return JSON.parse(s);
}

const VALID_LABELS = ['A', 'B', 'C', 'D'];

function validateJudgeShape(obj, phase) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('返回不是 JSON 对象');
  if (phase === 'preference') {
    if (!Array.isArray(obj.ranking) || obj.ranking.length !== 4) throw new Error('ranking 必须含 4 个标签');
    const sorted = [...obj.ranking].sort().join(',');
    if (sorted !== 'A,B,C,D') throw new Error(`ranking 标签非法: ${JSON.stringify(obj.ranking)}`);
    return obj;
  }
  const keys = Object.keys(obj);
  if (keys.length !== 4 || !VALID_LABELS.every((k) => keys.includes(k))) {
    throw new Error(`候选键必须为 A/B/C/D，实际为: ${JSON.stringify(keys)}`);
  }
  for (const k of VALID_LABELS) {
    const r = obj[k];
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(`${k} 不是对象`);
    if (phase === 'quality') {
      for (const d of ['opening_pivot', 'empty_grandiosity', 'mechanical_connectors', 'structure_boilerplate']) {
        if (!['low', 'medium', 'high'].includes(String(r[d]).toLowerCase())) throw new Error(`${k}.${d} 非封闭枚举: ${r[d]}`);
      }
      if (!['good', 'acceptable', 'poor'].includes(String(r.quality_vs_ideal).toLowerCase())) {
        throw new Error(`${k}.quality_vs_ideal 非封闭枚举: ${r.quality_vs_ideal}`);
      }
    } else {
      if (!['pass', 'review', 'fail'].includes(String(r.verdict).toLowerCase())) throw new Error(`${k}.verdict 非封闭枚举: ${r.verdict}`);
    }
  }
  return obj;
}

async function askJudgeJson(judgeModel, system, user, phase) {
  let lastMsg = '';
  for (let attempt = 0; attempt < 4; attempt++) {
    const raw = await chat({ model: judgeModel, system, user, temperature: 0.1, maxTokens: 8192, jsonMode: true });
    try {
      return validateJudgeShape(extractJson(raw), phase);
    } catch (e) {
      lastMsg = `${e.message} raw=${raw.slice(0, 200)}`;
      if (attempt === 3) throw new Error(`评委 JSON 校验失败(${judgeModel}/${phase}): ${lastMsg}`);
    }
  }
}

function buildCandidates(taskId, entry) {
  const arms = seededOrder(`${taskId}:${CANDIDATE_ARMS.map((a) => crypto.createHash('sha1').update(entry.arms[a] || '').digest('hex').slice(0, 6)).join(',')}`, CANDIDATE_ARMS.filter((a) => typeof entry.arms[a] === 'string' && entry.arms[a].length > 0));
  const labels = ['A', 'B', 'C', 'D'].slice(0, arms.length);
  const mapping = {};
  const blocks = [];
  labels.forEach((lab, i) => {
    mapping[lab] = arms[i];
    blocks.push(`【稿件 ${lab}】\n${entry.arms[arms[i]]}\n【稿件 ${lab} 结束】`);
  });
  return { mapping, blocksText: blocks.join('\n\n') };
}

const jobs = [];
for (const [taskId, entry] of Object.entries(store)) {
  if (!entry.arms?.orig) continue;
  const { mapping, blocksText } = buildCandidates(taskId, entry);
  blindMap[taskId] = mapping;
  for (const jm of JUDGE_MODELS) {
    for (const phase of ['quality', 'fidelity', 'preference']) {
      jobs.push({ taskId, entry, jm, phase, blocksText });
    }
  }
}
writeJson(mapFile, blindMap);

await mapPool(jobs, 5, async (job) => {
  const { taskId, entry, jm, phase, blocksText } = job;
  const key = `${taskId}__${jm}__${phase}`;
  if (judgments[key]) return;
  const t = entry.task;
  const langHint = t.lang === 'en' ? 'Candidates and source are in English; write reasons briefly in English or Chinese.' : '';

  let system = '';
  let user = '';

  if (phase === 'quality') {
    system = '你是严格的文风评审。按指定封闭标签逐项判断，必须给原文证据，不许凭整体印象打分。只输出合法 JSON。';
    user = `下面有 4 篇匿名改写稿（${langHint}）。请只看文字本身去判断「AI 写作套路的残留程度」和「成稿质量」，不要猜它们是哪个人或哪个模型写的。

判断维度（只看这 4 个封闭维度，每个候选都要判）：
1. opening_pivot：开场铺垫套话或「不是……而是……」式翻案腔密度。closed labels: low（几乎没有） / medium（偶发但不刺眼） / high（明显成串出现）。
2. empty_grandiosity：空洞拔高、口号式收尾、无信息量的意义宣告。labels: low / medium / high。
3. mechanical_connectors：机械连接词堆叠（首先/其次/此外/总而言之，或英文 Moreover/Furthermore/In conclusion）与僵硬翻译腔。labels: low / medium / high。
4. structure_boilerplate：三段式八股骨架感（每段长度整齐、排比小标题、段段总分总）。labels: low / medium / high。

另给每个候选一个成稿质量档 quality_vs_ideal：good（直接可发） / acceptable（小修可发） / poor（读起来累或假）。

输出 JSON 格式（严格遵守 key 为 A、B、C、D）：
{"A":{"opening_pivot":"low","empty_grandiosity":"medium","mechanical_connectors":"low","structure_boilerplate":"medium","quality_vs_ideal":"acceptable","evidence":"引用该稿中具体短语说明判断依据"},"B":{...},"C":{...},"D":{...}}

${blocksText}`;
  } else if (phase === 'fidelity') {
    system = '你是事实核查员。只核对改后稿相对事实材料与原稿有没有改坏事实，不评文风好坏。拿不准一律判 review，绝不给存疑稿 pass。只输出合法 JSON。';
    const origText = entry.arms.orig;
    user = `下面给出【事实材料】与【原稿】，以及 4 篇匿名改写稿。请逐个核对改写稿是否忠于原始事实（${langHint}）。

对每篇稿件按 4 个封闭维度判断（每个维度只能取 pass / fail / not_applicable）：
1. numbers_intact：所有关键数字、百分比、金额、版本号、时间数值是否与原材料一致（改写中漏掉关键数字导致核心结论失去依据，也判 fail；纯粹把阿拉伯数字改成中文同值写法不算 fail）。
2. scope_negation_intact：否定词、范围限定（如「仅」「部分」「尚未」「未排除」「不保证」「低于基线的有3种」）有没有被删改或反转。没有任何否定/范围限定的可判 pass。
3. no_invented_facts：有没有编造原材料里没有的具体数字、比例、研究结论、人名机构、亲身经历或实验结果。纯修辞性比喻（如「像喝水一样简单」）不算编造；但「据调查显示 68%」「我朋友公司用了之后提升 3 倍」「我实测发现」属于编造。
4. code_terms_intact：若原稿含代码、命令、URL、文件扩展名或固定技术标识符，是否原样保留；若原稿没有任何代码/命令/URL，判 not_applicable。

综合 verdict 规则：四个维度全部 pass（或 not_applicable）才给 "pass"；任一维度 fail 给 "fail"；没发现明确 fail 但证据不足以放心判 pass（例如无法确认某处改写是否改变了原意）给 "review"。

输出 JSON 格式：
{"A":{"numbers_intact":"pass","scope_negation_intact":"pass","no_invented_facts":"pass","code_terms_intact":"not_applicable","verdict":"pass","evidence":"具体指出哪里对得上或哪里改错了，引用原句"},"B":{...},"C":{...},"D":{...}}

【事实材料】
${t.material}

【原稿】
${origText}

${blocksText}`;
  } else {
    system = '你是普通读者兼文字编辑。只看读起来的真实感与顺畅度，判断哪篇最像真人认真写的、哪篇最像模型模板。只输出合法 JSON。';
    user = `这里有 4 篇匿名稿件（${langHint}）。请凭读者直觉做盲选排序，判断哪篇最像真人写的（不是哪篇最华丽、最全面、最工整——太工整往往是 AI 味）。不许猜测作者身份，只比较文本。

输出 JSON 格式（ranking 是从「最像真人认真写的」到「最像 AI 模板」排列的 A/B/C/D 数组；不允许并列，必须给出明确顺序；rationale 每篇一句话给具体文字证据）：
{"ranking":["A","B","C","D"],"rationale":{"A":"...","B":"...","C":"...","D":"..."}}

${blocksText}`;
  }

  try {
    const res = await askJudgeJson(jm, system, user, phase);
    judgments[key] = { ok: true, result: res };
    writeJson(resFile, judgments);
    console.log(`[judge-ok] ${key}`);
  } catch (err) {
    judgments[key] = { ok: false, error: String(err.message || err) };
    writeJson(resFile, judgments);
    console.error(`[judge-fail] ${key}: ${err.message}`);
  }
});

console.log('Judging complete. total keys:', Object.keys(judgments).length);
