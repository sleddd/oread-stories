// Provider plumbing: transcript normalisation, SSE parsing and the AWS SigV4 signer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeMessages } from "../src/providers/normalizeMessages.js";
import { sseEvents } from "../src/providers/sseEvents.js";
import { signAws } from "../src/providers/signAws.js";
import { featherless } from "../src/providers/featherless.js";
import { kimi } from "../src/providers/kimi.js";
import { deepseek } from "../src/providers/deepseek.js";
import { bedrock } from "../src/providers/bedrock.js";
import { isSupportedBedrockModel } from "../src/providers/bedrockModelFamilies.js";
import { createModelService } from "../src/services/modelService.js";
import { createStopMarkerFilter } from "../src/providers/stopMarkers.js";
import {
  billionsInModelClass,
  isListedModelBigEnough,
} from "../src/providers/featherlessModelSize.js";

test("normalizeMessages merges repeated roles, drops empties and starts with the user", () => {
  const messages = [
    { role: "assistant", content: "Hi." },
    { role: "assistant", content: "Still here." },
    { role: "user", content: "  " },
    { role: "user", content: "Hello" },
    { role: "shift", content: "x" },
  ];
  assert.deepEqual(normalizeMessages(messages), [
    { role: "user", content: "(The scene begins.)" },
    { role: "assistant", content: "Hi.\n\nStill here." },
    { role: "user", content: "Hello" },
  ]);
});

test("sseEvents parses events split across chunks", async () => {
  const encoder = new TextEncoder();
  async function* body() {
    yield encoder.encode('event: delta\ndata: {"a"');
    yield encoder.encode(":1}\n\ndata: line1\ndata: line2\r\n\r\n");
  }
  const events = [];
  for await (const event of sseEvents(body())) {
    events.push(event);
  }
  assert.deepEqual(events, [
    { event: "delta", data: '{"a":1}' },
    { event: "message", data: "line1\nline2" },
  ]);
});

test("signAws matches the AWS SigV4 test suite (get-vanilla)", () => {
  const headers = signAws({
    method: "GET",
    url: "https://example.amazonaws.com/",
    service: "service",
    region: "us-east-1",
    accessKeyId: "AKIDEXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    now: new Date("2015-08-30T12:36:00Z"),
    payloadHeader: false,
  });
  const expectedAuthorization =
    "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, " +
    "SignedHeaders=host;x-amz-date, " +
    "Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31";
  assert.equal(headers.authorization, expectedAuthorization);
});

// A fetch that records each call and answers with `answerFor(url)`, passed in the config.
function fakeFetch(answerFor) {
  const calls = [];
  async function fetchFunction(url, options) {
    calls.push({ url, options });
    return answerFor(url);
  }
  return { calls, fetchFunction };
}

function jsonAnswer(body) {
  return new Response(JSON.stringify(body), { status: 200 });
}

const LARGE_MODEL_DETAILS = { parameter_size: 70e9, context_length: 32768 };

// Featherless answers a model's details first (the size check), then the reply as a stream.
function featherlessFake(streamBody, details = LARGE_MODEL_DETAILS) {
  return fakeFetch((url) => {
    if (url.endsWith("/chat/completions")) {
      return new Response(streamBody, { status: 200 });
    }
    return jsonAnswer(details);
  });
}

function chatCallIn(fake) {
  return fake.calls.find((call) => call.url.endsWith("/chat/completions"));
}

