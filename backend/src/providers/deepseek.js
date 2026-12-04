// DeepSeek's own API (api.deepseek.com), which speaks the Chat Completions protocol. The base
// URL is fixed and a key is always needed.
import { createOpenAiCompatibleAdapter } from "./openAiCompatible.js";

const DEEPSEEK_BASE_URL = "https://api.deepseek.com";

export const deepseek = createOpenAiCompatibleAdapter({
  label: "DeepSeek",
  baseUrlOf: () => DEEPSEEK_BASE_URL,
  isKeyRequired: () => true,
  asksForUsage: () => true,
});
