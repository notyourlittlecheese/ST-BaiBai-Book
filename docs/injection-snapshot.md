# 读取柏宝书正文注入快照

在柏宝书的生成拦截器完成后同步读取。使用方自行安排执行顺序，柏宝书不会调用使用方。

```js
const snapshot = globalThis.BaiBaiBook?.getInjectionSnapshot?.();
if (snapshot?.enabled && snapshot.updatedAt) {
  const { history, state, anchors, timePrompt, generationId } = snapshot;
  const recall = snapshot.recallReady ? snapshot.recall : '';
}
```

接口在酒馆上下文和设置就绪后注册。每次读取都返回独立的普通对象，只包含以下字段。读取不会重新拼接、发请求或触发生成。

| 字段 | 含义 |
| --- | --- |
| version | 接口版本，当前为 1 |
| enabled | 当前聊天是否启用柏宝书，排除角色或没有聊天时为 false |
| chatId | 当前酒馆聊天 ID，无聊天时为空字符串 |
| generationId | 本页内递增的正文生成轮次，尚无轮次时为 null。刷新后重新计数 |
| updatedAt | 当前轮最近一次发布文本的 Unix 毫秒时间，尚未发布为 0 |
| history、state、anchors、timePrompt | 分别为历史摘要、结构化状态、重点提示、时间提示实际写入酒馆提示槽的文本，空槽为 '' |
| recall | 本轮向量召回写入的文本，未就绪时为 '' |
| recallReady | 本轮取得检索结果或命中有效缓存时为 true。检索完成但没有合格内容时可为 true 且 recall 为空。等待中、跳过、关闭或失败时为 false |

新正文生成开始后旧轮次失效。基础文本写入后即可读取，向量召回可能仍在等待。续写有独立轮次，quiet、impersonate 和仅预估提示长度的开始事件不创建正文轮次。不要循环等待 recallReady，它可能一直为 false。

快照表示柏宝书准备注入的文本，不包含酒馆后续裁剪、其他插件改写或最终发送状态。切换聊天或关闭柏宝书后接口返回空文本。使用方若自行缓存，请在聊天切换时清理，并在异步处理后核对 chatId 与 generationId。
