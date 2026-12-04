// AWS Bedrock adapter using the Converse API. Authenticates with a Bedrock API key or a signed
// (SigV4) access key pair. Only the model families in bedrockModelFamilies.js are listed or used.
import { awsEvents } from "./awsEvents.js";
import { signAws } from "./signAws.js";
import { normalizeMessages } from "./normalizeMessages.js";
import { hasTemperature, providerFetch, throwResponseError } from "./providerHttp.js";
import { SUPPORTED_FAMILY_NAMES, isSupportedBedrockModel } from "./bedrockModelFamilies.js";

const DEFAULT_REGION = "us-east-1";
const SIGNING_SERVICE = "bedrock";
const MAX_LIST_RESULTS = 1000;

// Control-plane calls go to bedrock.<region>, inference to bedrock-runtime.<region>;
// both sign with service name "bedrock".
function endpointUrl(region, isRuntime, path) {
  let hostPrefix = "bedrock";
  if (isRuntime) {
    hostPrefix = "bedrock-runtime";
  }
  return `https://${hostPrefix}.${region}.amazonaws.com${path}`;
}

function baseHeaders(isRuntime) {
  let accept = "application/json";
  if (isRuntime) {
    accept = "application/vnd.amazon.eventstream";
  }
  return { "content-type": "application/json", accept };
}

function authorizedHeaders(config, { method, url, headers, body, region }) {
  if (config.apiKey) {
    return { ...headers, authorization: `Bearer ${config.apiKey}` };
  }
  if (config.accessKeyId && config.secretAccessKey) {
    return signAws({
      method,
      url,
      headers,
      body,
      service: SIGNING_SERVICE,
      region,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      sessionToken: config.sessionToken,
    });
  }
  throw new Error(
    "AWS credentials are not set. Add an access key pair or a Bedrock API key in Settings.",
  );
}

async function bedrockRequest(
  config,
  { runtime = false, path, method = "GET", body = "", signal },
) {
  const region = config.region || DEFAULT_REGION;
  const url = endpointUrl(region, runtime, path);
  const headers = authorizedHeaders(config, {
    method,
    url,
    headers: baseHeaders(runtime),
    body,
    region,
  });
  let requestBody = body;
  if (method === "GET") {
    requestBody = undefined;
  }
  const response = await providerFetch(config, url, { method, headers, body: requestBody, signal });
  if (!response.ok) {
    await throwResponseError(response, "Bedrock");
  }
  return response;
}

const CACHE_POINT = { cachePoint: { type: "default" } };
// Bedrock rejects cache points on models without prompt caching, so only these get them.
const CACHING_MODEL_PATTERN = /anthropic\.claude|amazon\.nova/;
const NON_CACHING_CLAUDE_PATTERN = /claude-(v2|instant|3-(haiku|sonnet|opus)|3-5-sonnet)/;

function supportsCachePoints(modelId) {
  const isCachingFamily = CACHING_MODEL_PATTERN.test(modelId);
  return isCachingFamily && !NON_CACHING_CLAUDE_PATTERN.test(modelId);
}

// With a cache hint, a cache point follows the system prompt and the history before the newest
// message.
function withCachePoints(system, messages) {
  const historyEnd = messages.length - 2;
  const cachedMessages = messages.map((message, index) => {
    if (index !== historyEnd) {
      return message;
    }
    return { role: message.role, content: [...message.content, CACHE_POINT] };
  });
  return { system: [...system, CACHE_POINT], messages: cachedMessages };
}

export function converseBody(request) {
  const inferenceConfig = { maxTokens: request.maxTokens };
  if (hasTemperature(request.temperature)) {
    inferenceConfig.temperature = Number(request.temperature);
  }
  let messages = normalizeMessages(request.messages).map((message) => ({
    role: message.role,
    content: [{ text: message.content }],
  }));
  let system = [{ text: request.system }];
  if (request.cache && supportsCachePoints(request.model)) {
    ({ system, messages } = withCachePoints(system, messages));
  }
  return JSON.stringify({ system, messages, inferenceConfig });
}

function throwIfException(event) {
  if (event.headers[":message-type"] !== "exception") {
    return;
  }
  const message = event.payload.message || event.payload.Message || "";
  throw new Error(`Bedrock ${event.headers[":exception-type"]}: ${message}`);
}

// Applies one stream event: returns text to yield (if any) and records usage as it arrives.
function handleStreamEvent(event, usage) {
  const eventType = event.headers[":event-type"];
  const payload = event.payload;
  if (eventType === "contentBlockDelta" && payload.delta?.text) {
    return payload.delta.text;
  }
  if (eventType === "messageStop") {
    usage.stop = payload.stopReason;
  } else if (eventType === "metadata" && payload.usage) {
    usage.input = payload.usage.inputTokens;
    usage.output = payload.usage.outputTokens;
  }
  return null;
}

async function* stream(config, request) {
  if (!request.model) {
    throw new Error("Pick a Bedrock model ID in Settings.");
  }
  if (!isSupportedBedrockModel(request.model)) {
    throw new Error(
      `"${request.model}" isn't a model Oread uses on Bedrock. In Settings, pick a ` +
        `${SUPPORTED_FAMILY_NAMES} model.`,
    );
  }
  const response = await bedrockRequest(config, {
    runtime: true,
    method: "POST",
    body: converseBody(request),
    signal: request.signal,
    path: `/model/${encodeURIComponent(request.model)}/converse-stream`,
  });
  const usage = {};
  for await (const event of awsEvents(response.body)) {
    throwIfException(event);
    const text = handleStreamEvent(event, usage);
    if (text) {
      yield { text };
    }
  }
  yield { usage };
}

async function listInferenceProfiles(config) {
  const response = await bedrockRequest(config, {
    path: `/inference-profiles?maxResults=${MAX_LIST_RESULTS}`,
  });
  const profiles = (await response.json()).inferenceProfileSummaries || [];
  return profiles.map((profile) => {
    const name = profile.inferenceProfileName || profile.inferenceProfileId;
    return { id: profile.inferenceProfileId, label: `${name} (profile)` };
  });
}

function supportsOnDemand(model) {
  const inferenceTypes = model.inferenceTypesSupported || [];
  return inferenceTypes.includes("ON_DEMAND");
}

async function listFoundationModels(config) {
  const response = await bedrockRequest(config, {
    path: "/foundation-models?byOutputModality=TEXT",
  });
  const models = (await response.json()).modelSummaries || [];
  const onDemandModels = models.filter(supportsOnDemand);
  return onDemandModels.map((model) => ({
    id: model.modelId,
    label: `${model.providerName} ${model.modelName}`,
  }));
}

// Lists inference profiles and on-demand models of the supported families. Either source may
// fail (e.g. missing permissions); only fail overall when nothing could be listed.
async function listModels(config) {
  const found = [];
  const errors = [];
  for (const listSource of [listInferenceProfiles, listFoundationModels]) {
    try {
      found.push(...(await listSource(config)));
    } catch (error) {
      errors.push(error);
    }
  }
  if (!found.length && errors.length) {
    throw errors[0];
  }
  return found.filter((model) => isSupportedBedrockModel(model.id));
}

export const bedrock = { stream, listModels };
