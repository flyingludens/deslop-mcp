import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const OUT_DIR = path.join(HERE, 'out');
fs.mkdirSync(OUT_DIR, { recursive: true });

export const GATEWAY = process.env.DESLOP_EVAL_BASE_URL || 'http://127.0.0.1:3425/v1';
export const API_KEY = process.env.DESLOP_EVAL_API_KEY || 'magpie';
export const WRITER_MODEL = process.env.DESLOP_EVAL_WRITER || 'auto/glm-5.3-flash';
export const JUDGE_MODELS = (process.env.DESLOP_EVAL_JUDGES || 'auto/kimi-k3.2-flash,auto/deepseek-v4.1-flash').split(',');

export function readJson(p, fallback = null) {
  if (!fs.existsSync(p)) return fallback;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

export function writeJson(p, data) {
  const tmp = `${p}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, p);
}

export function loadTasks() {
  return JSON.parse(fs.readFileSync(path.join(HERE, 'tasks.json'), 'utf8'));
}

export async function chat({ model, system, user, temperature = 0.3, maxTokens = 4096, timeoutMs = 180000, jsonMode = false }) {
  const url = GATEWAY.replace(/\/+$/, '') + '/chat/completions';
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const body = {
        model,
        messages: [
          ...(system ? [{ role: 'system', content: system }] : []),
          { role: 'user', content: user },
        ],
        temperature,
        max_tokens: maxTokens,
      };
      if (jsonMode) body.response_format = { type: 'json_object' };
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
      }
      const data = await res.json();
      const choice = data.choices?.[0];
      const content = choice?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new Error(`空输出 finish_reason=${choice?.finish_reason}`);
      }
      if (choice.finish_reason === 'length') {
        // 思考型模型可能把 max_tokens 吃光；下一轮加倍 maxTokens 重试
        maxTokens = Math.min(maxTokens * 2, 16000);
        throw new Error('finish_reason=length（已提高 maxTokens 准备重试）');
      }
      return content;
    } catch (err) {
      clearTimeout(timer);
      if (attempt === 2) throw err;
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
    }
  }
  throw new Error('unreachable');
}

/** 简单并发池，保持结果顺序与输入一致 */
export async function mapPool(items, concurrency, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}
