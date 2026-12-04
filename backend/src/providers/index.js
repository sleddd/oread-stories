// The provider registry. Each adapter exposes:
//   stream(config, request)  async generator yielding {text} chunks and finally {usage}
//   listModels(config)       resolves to [{id, label}]
// request = {model, system, messages: [{role: "user" | "assistant", content}], maxTokens,
//            temperature, cache, signal}
// `cache` is a hint: Anthropic and Bedrock mark the system prompt and earlier history for prompt
// caching; the others cache stable prefixes on their own or ignore it.
import { anthropic } from "./anthropic.js";
import { openai } from "./openai.js";
import { kimi } from "./kimi.js";
import { deepseek } from "./deepseek.js";
import { gemini } from "./gemini.js";
import { bedrock } from "./bedrock.js";
import { featherless } from "./featherless.js";

export const PROVIDERS = {
  anthropic,
  openai,
  kimi,
  deepseek,
  gemini,
  bedrock,
  featherless,
};
