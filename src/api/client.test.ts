import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiChannel } from '@/api/settings';
import { buildRequestBody, fetchModels } from './client';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('model-list transport audit (mock requests only)', () => {
  function setup() {
    vi.stubGlobal('window', { SillyTavern: { getContext: () => ({ getRequestHeaders: () => ({ 'X-CSRF-Token': 'mock-csrf' }) }) } });
    const fetch = vi.fn(async (_url: string, _options: RequestInit) => new Response(JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }] })));
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }
  it.each([
    ['https://example.invalid', 'https://example.invalid/v1'],
    [' https://example.invalid/v1/ ', 'https://example.invalid/v1'],
    ['https://example.invalid/v1/chat/completions', 'https://example.invalid/v1'],
    ['https://example.invalid/api/v1', 'https://example.invalid/api/v1'],
    ['https://example.invalid/v2/coding', 'https://example.invalid/v2/coding'],
  ])('forwards %s with only status routing and the supplied key', async (url, expected) => {
    const fetch = setup();
    expect(await fetchModels({ url, key: 'dummy:key#not-real' })).toEqual(['model-a', 'model-b']);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0][0]).toBe('/api/ping');
    expect(fetch.mock.calls[0][1].body).toBe('{}');
    const [endpoint, options] = fetch.mock.calls[1];
    expect(endpoint).toBe('/api/backends/chat-completions/status');
    expect(options.headers).toEqual({ 'X-CSRF-Token': 'mock-csrf', 'Content-Type': 'application/json' });
    expect(JSON.parse(options.body as string)).toEqual({ chat_completion_source: 'openai', reverse_proxy: expected, proxy_password: 'dummy:key#not-real' });
  });
  it('stops at the shared backend when ping hangs, without sending the key upstream', async () => {
    vi.useFakeTimers(); setup();
    const fetch = vi.fn((_url: string, options: RequestInit) => new Promise((_resolve, reject) => {
      options.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    vi.stubGlobal('fetch', fetch);
    const result = fetchModels({ url: 'https://example.invalid/v1', key: 'dummy', timeoutSec: 180 });
    const failure = expect(result).rejects.toThrow('连接酒馆后端 /api/ping超时(>8秒)');
    await vi.advanceTimersByTimeAsync(8000); await failure;
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('does not retry a proxy error response even when HTTP is 200', async () => {
    const fetch = setup();
    fetch.mockResolvedValue(new Response(JSON.stringify({ error: true, data: { data: [] } })));
    await expect(fetchModels({ url: 'https://example.invalid/v1', key: 'dummy' })).rejects.toThrow('代理报告失败');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('distinguishes a healthy ST server from a stalled status proxy and caps only model listing at 30s', async () => {
    vi.useFakeTimers(); const fetch = setup();
    fetch.mockImplementation((_url, options) => new Promise((_resolve, reject) => {
      options.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    const progress = vi.fn();
    const failure = expect(fetchModels({ url: 'https://example.invalid/v1', key: 'dummy', timeoutSec: 180 }, progress)).rejects.toThrow('酒馆后端连接检查通过；等待模型列表代理 /status 响应。模型列表代理请求超时(>30秒)');
    await vi.advanceTimersByTimeAsync(30000); await failure;
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(progress).toHaveBeenCalledTimes(2);
  });
  it('reports body-reading timeout separately after headers arrive', async () => {
    vi.useFakeTimers(); const fetch = setup();
    fetch.mockImplementation(async (_url, options) => ({ ok: true, status: 200, json: () => new Promise((_resolve, reject) => {
      options.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }) } as Response));
    const failure = expect(fetchModels({ url: 'https://example.invalid/v1', key: 'dummy' })).rejects.toThrow('读取响应内容。模型列表代理请求超时');
    await vi.advanceTimersByTimeAsync(30000); await failure;
  });
  it('stops on local authentication failure without any status call', async () => {
    const fetch = setup(); fetch.mockReset(); fetch.mockResolvedValue(new Response(null, { status: 403 }));
    await expect(fetchModels({ url: 'https://example.invalid/v1', key: 'dummy' })).rejects.toThrow('酒馆登录/请求校验失败');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('continues on old hosts without ping and rejects an HTML response explicitly', async () => {
    const fetch = setup(); fetch.mockReset();
    fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    fetch.mockResolvedValueOnce(new Response('<html>login</html>'));
    await expect(fetchModels({ url: 'https://example.invalid/v1', key: 'dummy' })).rejects.toThrow('未返回有效 JSON');
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

const channel: ApiChannel = {
  id: 'ch1',
  name: '测试渠道',
  url: 'https://api.example.com',
  key: 'k',
  model: 'm',
  temperature: 1,
  maxTokens: 1024,
  timeoutSec: 60,
  stream: false,
  prefill: true,
  excludeParams: [],
  reasoningEffort: '',
};

describe('buildRequestBody:思考强度与两条源分支', () => {
  const msgs = [{ role: 'user' as const, content: 'hi' }];
  const build = (over: Partial<ApiChannel> = {}) =>
    buildRequestBody({ ...channel, ...over }, msgs, 'https://api.example.com/v1', false);

  it('未设思考强度 → 走 openai 源,请求体与加功能前逐字节一致', () => {
    expect(build()).toEqual({
      chat_completion_source: 'openai',
      reverse_proxy: 'https://api.example.com/v1',
      proxy_password: 'k',
      model: 'm',
      messages: msgs,
      temperature: 1,
      max_tokens: 1024,
      stream: false,
      presence_penalty: 0,
      frequency_penalty: 0,
    });
  });

  it('设了思考强度 → 切 custom 源,并经 custom_include_body 透传', () => {
    const body = build({ reasoningEffort: 'high' });
    expect(body.chat_completion_source).toBe('custom');
    expect(body.custom_url).toBe('https://api.example.com/v1');
    // 顶层不发 reasoning_effort:openai/custom 源都卡模型名白名单,
    // 模型名恰好命中时会覆盖掉我们真正想发的值
    expect(body.reasoning_effort).toBeUndefined();
    expect(JSON.parse(body.custom_include_body as string)).toEqual({ reasoning_effort: 'high' });
  });

  it('custom 源必须靠 header 带 key:proxy_password 在该源下不被读取', () => {
    const body = build({ reasoningEffort: 'high' });
    expect(body.proxy_password).toBeUndefined();
    expect(JSON.parse(body.custom_include_headers as string)).toEqual({
      Authorization: 'Bearer k',
    });
  });

  it('key 含 YAML 元字符时仍能安全注入(靠 JSON.stringify 转义)', () => {
    // 手拼 YAML 会在这类 key 上解析失败;而 ST 的 mergeObjectWithYaml 是静默忽略,
    // header 注入失败 → 退回读 ST 自己的 Custom 密钥 → 可能把别家的 key 发到本端点。
    const nasty = 'sk-a:b#c{d}e*f "g"';
    const body = build({ reasoningEffort: 'high', key: nasty });
    expect(JSON.parse(body.custom_include_headers as string).Authorization).toBe(`Bearer ${nasty}`);
  });

  it('空白字符串视同未设(不误切 custom 源)', () => {
    expect(build({ reasoningEffort: '   ' }).chat_completion_source).toBe('openai');
  });

  it('取值不做白名单:非常规值原样透传', () => {
    const body = build({ reasoningEffort: '我自己的档位' });
    expect(JSON.parse(body.custom_include_body as string).reasoning_effort).toBe('我自己的档位');
  });

  it('excludeParams 在两条分支下都照常生效', () => {
    expect(build({ excludeParams: ['temperature'] }).temperature).toBeUndefined();
    expect(
      build({ excludeParams: ['temperature'], reasoningEffort: 'high' }).temperature,
    ).toBeUndefined();
  });
});
