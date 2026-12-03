export interface ModelRequest {
  task: "player-action" | "rival-action" | "narration" | "background-tags" | "opening" | "npc-dialogue";
  instructions: string;
  context: object;
}

export interface GameModel {
  complete(input: ModelRequest): Promise<{ output: unknown; tokens: number }>;
}

export class ModelError extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function deepSeekModel(apiKey: string, model: string, fetcher: typeof fetch = fetch): GameModel {
  return {
    async complete({ instructions, context }) {
      const response = await fetcher("https://api.deepseek.com/chat/completions", {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          thinking: { type: "disabled" },
          response_format: { type: "json_object" },
          max_tokens: 600,
          messages: [
            { role: "system", content: instructions },
            { role: "user", content: JSON.stringify(context) },
          ],
        }),
        signal: AbortSignal.timeout(15_000),
      }).catch(() => {
        throw new ModelError("DeepSeek 暂时无法连接，可以重试。");
      });
      if (!response.ok) throw new ModelError(`DeepSeek 请求失败（HTTP ${response.status}），请检查本机配置后重试。`);
      const body: unknown = await response.json().catch(() => null);
      const choice: unknown = isObject(body) && Array.isArray(body.choices) ? body.choices[0] : null;
      const message = isObject(choice) ? choice.message : null;
      const content = isObject(message) && typeof message.content === "string" ? message.content : "";
      if (!content.trim()) throw new ModelError("DeepSeek 未返回可用内容，可以重试。");
      const usage = isObject(body) && isObject(body.usage) ? body.usage.total_tokens : 0;
      const tokens = typeof usage === "number" && Number.isFinite(usage) && usage >= 0 ? usage : 0;
      try {
        return { output: JSON.parse(content) as unknown, tokens };
      } catch {
        throw new ModelError("DeepSeek 返回的内容格式有误，可以重试。");
      }
    },
  };
}
