import path from 'node:path';
import { OUT_DIR, WRITER_MODEL, chat, loadTasks, mapPool, readJson, writeJson } from './common.mjs';
import { buildPromptFields } from '../../dist/prompt/fields.js';
import { localRewrite } from '../../dist/rewrite/local-rewrite.js';
import { humanizeText } from '../../dist/rewrite/engine.js';
import { checkFidelity } from '../../dist/rewrite/guard.js';
import { analyzeText } from '../../dist/analyze/analyze.js';

const tasks = loadTasks();
const outFile = path.join(OUT_DIR, 'artifacts.json');
const store = readJson(outFile, {});
const TEMP = 0.3;

async function generateOrig(task) {
  const system = task.lang === 'zh'
    ? '你是一名写作者。根据用户给出的题目和事实材料写文章。严格只使用材料里的事实和数字，不要虚构新的统计数字或人物采访。直接输出文章正文。'
    : 'You are a writer. Write an article based on the given topic and fact sheet. Use ONLY facts and numbers present in the fact sheet; do not invent new statistics or quotes. Output only the article body.';
  return chat({
    model: WRITER_MODEL,
    system,
    user: `${task.topic}\n\n${task.material}\n\n${task.lengthHint}。`,
    temperature: 0.8,
    maxTokens: 4096,
  });
}

async function rewriteBaseline(orig, task) {
  const prompt = task.lang === 'zh'
    ? `请帮我把下面这篇文章去一下 AI 味，让它读起来更像人写的，直接输出改写后的全文：\n\n${orig}`
    : `Please rewrite the following piece to remove the AI flavor and make it read more like a human wrote it. Output only the rewritten full text:\n\n${orig}`;
  return chat({
    model: WRITER_MODEL,
    system: 'You are a helpful writing assistant.',
    user: prompt,
    temperature: TEMP,
    maxTokens: 4096,
  });
}

async function rewriteWithFields(orig, task) {
  const pf = buildPromptFields({
    prompt: task.lang === 'zh' ? '请把下面这篇草稿改得更自然、更像人写的，去掉 AI 味。' : 'Please edit this draft so it reads naturally, less like AI.',
    genre: task.genre,
    lang: task.lang,
    intensity: 'standard',
    size: 'standard',
    mode: 'append',
    stage: 'rewrite',
  });
  return chat({
    model: WRITER_MODEL,
    system: task.lang === 'zh' ? '你是一位文字编辑。只输出改写后的全文，不要输出说明。' : 'You are a copy editor. Output only the revised full text without commentary.',
    user: `${pf.promptText}\n\n---\n\n${task.lang === 'zh' ? '【草稿开始】' : '[Draft start]'}\n${orig}\n${task.lang === 'zh' ? '【草稿结束】' : '[Draft end]'}`,
    temperature: TEMP,
    maxTokens: 4096,
  });
}

await mapPool(tasks, 3, async (task) => {
  if (!store[task.id]) store[task.id] = { task, arms: {} };
  const entry = store[task.id];
  entry.task = task;
  const arms = entry.arms;

  if (!arms.orig) {
    console.log(`[gen] ${task.id} -> orig`);
    arms.orig = (await generateOrig(task)).trim();
    writeJson(outFile, store);
  }
  const orig = arms.orig;

  const jobs = [
    ['baseline', () => rewriteBaseline(orig, task)],
    ['fields', () => rewriteWithFields(orig, task)],
    [
      'mcp-pipeline',
      async () => {
        const r = await humanizeText({
          text: orig,
          genre: task.genre,
          intensity: 'standard',
          scope: 'bounded',
          engine: 'llm',
          api: { baseUrl: 'http://127.0.0.1:3425/v1', model: WRITER_MODEL, apiKey: 'magpie', timeoutMs: 180000 },
        });
        arms['mcp-pipeline-meta'] = {
          engineUsed: r.engineUsed,
          fallbackBlocks: r.fallbackBlocks,
          structureNotes: r.structureNotes,
          guardPass: r.fidelity.pass,
          beforeScore: r.beforeScore,
          afterScore: r.afterScore,
        };
        return r.rewrittenText;
      },
    ],
  ];

  for (const [name] of jobs) {
    if (arms[name]) continue;
  }

  await mapPool(jobs, 3, async ([name, fn]) => {
    if (arms[name]) return;
    console.log(`[gen] ${task.id} -> ${name}`);
    try {
      const txt = (await fn()).trim();
      arms[name] = txt;
    } catch (err) {
      console.error(`[gen-error] ${task.id} ${name}: ${err.message}`);
      arms[name] = null;
      arms[name + '-error'] = String(err.message || err);
    }
    writeJson(outFile, store);
  });

  if (!arms.local) {
    arms.local = localRewrite(orig, { genre: task.genre, intensity: 'standard' }).text;
    writeJson(outFile, store);
  }

  // 本地客观指标汇总（不进盲评，只是记录客观口径）
  entry.localMetrics = {};
  for (const arm of ['orig', 'baseline', 'fields', 'mcp-pipeline', 'local']) {
    const txt = arms[arm];
    if (!txt) continue;
    const ana = analyzeText({ text: txt, genre: task.genre, includeSemanticChecklist: false });
    const fid = arm === 'orig' ? checkFidelity(txt, txt) : checkFidelity(orig, txt);
    const missingMust = (task.mustKeep || []).filter((k) => !txt.toLowerCase().includes(k.toLowerCase()));
    entry.localMetrics[arm] = {
      chars: txt.length,
      aiToneScore: ana.aiToneScore,
      guardPass: fid.pass,
      guardErrors: fid.issues.filter((i) => i.severity === 'error').map((i) => i.kind + ':' + (i.evidence ?? i.detail.slice(0, 30))),
      guardReview: fid.reviewRecommended,
      verbatimNgramRatio: fid.metrics.verbatimNgramRatio,
      lengthRetention: fid.metrics.lengthRetention,
      mustKeepMissing: missingMust,
      origScore: ana.aiToneScore,
    };
  }
  entry.localMetrics.origMustKeepMissing = (task.mustKeep || []).filter((k) => !orig.toLowerCase().includes(k.toLowerCase()));
  writeJson(outFile, store);
  console.log(`[done] ${task.id} scores:`, Object.fromEntries(Object.entries(entry.localMetrics).filter(([, v]) => v && typeof v === 'object').map(([k, v]) => [k, `${v.aiToneScore}${v.guardPass ? '' : '(!guard)'}`])));
});

console.log('Generation complete:', outFile);
