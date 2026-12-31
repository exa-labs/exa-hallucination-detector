const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");
process.env.ANTHROPIC_API_KEY = "test-key";

// Load the TypeScript routes while using the installed AI SDK and Next.js.
require.extensions[".ts"] = (module, filename) => {
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
      moduleResolution: ts.ModuleResolutionKind.NodeJs,
    },
    fileName: filename,
  });
  module._compile(output.outputText, filename);
};

let requests = [];
let fail = false;
const assessment = {
  claim: "The tower is in Paris.",
  assessment: "True",
  summary: "The source places the tower in Paris.",
  fixed_original_text: "The tower is in Paris.",
  confidence_score: 95,
};

globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith("https://api.anthropic.com/")) {
    throw new Error("Unexpected network request: " + url);
  }
  const body = JSON.parse(init.body);
  requests.push(body);
  if (fail) {
    return Response.json(
      { type: "error", error: { type: "not_found_error", message: "model: " + body.model } },
      { status: 404 }
    );
  }
  const structured = Array.isArray(body.tools) && body.tools.length > 0;
  const content = structured
    ? [{ type: "tool_use", id: "tool_1", name: body.tools[0].name, input: assessment }]
    : [{
        type: "text",
        text: JSON.stringify([{ claim: assessment.claim, original_text: assessment.claim }]),
      }];
  return Response.json({
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: body.model,
    content,
    stop_reason: structured ? "tool_use" : "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10 },
  });
};

const extract = require(path.join(root, "app/api/extractclaims/route.ts"));
const verify = require(path.join(root, "app/api/verifyclaims/route.ts"));

function request(body) {
  return new Request("http://localhost/api/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  requests = [];
  fail = false;
});

test("extracts claims using the replacement model", async () => {
  const response = await extract.POST(request({ content: assessment.claim }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).claims[0].claim, assessment.claim);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, "claude-sonnet-5");
});

test("verifies claims using the same replacement model", async (t) => {
  t.mock.method(console, "log", () => {});
  const response = await verify.POST(request({
    claim: assessment.claim,
    original_text: assessment.claim,
    exasources: [{ url: "https://example.com", text: "The tower is in Paris." }],
  }));
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  assert.deepEqual(data.claims, assessment);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].model, "claude-sonnet-5");
});

test("does not call the model when required input is missing", async () => {
  assert.equal((await extract.POST(request({}))).status, 400);
  assert.equal((await verify.POST(request({}))).status, 400);
  assert.equal(requests.length, 0);
});

test("still reports provider errors", async () => {
  fail = true;
  const response = await extract.POST(request({ content: assessment.claim }));
  assert.equal(response.status, 500);
  assert.match(await response.text(), /Failed to extract claims/);
});
