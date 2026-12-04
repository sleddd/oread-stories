// Which Bedrock models Oread offers. Bedrock's catalogue is wide, and most of it is either
// costly or weak at roleplay, so only the model families that tell stories well for their price
// are listed or used. A model ID typed by hand is checked too.
const SUPPORTED_VENDORS = ["anthropic", "deepseek", "mistral", "moonshot", "moonshotai", "openai"];

export const SUPPORTED_FAMILY_NAMES = "Claude, Kimi, DeepSeek, Mistral and OpenAI";

// An ARN ends in "/<model or profile ID>"; a plain ID is used as it is.
function withoutArnPrefix(modelId) {
  return modelId.slice(modelId.lastIndexOf("/") + 1);
}

// A model ID starts with its vendor ("anthropic.claude-…"); an inference profile ID puts a
// geography first ("us.anthropic.claude-…", "global.anthropic.claude-…").
export function isSupportedBedrockModel(modelId) {
  const idParts = withoutArnPrefix(String(modelId)).toLowerCase().split(".");
  const possibleVendors = idParts.slice(0, 2);
  return possibleVendors.some((part) => SUPPORTED_VENDORS.includes(part));
}
