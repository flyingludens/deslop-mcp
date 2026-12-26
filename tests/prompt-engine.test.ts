import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildPromptFields } from '../src/prompt/fields.js';
import { unwrapModelOutput, resolveApiConfigFromEnv } from '../src/rewrite/llm-client.js';
import { humanizeText, splitIntoChunks, stitchChunks } from '../src/rewrite/engine.js';
import { HEAVY_AI_ZH, VOICE_SAMPLE, EN_SLOP } from './fixtures/samples.js';

describe('提示词去 AI 味字段（enhance_prompt 核心）', () => {
  it('resolveApiConfigFromEnv：显式 timeoutMs 优先于环境变量，非法值回落默认，公网缺 key 返回 null', () => {
    const env = { DESLOP_LLM_BASE_URL: 'http://127.0.0.1:3425/v1', DESLOP_LLM_MODEL: 'm1', DESLOP_LLM_TIMEOUT_MS: '99999' };
    assert.equal(resolveApiConfigFromEnv({}, env)?.timeoutMs, 99999);
    assert.equal(resolveApiConfigFromEnv({ timeoutMs: 45000 }, env)?.timeoutMs, 45000);
    assert.equal(resolveApiConfigFromEnv({ timeoutMs: -5 }, env)?.timeoutMs, 60000);
    assert.equal(resolveApiConfigFromEnv({}, { ...env, DESLOP_LLM_TIMEOUT_MS: 'abc' })?.timeoutMs, 60000);
    assert.equal(resolveApiConfigFromEnv({}, { DESLOP_LLM_BASE_URL: 'https://api.openai.com/v1', DESLOP_LLM_MODEL: 'gpt' }), null);
    assert.equal(resolveApiConfigFromEnv({}, {}) , null);
  });

  it('unwrapModelOutput 剥掉模型回抄的契约前言与正文包裹标记，但不误伤普通正文', () => {
    const raw = '## De-slop writing and editing contract\n### Style rules\n- Do not invent "experts say".\n\n---\n\nChoosing the right database depends on write concurrency.';
    assert.equal(unwrapModelOutput(raw), 'Choosing the right database depends on write concurrency.');
    assert.equal(unwrapModelOutput('【本段原文开始】\n正文内容保持不变。\n【本段原文结束】'), '正文内容保持不变。');
    const normal = '本文讨论数据库选型。## De-slop writing and editing contract 是标题示例，后面没有分隔线。';
    assert.equal(unwrapModelOutput(normal), normal);
  });

  it('三种 mode 返回对应结构', () => {
    const base = '写一篇关于远程办公效率的产品博客。';
    const fo = buildPromptFields({ prompt: base, mode: 'fields-only', size: 'standard' });
    const ap = buildPromptFields({ prompt: base, mode: 'append', size: 'standard' });
    const mg = buildPromptFields({ prompt: base, mode: 'merge', size: 'standard' });

    assert.equal(fo.promptText, fo.fieldsOnly);
    assert.equal(ap.promptText.startsWith(base), true);
    assert.match(ap.promptText, /append 模式|去 AI 味/);
    assert.equal(mg.promptText.includes(base), true);
    assert.equal(mg.fieldsOnly, fo.fieldsOnly);
  });

  it('merge 模式清理原提示词里的空泛去味口号并记录', () => {
    const r = buildPromptFields({ prompt: '请写一篇产品评测。请去除所有AI痕迹。写作风格要像真人一样自然，', mode: 'merge' });
    assert.equal(r.mergedNotes.some((n) => n.includes('空泛')), true);
    assert.equal(r.promptText.includes('请去除所有AI痕迹'), false);
  });

  it('compact < standard < full 篇幅严格递增', () => {
    const c = buildPromptFields({ genre: 'essay', size: 'compact' }).fieldsOnly.length;
    const s = buildPromptFields({ genre: 'essay', size: 'standard' }).fieldsOnly.length;
    const f = buildPromptFields({ genre: 'essay', size: 'full' }).fieldsOnly.length;
    assert.equal(c < s && s < f, true, `lengths: ${c}, ${s}, ${f}`);
  });

  it('体裁契约差异体现在字段里（academic 与 social 不同）', () => {
    const a = buildPromptFields({ genre: 'academic', size: 'standard' }).fieldsOnly;
    const s = buildPromptFields({ genre: 'social', size: 'standard' }).fieldsOnly;
    assert.equal(a === s, false);
    assert.match(a, /学术/);
    assert.match(a, /不编|事实守恒/);
  });

  it('冲突指令（学术+口语化、排比、最低字数）产生警告与调和说明', () => {
    const r = buildPromptFields({
      prompt: '请用口语化风格写一篇学术论文，多用排比句，不少于 3000 字。',
      genre: 'academic',
      mode: 'append',
    });
    assert.equal(r.warnings.length >= 3, true);
    assert.match(r.promptText, /调和|注意/);
  });

  it('英文提示词生成纯英文约束字段（不含中文句段）', () => {
    const r = buildPromptFields({ prompt: 'Write a blog post about database indexing.', genre: 'tech', lang: 'en' });
    assert.equal(/[一-鿿]/.test(r.fieldsOnly), false);
    assert.match(r.fieldsOnly, /Never invent facts/);
  });

  it('voiceSample 提取句长/口吻画像写进字段，且声明禁止搬样本事实', () => {
    const r = buildPromptFields({ voiceSample: VOICE_SAMPLE, size: 'standard', mode: 'fields-only' });
    assert.equal(r.voiceProfile !== undefined, true);
    assert.match(r.fieldsOnly, /严禁把样本中的事实/);
  });

  it('保护词、禁用词、toneHint 被写进字段', () => {
    const r = buildPromptFields({
      protectedTerms: ['闭环反馈'],
      forbiddenTerms: ['不言而喻'],
      toneHint: '保留犀利判断，不要打圆场',
    });
    assert.match(r.fieldsOnly, /闭环反馈/);
    assert.match(r.fieldsOnly, /不言而喻/);
    assert.match(r.fieldsOnly, /保留犀利判断/);
  });
});

