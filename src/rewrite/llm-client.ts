/**
 * OpenAI 兼容 API 客户端（纯 fetch 实现，无额外 HTTP 依赖）。
 *
 * 环境变量约定（必须显式配置）：
 *  - DESLOP_LLM_BASE_URL：例如 https://api.openai.com/v1 或本地网关地址
 *  - DESLOP_LLM_API_KEY：API 密钥（本地无鉴权网关可留空或用 "none"）
 *  - DESLOP_LLM_MODEL：模型 id
 *  - DESLOP_LLM_TIMEOUT_MS：单次请求超时毫秒（默认 60000）
 *
 * 注意：DSH 等宿主以 stdio 拉起 MCP 时会剥离名字含 KEY/TOKEN/SECRET 的父进程环境变量。
 * 所以「MCP 配置里的 env 字段」或工具入参显式传 api 才会可靠读到；本模块绝不自动去读其它项目的密钥文件。
 */

export interface ApiLlmConfig {
  baseUrl: string;
  apiKey?: string;
  model: string;
  timeoutMs?: number;
}

export function resolveApiConfigFromEnv(
  explicit?: Partial<ApiLlmConfig> & { baseUrl?: string; model?: string },
  env: Record<string, string | undefined> = process.env,
): ApiLlmConfig | null {
  const baseUrl = (explicit?.baseUrl ?? env.DESLOP_LLM_BASE_URL ?? '').trim();
  const model = (explicit?.model ?? env.DESLOP_LLM_MODEL ?? '').trim();
  const apiKey = (explicit?.apiKey ?? env.DESLOP_LLM_API_KEY ?? '').trim();

  if (!baseUrl || !model) return null;
  // 若给了 baseUrl 和 model 但没给 key：允许指向本地免鉴权网关（如 http://127.0.0.1:*），公网地址必须给 key
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(baseUrl);
  if (!apiKey && !isLocal) return null;

  const timeoutMs = Number(explicit?.timeoutMs ?? env.DESLOP_LLM_TIMEOUT_MS ?? 60000);
  return {
    baseUrl,
    apiKey: apiKey || undefined,
    model,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 1000 ? timeoutMs : 60000,
  };
}

export interface ChatCompletionParams {
  system: string;
  user: string;
  temperature?: number;
  maxTokens?: number;
}

export async function callOpenAiCompatible(
  cfg: ApiLlmConfig,
  params: ChatCompletionParams,
): Promise<string> {
  const url = cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs ?? 60000);
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cfg.apiKey && cfg.apiKey !== 'none') headers['Authorization'] = `Bearer ${cfg.apiKey}`;

    const body: Record<string, unknown> = {
      model: cfg.model,
      messages: [
        { role: 'system', content: params.system },
        { role: 'user', content: params.user },
      ],
      temperature: params.temperature ?? 0.3,
    };
    if (params.maxTokens) body.max_tokens = params.maxTokens;

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      const errText = (await res.text()).slice(0, 300);
      throw new Error(`LLM 接口返回 HTTP ${res.status}：${errText}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null }; finish_reason?: string }>;
    };
    const content = data.choices?.[0]?.message?.content;
    const finish = data.choices?.[0]?.finish_reason;
    if (typeof content !== 'string' || content.trim().length === 0) {
      throw new Error('LLM 返回了空内容（content 为空）');
    }
    if (finish === 'length') {
      throw new Error('LLM 输出达到 max_tokens 被截断（finish_reason=length），为避免半篇文章回退处理');
    }
    return content;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 去除模型有时仍会加上的「改写稿如下：」外层包装或整篇代码围栏包裹。
 * 只剥最外层确定无疑的包装，绝不动正文。
 */
export function unwrapModelOutput(raw: string): string {
  let s = raw.trim();
  // 整篇被 ```markdown ... ``` 包起来，而原文内部没有嵌套顶层代码围栏冲突时剥离
  const fence = s.match(/^```(?:markdown|md|text)?\s*\n([\s\S]*)\n```$/);
  if (fence) {
    const inner = fence[1]!;
    // 若内部本身含 ``` 代码围栏，不剥，避免破坏代码块
    const innerFences = (inner.match(/```/g) ?? []).length;
    if (innerFences === 0 || innerFences % 2 === 0) {
      // 只有外层围栏才是包住整篇的：内部若有偶数个 fence 说明有完整代码块，外层剥离依然安全
      s = inner.trim();
    }
  }
  s = s.replace(/^(?:以下是|下面是)(?:修改后|改写后|润色后|去 AI 味后)?(?:的)?(?:正文|文章|文本|版本|稿件)[：:]\s*\n+/i, '');
  // 防御：模型把拼在 user prompt 里的契约字段原样抄回正文开头时，若存在分隔线且分隔线后有正文，剥掉契约部分
  if (/^##\s*(?:De-slop writing and editing contract|去\s*AI\s*味)/i.test(s)) {
    const sepIdx = s.search(/\n---+\s*\n/);
    if (sepIdx !== -1) {
      const after = s.slice(sepIdx).replace(/^\n---+\s*\n/, '').replace(/^【(?:待编辑)?(?:草稿|原稿|本段原文)?开始】\s*/, '').trim();
      if (after.length >= 20) s = after;
    }
  }
  s = s.replace(/^(?:【(?:待编辑)?(?:草稿|原稿|本段原文)开始】|\[Draft start\])\s*/, '');
  s = s.replace(/\s*(?:【(?:待编辑)?(?:草稿|原稿|本段原文)结束】|\[Draft end\])$/, '');
  return s.trim();
}