test("featherless streams from its own API, names the app and needs a key", async () => {
  const streamBody =
    'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n' +
    'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
  const fake = featherlessFake(streamBody);
  const config = { apiKey: "fl-key", fetchFunction: fake.fetchFunction };
  {
    const request = { model: "some/model", system: "Be Mara.", messages: [], maxTokens: 512 };
    const chunks = [];
    for await (const chunk of featherless.stream(config, request)) {
      chunks.push(chunk);
    }
    assert.deepEqual(chunks, [{ text: "Hello" }, { usage: { stop: "stop" } }]);
    const call = chatCallIn(fake);
    assert.equal(call.url, "https://api.featherless.ai/v1/chat/completions");
    assert.equal(call.options.headers.authorization, "Bearer fl-key");
    assert.equal(call.options.headers["X-Title"], "Oread");
    assert.match(call.options.headers["user-agent"], /^Oread\//);
    assert.equal(JSON.parse(call.options.body).max_tokens, 512);

    const withoutKey = featherless.stream({ fetchFunction: fake.fetchFunction }, request);
    await assert.rejects(withoutKey.next(), /Featherless API key is not set/);
  }
});

test("featherless lists the plan's chat models in one call, most-downloaded first", async () => {
  const fake = fakeFetch(() =>
    jsonAnswer({
      data: [
        {
          id: "popular/model",
          model_class: "qwen25-32b",
          context_length: 32768,
          available_on_current_plan: true,
        },
        {
          id: "locked/model",
          model_class: "llama31-70b",
          context_length: 32768,
          available_on_current_plan: false,
        },
        {
          id: "small/model",
          model_class: "llama31-8b",
          context_length: 32768,
          available_on_current_plan: true,
        },
        {
          id: "frontier/model",
          model_class: "kimi-k2",
          context_length: 131072,
          available_on_current_plan: true,
        },
      ],
    }),
  );
  {
    const models = await featherless.listModels({
      apiKey: "fl-key",
      fetchFunction: fake.fetchFunction,
    });
    assert.deepEqual(models, [
      { id: "popular/model", label: "popular/model (32B, 33k context)" },
      { id: "frontier/model", label: "frontier/model (131k context)" },
    ]);
    assert.equal(fake.calls.length, 1);
    const query = new URL(fake.calls[0].url).searchParams;
    assert.equal(query.get("available_on_current_plan"), "true");
    assert.equal(query.get("conversational"), "true");
    assert.equal(query.get("sort"), "-downloads");
    assert.equal(query.get("q"), null);

    await featherless.listModels(
      { apiKey: "fl-key", fetchFunction: fake.fetchFunction },
      { search: "hermes" },
    );
    const searchQuery = new URL(fake.calls[1].url).searchParams;
    assert.equal(searchQuery.get("q"), "hermes");
    assert.equal(searchQuery.get("available_on_current_plan"), "true");
    assert.equal(searchQuery.get("conversational"), null, "a search reaches non-chat models");
    assert.equal(searchQuery.get("context_length_min"), "16384");
  }
});

test("a model search keeps the models whose id or name contains it, ignoring case", async () => {
  const fakeProvider = {
    listModels: async () => [
      { id: "anthropic.claude-sonnet", label: "Anthropic Claude Sonnet" },
      { id: "meta.llama3-70b", label: "Meta Llama 3 70B" },
    ],
  };
  const models = createModelService({
    settings: { providerConfig: async () => ({}), load: async () => ({ modelMemory: {} }) },
    providers: { bedrock: fakeProvider },
  });
  const byName = await models.listModels("bedrock", { search: "LLAMA" });
  assert.deepEqual(
    byName.map((model) => model.id),
    ["meta.llama3-70b"],
  );
  assert.equal((await models.listModels("bedrock")).length, 2);
});

test("a reply ends at the model's end-of-turn marker, even one split across chunks", () => {
  const filter = createStopMarkerFilter();
  const shown = [];
  let hasStopped = false;
  for (const chunk of ["I'll be on the lanai.", "<|im", "_end|>\n<|im_start|>user\n", "thanks"]) {
    const result = filter.push(chunk);
    shown.push(result.text);
    hasStopped = result.hasStopped;
  }
  assert.equal(shown.join(""), "I'll be on the lanai.");
  assert.equal(hasStopped, true);
  assert.equal(filter.finish(), "");

  const unbroken = createStopMarkerFilter();
  const partOne = unbroken.push("a < b and <|");
  assert.equal(partOne.text, "a < b and ");
  assert.equal(unbroken.push("not a marker").text, "<|not a marker");
});

test("featherless stops at chat markers, and cuts any that get through", async () => {
  const streamBody =
    'data: {"choices":[{"delta":{"content":"Go get them.<|im_end|>"}}]}\n\n' +
    'data: {"choices":[{"delta":{"content":"<|im_start|>user I love you"}}]}\n\n' +
    "data: [DONE]\n\n";
  const fake = featherlessFake(streamBody);
  const config = { apiKey: "fl-key", fetchFunction: fake.fetchFunction };
  const request = {
    model: "NousResearch/Hermes-4-70B",
    system: "Be Him.",
    messages: [],
    maxTokens: 64,
  };
  const chunks = [];
  for await (const chunk of featherless.stream(config, request)) {
    chunks.push(chunk);
  }
  assert.deepEqual(chunks, [{ text: "Go get them." }, { usage: { stop: "stop" } }]);
  const body = JSON.parse(chatCallIn(fake).options.body);
  assert.ok(body.stop.includes("<|im_end|>"));
  assert.ok(body.stop.length <= 4);
});

test("featherless refuses a model too small for Oread before any reply is asked for", async () => {
  const small = featherlessFake("data: [DONE]\n\n", {
    id: "NousResearch/Hermes-3-Llama-3.1-8B",
    parameter_size: 8e9,
    context_length: 32768,
  });
  const smallRequest = {
    model: "NousResearch/Hermes-3-Llama-3.1-8B",
    system: "",
    messages: [],
    maxTokens: 64,
  };
  const smallRun = featherless.stream(
    { apiKey: "fl-key", fetchFunction: small.fetchFunction },
    smallRequest,
  );
  await assert.rejects(smallRun.next(), /has 8B parameters, too small for Oread/);
  assert.equal(chatCallIn(small), undefined);

  const shortContext = featherlessFake("data: [DONE]\n\n", {
    id: "Gryphe/MythoMax-L2-13b",
    parameter_size: 13e9,
    context_length: 4096,
  });
  const shortRequest = { model: "Gryphe/MythoMax-L2-13b", system: "", messages: [], maxTokens: 64 };
  const shortRun = featherless.stream(
    { apiKey: "fl-key", fetchFunction: shortContext.fetchFunction },
    shortRequest,
  );
  await assert.rejects(shortRun.next(), /has a 4k context, too small for Oread/);
});

test("model sizes are read from Featherless's model classes", () => {
  assert.equal(billionsInModelClass("llama31-8b"), 8);
  assert.equal(billionsInModelClass("qwen3-0b6"), 0.6);
  assert.equal(billionsInModelClass("phi4-3b8"), 3.8);
  assert.equal(billionsInModelClass("qwen2-14b-lc"), 14);
  assert.equal(billionsInModelClass("mistral-24b-2503"), 24);
  assert.equal(billionsInModelClass("deepseek4-1.6t"), 1600);
  assert.equal(billionsInModelClass("gemma3-270m"), 0.27);
  assert.equal(billionsInModelClass("mistral-nemo"), 12);
  assert.equal(billionsInModelClass("laguna-s-21"), null);
  const bigEnough = (modelClass, contextLength) => {
    return isListedModelBigEnough({ model_class: modelClass, context_length: contextLength });
  };
  assert.equal(bigEnough("mistral-nemo", 131072), true);
  assert.equal(bigEnough("llama31-8b", 131072), false);
  assert.equal(bigEnough("minimax-m2", 131072), true);
  assert.equal(bigEnough("llama31-70b", 8192), false);
});

async function collectChunks(events) {
  const chunks = [];
  for await (const chunk of events) {
    chunks.push(chunk);
  }
  return chunks;
}

test("kimi streams from Moonshot's API, or the other platform's, and needs a key", async () => {
  const streamBody =
    'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n' +
    'data: {"choices":[{"delta":{},"finish_reason":"stop",' +
    '"usage":{"prompt_tokens":12,"completion_tokens":3}}]}\n\ndata: [DONE]\n\n';
  const fake = fakeFetch(() => new Response(streamBody, { status: 200 }));
  const request = { model: "kimi-model", system: "Be Mara.", messages: [], maxTokens: 512 };
  const config = { apiKey: "moonshot-key", fetchFunction: fake.fetchFunction };

  const chunks = await collectChunks(kimi.stream(config, request));
  assert.deepEqual(chunks, [{ text: "Hello" }, { usage: { stop: "stop", input: 12, output: 3 } }]);
  assert.equal(fake.calls[0].url, "https://api.moonshot.ai/v1/chat/completions");
  assert.equal(fake.calls[0].options.headers.authorization, "Bearer moonshot-key");
  assert.equal(JSON.parse(fake.calls[0].options.body).max_tokens, 512);

  const chinaConfig = { ...config, baseUrl: "https://api.moonshot.cn/v1/" };
  await collectChunks(kimi.stream(chinaConfig, request));
  assert.equal(fake.calls[1].url, "https://api.moonshot.cn/v1/chat/completions");

  const withoutKey = kimi.stream({ fetchFunction: fake.fetchFunction }, request);
  await assert.rejects(withoutKey.next(), /Kimi API key is not set/);
});

test("deepseek streams from its own API, asks for token counts and needs a key", async () => {
  const streamBody =
    'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n' +
    'data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}\n\n' +
    "data: [DONE]\n\n";
  const fake = fakeFetch(() => new Response(streamBody, { status: 200 }));
  const request = { model: "deepseek-model", system: "Be Mara.", messages: [], maxTokens: 512 };
  const config = { apiKey: "deepseek-key", fetchFunction: fake.fetchFunction };

  const chunks = await collectChunks(deepseek.stream(config, request));
  assert.deepEqual(chunks, [{ text: "Hello" }, { usage: { input: 12, output: 3 } }]);
  assert.equal(fake.calls[0].url, "https://api.deepseek.com/chat/completions");
  const body = JSON.parse(fake.calls[0].options.body);
  assert.equal(body.max_tokens, 512);
  assert.deepEqual(body.stream_options, { include_usage: true });

  const withoutKey = deepseek.stream({ fetchFunction: fake.fetchFunction }, request);
  await assert.rejects(withoutKey.next(), /DeepSeek API key is not set/);
});

test("bedrock models count as supported by their vendor, with or without a geography", () => {
  const supportedIds = [
    "anthropic.claude-sonnet-4-5-20250929-v1:0",
    "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
    "global.anthropic.claude-sonnet-4-5-20250929-v1:0",
    "us.deepseek.r1-v1:0",
    "mistral.mistral-large-2402-v1:0",
    "moonshot.kimi-k2-thinking",
    "openai.gpt-oss-120b-1:0",
    "arn:aws:bedrock:us-east-1:123456789012:inference-profile/eu.mistral.pixtral-large-2502-v1:0",
  ];
  for (const modelId of supportedIds) {
    assert.equal(isSupportedBedrockModel(modelId), true, modelId);
  }
  const unsupportedIds = [
    "amazon.nova-pro-v1:0",
    "us.meta.llama3-3-70b-instruct-v1:0",
    "cohere.command-r-plus-v1:0",
    "ai21.jamba-1-5-large-v1:0",
  ];
  for (const modelId of unsupportedIds) {
    assert.equal(isSupportedBedrockModel(modelId), false, modelId);
  }
});

test("bedrock lists only the supported families, and refuses any other model", async () => {
  const profiles = {
    inferenceProfileSummaries: [
      { inferenceProfileId: "us.anthropic.claude-model", inferenceProfileName: "US Claude" },
      { inferenceProfileId: "us.amazon.nova-pro-v1:0", inferenceProfileName: "US Nova Pro" },
    ],
  };
  const foundationModels = {
    modelSummaries: [
      onDemandModel("deepseek.v3-v1:0", "DeepSeek", "DeepSeek-V3.1"),
      onDemandModel("meta.llama3-3-70b-instruct-v1:0", "Meta", "Llama 3.3 70B"),
      onDemandModel("moonshot.kimi-k2-thinking", "Moonshot AI", "Kimi K2 Thinking"),
    ],
  };
  const fake = fakeFetch((url) => {
    if (url.includes("/inference-profiles")) {
      return jsonAnswer(profiles);
    }
    return jsonAnswer(foundationModels);
  });
  const config = { apiKey: "bedrock-key", fetchFunction: fake.fetchFunction };

  const models = await bedrock.listModels(config);
  assert.deepEqual(
    models.map((model) => model.id),
    ["us.anthropic.claude-model", "deepseek.v3-v1:0", "moonshot.kimi-k2-thinking"],
  );

  const request = { model: "amazon.nova-pro-v1:0", system: "S", messages: [], maxTokens: 64 };
  const callsBefore = fake.calls.length;
  await assert.rejects(bedrock.stream(config, request).next(), /isn't a model Oread uses/);
  assert.equal(fake.calls.length, callsBefore);
});

function onDemandModel(modelId, providerName, modelName) {
  return { modelId, providerName, modelName, inferenceTypesSupported: ["ON_DEMAND"] };
}
