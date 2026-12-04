// Kimi (Moonshot AI's models) through Moonshot's own API, which speaks the Chat Completions
// protocol. Accounts are tied to one of two platforms, international (api.moonshot.ai) or
// mainland China (api.moonshot.cn), so the base URL can be changed. A key is always needed.
import { createOpenAiCompatibleAdapter } from "./openAiCompatible.js";
import { withoutTrailingSlashes } from "./providerHttp.js";

const DEFAULT_BASE_URL = "https://api.moonshot.ai/v1";

function baseUrlOf(config) {
  return withoutTrailingSlashes(config.baseUrl, DEFAULT_BASE_URL);
}

export const kimi = createOpenAiCompatibleAdapter({
  label: "Kimi",
  baseUrlOf,
  isKeyRequired: () => true,
});
