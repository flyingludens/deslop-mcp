import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { HEAVY_AI_ZH, TECH_DOC_WITH_PROTECTED, VOICE_SAMPLE } from './fixtures/samples.js';

describe('MCP stdio 协议端到端：真实子进程 dist/index.js', () => {
  let client: Client;

  before(async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['dist/index.js'],
      // 剥离 DESLOP_LLM_* 环境变量，确保测试走 local / brief 路径而非外部网络
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: process.env.HOME ?? '/tmp',
      },
    });
    client = new Client({ name: 'deslop-test-client', version: '1.0.0' }, { capabilities: {} });
    await client.connect(transport);
  });

  after(async () => {
    await client?.close();
  });

  it('server instructions 非空且点明分数不是概率', () => {
    const ins = client.getInstructions() ?? '';
    assert.match(ins, /不是 AI 概率|不是概率/);
    assert.equal(ins.length < 32768, true);
  });

  it('listTools 返回 4 个核心工具且 inputSchema 齐全', async () => {
    const res = await client.listTools();
    const names = res.tools.map((t) => t.name).sort();
    assert.deepEqual(names, ['analyze_ai_tone', 'enhance_prompt', 'humanize_text', 'verify_rewrite']);
    for (const t of res.tools) {
      assert.equal(t.inputSchema.type, 'object');
      assert.equal(typeof t.description === 'string' && t.description.length > 10, true);
    }
  });

  it('callTool humanize_text：无模型通道时返回 local+brief，正文可读且含工作单', async () => {
    const r = await client.callTool({
      name: 'humanize_text',
      arguments: { text: TECH_DOC_WITH_PROTECTED, genre: 'tech', engine: 'auto' },
    });
    assert.notEqual(r.isError, true);
    assert.equal(Array.isArray(r.content), true);
    const sc = r.structuredContent as Record<string, unknown>;
    assert.equal(sc.ok, true);
    assert.equal(sc.engineUsed, 'local+brief');
    const brief = sc.brief as { readyToUsePrompt: string };
    assert.equal(brief.readyToUsePrompt.length > 200, true);
    assert.match(String(sc.rewrittenText), /闭环反馈/);
  });

  it('callTool humanize_text：engine=guided 返回工作单供宿主执行', async () => {
    const r = await client.callTool({
      name: 'humanize_text',
      arguments: { text: HEAVY_AI_ZH, genre: 'essay', engine: 'guided', intensity: 'deep' },
    });
    assert.notEqual(r.isError, true);
    const sc = r.structuredContent as Record<string, unknown>;
    assert.equal(sc.engineUsed, 'local+brief');
    assert.match(String(sc.nextStepForAgent), /verify_rewrite/);
  });

  it('callTool analyze_ai_tone：markdown 报告与结构化分数同时返回', async () => {
    const r = await client.callTool({
      name: 'analyze_ai_tone',
      arguments: { text: HEAVY_AI_ZH, genre: 'essay', includeSemanticChecklist: false },
    });
    assert.notEqual(r.isError, true);
    const sc = r.structuredContent as Record<string, unknown>;
    assert.equal(typeof sc.aiToneScore, 'number');
    assert.equal(sc.aiToneScore as number > 30, true);
    assert.match(String(r.content[0] && 'text' in r.content[0] ? r.content[0].text : ''), /AI 写作特征分析与润色报告/);
  });

  it('callTool enhance_prompt：merge 模式返回融合提示词并报告冲突', async () => {
    const r = await client.callTool({
      name: 'enhance_prompt',
      arguments: {
        prompt: '写一篇口语化的学术论文，不少于5000字。',
        genre: 'academic',
        mode: 'merge',
        size: 'standard',
        voiceSample: VOICE_SAMPLE,
      },
    });
    assert.notEqual(r.isError, true);
    const sc = r.structuredContent as Record<string, unknown>;
    assert.equal(sc.ok, true);
    assert.equal((sc.warnings as unknown[]).length >= 2, true);
    assert.match(String(sc.promptText), /不少于5000字|3000/);
  });

  it('callTool verify_rewrite：篡改数字时 ok=false，保留原样时 ok=true', async () => {
    const orig = '项目计划在下个月 15 号前完成，预算不超过 50 万元，目前还有 3 个模块没测完。';
    const bad = '项目已经全部完成，预算 30 万元就够了。';
    const rBad = await client.callTool({
      name: 'verify_rewrite',
      arguments: { originalText: orig, rewrittenText: bad, genre: 'business' },
    });
    const scBad = rBad.structuredContent as Record<string, unknown>;
    assert.equal(scBad.ok, false);
    assert.equal(typeof (rBad.content[0] as { text: string }).text, 'string');
    assert.match(String((rBad.content[0] as { text: string }).text), /保真验收未通过/);

    const rSame = await client.callTool({
      name: 'verify_rewrite',
      arguments: { originalText: orig, rewrittenText: orig, genre: 'business' },
    });
    assert.equal((rSame.structuredContent as Record<string, unknown>).ok, true);
  });

  it('非法入参（缺必填 text）返回 isError=true 的人话提示，不崩溃', async () => {
    const r = await client.callTool({ name: 'analyze_ai_tone', arguments: {} });
    assert.equal(r.isError, true);
    const text = (r.content[0] as { text: string }).text;
    assert.equal(text.includes('[object Object]'), false);
    assert.match(text, /text/);

    const r2 = await client.callTool({ name: 'analyze_ai_tone', arguments: { text: '测试', genre: 'not-a-genre' } });
    assert.equal(r2.isError, true);
  });

  it('prompts 与 resources 可列出、可读取', async () => {
    const lp = await client.listPrompts();
    assert.deepEqual(lp.prompts.map((p) => p.name).sort(), ['analyze_tone', 'deslop_prompt', 'humanize']);

    for (const name of ['humanize', 'analyze_tone', 'deslop_prompt']) {
      const gp = await client.getPrompt({ name, arguments: { text: '示例文本', prompt: '示例提示词' } });
      assert.equal(gp.messages.length >= 1, true);
    }

    const lr = await client.listResources();
    assert.deepEqual(lr.resources.map((r) => r.uri).sort(), ['deslop://methodology', 'deslop://rules']);

    const rulesRes = await client.readResource({ uri: 'deslop://rules' });
    const first = rulesRes.contents[0];
    assert.equal(first && 'text' in first, true);
    const parsed = JSON.parse((first as { text: string }).text) as { rules: Array<{ tier: string }> };
    assert.equal(parsed.rules.some((r) => r.tier === 'X'), true);
    assert.equal(parsed.rules.some((r) => r.tier === 'A'), true);

    const mRes = await client.readResource({ uri: 'deslop://methodology' });
    assert.match((mRes.contents[0] as { text: string }).text, /AI 写作特征指数/);
  });
});