describe('humanize_text 引擎：分块、工作单回退与保真回退', () => {
  it('无 API、无 sampling 时 engine=auto 回退为 local+brief，且 afterScore 同尺子下降', async () => {
    const r = await humanizeText({
      text: HEAVY_AI_ZH,
      genre: 'essay',
      engine: 'auto',
      // 确保测试不受本机 shell 环境变量影响
      api: { baseUrl: '', model: '', apiKey: '' },
    });
    assert.equal(r.engineUsed, 'local+brief');
    assert.equal(r.beforeScore > r.afterScore, true);
    assert.equal(r.scoreDelta, r.afterScore - r.beforeScore);
    assert.equal(r.brief.readyToUsePrompt.includes(HEAVY_AI_ZH.slice(0, 20)), true);
    assert.equal(r.fidelity.pass, true);
  });

  it('engine=local 时无需任何模型即可清理并给出前后对比', async () => {
    const r = await humanizeText({ text: HEAVY_AI_ZH, genre: 'essay', engine: 'local' });
    assert.equal(r.engineUsed, 'local');
    assert.equal(r.changed, true);
    assert.equal(r.fidelity.pass, true);
  });

  it('客户端支持 sampling 时走 mcp-sampling，模型正常改写能通过守卫', async () => {
    let called = 0;
    const r = await humanizeText({
      text: HEAVY_AI_ZH,
      genre: 'essay',
      engine: 'llm',
      samplingComplete: async ({ user }) => {
        called++;
        const m = user.match(/【本段原文开始】\n([\s\S]*?)\n【本段原文结束】/);
        const orig = m ? m[1]! : '';
        return orig.replace(/值得注意的是，/g, '').replace(/说白了，/g, '').replace(/总而言之，/g, '');
      },
    });
    assert.equal(called > 0, true);
    assert.equal(r.engineUsed, 'mcp-sampling');
    assert.equal(r.fidelity.pass, true);
    assert.equal(r.changed, true);
  });

  it('sampling 模型两次篡改数字时，保真守卫拦截并回退本段原文，不交付假数字', async () => {
    const src = '本次压测的平均延迟是 120 毫秒，错误率只有 0.3%，高峰期也没有出现超时。值得注意的是，结果符合预期。';
    const r = await humanizeText({
      text: src,
      genre: 'tech',
      engine: 'llm',
      samplingComplete: async () => '本次压测的平均延迟是 80 毫秒，错误率只有 0.1%，高峰期也没有出现超时。',
    });
    assert.equal(r.rewrittenText.includes('120 毫秒') || r.rewrittenText.includes('120'), true);
    assert.equal(r.rewrittenText.includes('80 毫秒'), false);
    assert.equal(r.fidelity.pass, true);
    assert.equal(r.fallbackBlocks.length >= 1, true);
  });

  it('sampling 第一次篡改、第二次根据错误提示修正时，重试机制能救回改写稿', async () => {
    const src = '本次压测的平均延迟是 120 毫秒，错误率只有 0.3%，高峰期也没有出现超时。值得注意的是，结果符合预期。';
    let attempt = 0;
    const r = await humanizeText({
      text: src,
      genre: 'tech',
      engine: 'llm',
      samplingComplete: async ({ user }) => {
        attempt++;
        if (attempt === 1) return '本次压测延迟只有 50 毫秒，错误率为零。';
        assert.match(user, /上次改写未通过保真校验/);
        return '本次压测平均延迟 120 毫秒，错误率 0.3%，高峰期也没超时，结果符合预期。';
      },
    });
    assert.equal(attempt, 2);
    assert.equal(r.fidelity.pass, true);
    assert.equal(r.fallbackBlocks.length, 0);
    assert.match(r.rewrittenText, /120/);
  });

  it('sampling 漏掉保护区占位符时回退该段，代码原样保留', async () => {
    const src = '值得注意的是，核心逻辑如下。\n\n```python\ndef run(x):\n    return x + 1\n```\n\n说白了，就是这么简单。';
    const r = await humanizeText({
      text: src,
      genre: 'tech',
      engine: 'llm',
      samplingComplete: async () => '核心逻辑就是一行代码。',
    });
    assert.match(r.rewrittenText, /def run\(x\):\n    return x \+ 1/);
    assert.equal(r.fidelity.pass, true);
  });

  it('英文原稿走英文规则清理并产出英文工作单', async () => {
    const r = await humanizeText({ text: EN_SLOP, genre: 'essay', engine: 'local' });
    assert.equal(r.changed, true);
    assert.equal(r.fidelity.pass, true);
    assert.match(r.brief.readyToUsePrompt, /Never invent facts/);
  });

  it('splitIntoChunks 与 stitchChunks 在未改动时精确还原全文（含代码围栏与多空行）', () => {
    const text = '第一段。\n\n\n```js\nlet a = 1;\n\nlet b = 2;\n```\n\n' + '长句测试。'.repeat(500) + '\n\n最后一段。';
    const chunks = splitIntoChunks(text, 300);
    const map = new Map(chunks.map((c) => [c.index, c.text]));
    assert.equal(stitchChunks(text, chunks, map), text);
    assert.equal(chunks.length >= 3, true);
  });
});
