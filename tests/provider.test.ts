import { test } from "node:test";
import assert from "node:assert/strict";
import { createProvider, ProviderError, formatSegmentDiagnostic, validateRevisionResponse, removeSourceCommentsFromMirrorText, revisionModelInput, createProseModelInput, parseRetryAfter } from "../src/core/provider";
import { extractLatexComments } from "../src/core/comment";
import type { ProviderConfig, RevisionInput } from "../src/core/provider";
import { TranslationCache, cacheKey } from "../src/core/cache";

const mockConfig: ProviderConfig = { mode: "mock", baseUrl: "", model: "", apiKey: "", timeoutMs: 1000 };
const realConfig: ProviderConfig = {
  mode: "openai", baseUrl: "https://example.invalid/v1/", model: "test-model",
  apiKey: "test-key-private", timeoutMs: 1000,
};
const input: RevisionInput = {
  beforeEnglish: "Our method significantly reduces computational overhead while maintaining inference accuracy.",
  beforeChinese: "我们的方法显著降低计算开销，同时保持推理准确率。",
  afterChinese: "我们的方法降低计算开销，同时保持推理准确率。",
  slots: [{ id: "result-prose", text: "Our method significantly reduces computational overhead while maintaining inference accuracy." }],
  atoms: [{ id: "ref", kind: "citation", display: "[CITATION]" }],
  blockId: "block",
};

function signal() { return new AbortController().signal; }
function envelope(data: unknown): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(data) }, finish_reason: "stop" }] }),
    { status: 200, headers: { "Content-Type": "application/json" } });
}
function errorCode(code: string) { return (err: unknown) => err instanceof ProviderError && err.code === code; }

test("mock known entry and minimal deletion; unknown marked explicitly", async () => {
  const provider = createProvider(mockConfig);
  assert.equal(await provider.translate({ text: input.beforeEnglish, blockId: "block" }, signal()), input.beforeChinese);
  assert.deepEqual((await provider.revise(input, signal())).changes, [{
    slotId: "result-prose", expectedOldText: "significantly ", replacement: "",
  }]);
  assert.equal(await provider.translate({ text: "Unmapped [MATH] prose", blockId: "x" }, signal()), "【模拟译文】Unmapped [MATH] prose");
  assert.equal((await provider.revise({ ...input, afterChinese: "完全不一样" }, signal())).uncertain, true);
  assert.equal((await provider.revise({ ...input, afterChinese: input.beforeChinese }, signal())).uncertain, false);
});

test("mock known heading revision", async () => {
  const provider = createProvider(mockConfig);
  const result = await provider.revise({
    beforeEnglish: "Introduction", beforeChinese: "引言", afterChinese: "研究背景",
    slots: [{ id: "title", text: "Introduction" }], atoms: [], blockId: "heading",
  }, signal());
  assert.deepEqual(result.changes, [{ slotId: "title", expectedOldText: "Introduction", replacement: "Background" }]);
  assert.equal(result.uncertain, false);
});

test("real compatible calls use host-only key, exact endpoint, JSON structure", async () => {
  let calls = 0;
  const provider = createProvider({ ...realConfig, glossary: { TTFT: "首 token 延迟" }, jsonMode: true }, async (url, init) => {
    calls++;
    assert.equal(String(url), "https://example.invalid/v1/chat/completions");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test-key-private");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "test-model");
    assert.equal(body.stream, false);
    assert.equal(body.response_format.type, "json_object");
    const payload = JSON.parse(body.messages[1].content);
    assert.equal(payload.glossary.TTFT, "首 token 延迟");
    assert.ok(!body.messages[1].content.includes("test-key-private"));
    return envelope({ translation: "已译" });
  });
  assert.equal(await provider.translate({ text: "TTFT", blockId: "x" }, signal()), "已译");
  assert.equal(calls, 1);
});

test("local no-key provider permitted and complete endpoint not duplicated", async () => {
  const provider = createProvider({ ...realConfig, baseUrl: "http://127.0.0.1:11434/v1/chat/completions", apiKey: "" }, async (url, init) => {
    assert.equal(String(url), "http://127.0.0.1:11434/v1/chat/completions");
    assert.equal(new Headers(init?.headers).get("Authorization"), null);
    return envelope({ translation: "本机" });
  });
  assert.equal(await provider.translate({ text: "local", blockId: "x" }, signal()), "本机");
});

test("invalid configuration fails before network and denies insecure remote no-key", () => {
  assert.throws(() => createProvider({ ...realConfig, apiKey: "" }), errorCode("CONFIG"));
  assert.throws(() => createProvider({ ...realConfig, baseUrl: "http://example.invalid/v1" }), errorCode("CONFIG"));
  assert.throws(() => createProvider({ ...realConfig, baseUrl: "https://a.invalid/v1?key=secret" }), errorCode("CONFIG"));
  assert.throws(() => createProvider({ ...realConfig, baseUrl: "https://user:secret@a.invalid/" }), errorCode("CONFIG"));
  assert.throws(() => createProvider({ ...realConfig, timeoutMs: 0 }), errorCode("CONFIG"));
});

test("malformed translation JSON, fences, extra keys and blank rejected", async () => {
  const bad = [
    new Response("not json"),
    new Response(JSON.stringify({ choices: [{ message: { content: "~~~json\n{}\n~~~" } }] })),
    envelope({ translation: "valid", extra: "bad" }), envelope({ translation: " " }),
    envelope({ translation: 42 }), envelope({}),
  ];
  for (const reply of bad) {
    const provider = createProvider(realConfig, async () => reply);
    await assert.rejects(provider.translate({ text: "a", blockId: "x" }, signal()), errorCode("SCHEMA"));
  }
});

test("response parser rejects truncated result or unexpected multiple choices", async () => {
  for (const obj of [
    { choices: [{ message: { content: '{"translation":"ok"}' }, finish_reason: "length" }] },
    { choices: [{}, {}] },
  ]) {
    const provider = createProvider(realConfig, async () => new Response(JSON.stringify(obj)));
    await assert.rejects(provider.translate({ text: "a", blockId: "x" }, signal()), errorCode("SCHEMA"));
  }
});

test("revision schema rejects unknown IDs, missing fields, ambiguity and overlap", async () => {
  const payload = (changes: unknown[]) => ({ changes, summary: "x", uncertain: false });
  const valid = { slotId: "result-prose", expectedOldText: "significantly ", replacement: "" };
  assert.deepEqual(validateRevisionResponse(payload([valid]), input).changes, [valid]);
  const invalid = [
    [{ ...valid, slotId: "missing" }],
    [{ ...valid, expectedOldText: "" }],
    [{ ...valid, expectedOldText: "not found" }],
    [{ ...valid, replacement: valid.expectedOldText }],
    [valid, valid],
    [valid, { ...valid, expectedOldText: "significantly reduces" }],
    [{ ...valid, extra: true }],
    [{ slotId: "result-prose", expectedOldText: "method" }],
  ];
  for (const changes of invalid) assert.throws(() => validateRevisionResponse(payload(changes), input), errorCode("SCHEMA"));
  const duplicates = { ...input, slots: [{ id: "result-prose", text: "significantly significantly" }] };
  assert.throws(() => validateRevisionResponse(payload([{ ...valid, expectedOldText: "significantly" }]), duplicates), errorCode("SCHEMA"));
  const provider = createProvider(realConfig, async () => envelope(payload([valid])));
  assert.deepEqual((await provider.revise(input, signal())).changes, [valid]);
});

test("aborted before request, abort during request, ignoring old fetch, timeout", async () => {
  let calls = 0;
  const ignored = async () => { calls++; return new Promise<Response>(resolve => setTimeout(() => resolve(envelope({ translation: "late" })), 75)); };
  const p = createProvider({ ...realConfig, timeoutMs: 25 }, ignored);
  const abort1 = new AbortController(); abort1.abort();
  await assert.rejects(p.translate({ text: "a", blockId: "x" }, abort1.signal), errorCode("ABORTED"));
  assert.equal(calls, 0);
  const abort2 = new AbortController();
  const request = p.translate({ text: "a", blockId: "x" }, abort2.signal);
  abort2.abort();
  await assert.rejects(request, errorCode("ABORTED"));
  await assert.rejects(p.translate({ text: "a", blockId: "x" }, signal()), errorCode("TIMEOUT"));
  assert.equal(calls, 2);
  const mock = createProvider({ ...mockConfig, mockDelayMs: 100, timeoutMs: 10 });
  await assert.rejects(mock.translate({ text: "a", blockId: "x" }, signal()), errorCode("TIMEOUT"));
});

test("error messages do not leak key, response body, network URL or cause", async () => {
  const http = createProvider(realConfig, async () => new Response("test-key-private private manuscript", { status: 401 }));
  await assert.rejects(http.translate({ text: "private manuscript", blockId: "x" }, signal()), (err: unknown) => {
    assert.ok(err instanceof ProviderError);
    assert.equal(err.status, 401);
    assert.ok(!err.message.includes("secret") && !err.message.includes("private") && !err.message.includes("manuscript"));
    return true;
  });
  const network = createProvider(realConfig, async () => { throw new Error("test-key-private"); });
  await assert.rejects(network.translate({ text: "private manuscript", blockId: "x" }, signal()), (err: unknown) => {
    assert.ok(err instanceof ProviderError);
    assert.equal(err.code, "NETWORK");
    assert.ok(!err.message.includes("test-key-private"));
    return true;
  });
});

test("response data bounded", async () => {
  const provider = createProvider(realConfig, async () => new Response("x".repeat(1_048_577)));
  await assert.rejects(provider.translate({ text: "a", blockId: "x" }, signal()), errorCode("SCHEMA"));
});

test("permanent semantic cache survives provider/model/glossary changes; context, lock shape and mock stay isolated", () => {
  const testInput = { text: "A", context: "B", blockId: "1" };
  const cfg = { ...realConfig, glossary: { one: "一", two: "二" } };
  const key = cacheKey(cfg, testInput);
  for(const next of [
    {...cfg, apiKey:"different"},
    {...cfg, baseUrl:"https://other.invalid/v1"},
    {...cfg, model:"another"},
    {...cfg, glossary:{one:"壹"}},
    {...cfg, styleRules:["formal"], jsonMode: !cfg.jsonMode},
  ])assert.equal(key,cacheKey(next,{...testInput,blockId:"88"}));
  for(const other of [
    cacheKey({...cfg,mode:"mock"},testInput),
    cacheKey(cfg,{...testInput,text:"C"}),
    cacheKey(cfg,{...testInput,context:"C"}),
  ])assert.notEqual(key,other);
  const masked={text:"A [[LOCK_a1]] B [[LOCK_a2]]",blockId:"one"};
  const typed=cacheKey(cfg,masked,["math","number"]);
  assert.equal(typed,cacheKey({...cfg,model:"another"},{...masked,blockId:"two"},["math","number"]));
  assert.notEqual(typed,cacheKey(cfg,masked,["number","math"]));
  assert.notEqual(typed,cacheKey(cfg,masked));
  assert.match(key,/^[a-f0-9]{64}$/);
  const cache=new TranslationCache(2);
  for(let i=0;i<700;i++)cache.set("k"+i,"value"+i);
  assert.equal(cache.size,700);
  assert.equal(cache.get("k0"),"value0");
  const saved=cache.snapshot();
  const restored=new TranslationCache(2);restored.restore(saved);
  assert.deepEqual(restored.snapshot(),saved);
  restored.clear();assert.equal(restored.size,0);
});


test("locked placeholder sequence survives masked headings and malformed model translations are rejected", async () => {
  const mock = createProvider(mockConfig);
  const base = "[[LOCK_a1]]Introduction[[LOCK_a2]]";
  const before = "[[LOCK_a1]]引言[[LOCK_a2]]";
  const after = "[[LOCK_a1]]研究背景[[LOCK_a2]]";
  assert.equal(await mock.translate({ text: base, blockId: "title" }, signal()), before);
  const result = await mock.revise({
    beforeEnglish: base, beforeChinese: before, afterChinese: after,
    slots: [{ id: "s1", text: "Introduction" }], atoms: [], blockId: "title",
  }, signal());
  assert.equal(result.changes[0].replacement, "Background");
  for (const bad of ["引言", "[[LOCK_a2]]引言[[LOCK_a1]]", "[[LOCK_a1]]引言[[LOCK_a2]][[LOCK_a2]]"]) {
    const provider = createProvider(realConfig, async () => envelope({ translation: bad }));
    await assert.rejects(provider.translate({ text: base, blockId: "x" }, signal()), errorCode("SCHEMA"));
  }
  await assert.rejects(mock.revise({
    beforeEnglish: base, beforeChinese: before, afterChinese: "研究背景",
    slots: [{ id: "s1", text: "Introduction" }], atoms: [], blockId: "title",
  }, signal()), errorCode("SCHEMA"));
});
test("actual HTTP loopback compatible endpoint works and redirects never forward payload", async () => {
  const { createServer } = await import("node:http");
  let posts = 0, redirected = 0;
  const server = createServer((req, res) => {
    if (req.url === "/secret") { redirected++; res.writeHead(200).end(); return; }
    posts++;
    const chunks: Buffer[] = [];
    req.on("data", c => chunks.push(Buffer.from(c)));
    req.on("end", () => {
      if (req.url === "/redirect/chat/completions") {
        res.writeHead(307, { Location: "/secret" }).end(); return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.equal(body.model, "loopback-test");
      assert.equal(req.headers.authorization, undefined);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: '{"translation":"本地测试"}' }, finish_reason: "stop" }] }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const local = "http://127.0.0.1:" + address.port;
    const provider = createProvider({ ...realConfig, baseUrl: local + "/v1", model: "loopback-test", apiKey: "" });
    assert.equal(await provider.translate({ text: "fixture", blockId: "x" }, signal()), "本地测试");
    const redirect = createProvider({ ...realConfig, baseUrl: local + "/redirect", model: "loopback-test", apiKey: "" });
    await assert.rejects(redirect.translate({ text: "sensitive fixture", blockId: "x" }, signal()), errorCode("NETWORK"));
    assert.equal(posts, 2);
    assert.equal(redirected, 0);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
test("createProse mock translates a known new paragraph; unknown text fails closed", async () => {
  const provider = createProvider(mockConfig);
  assert.ok(provider.createProse);
  const known = await provider.createProse!({ chinese: "这是新增的段落。", blockId: "new" }, signal());
  assert.deepEqual(known, { english: "This is a new paragraph.", summary: "模拟新增正文。", uncertain: false });
  const unknown = await provider.createProse!({ chinese: "此处讨论新的未知概念。", blockId: "new" }, signal());
  assert.equal(unknown.english, "");
  assert.equal(unknown.uncertain, true);
});

test("createProse real path strictly rejects protected input before network", async () => {
  let calls = 0;
  const provider = createProvider(realConfig, async () => { calls++; return envelope({ english: "The method is described here.", summary: "ok", uncertain: false }); });
  assert.ok(provider.createProse);
  for (const chinese of ["结果是 74.9%。", "参见 \\cite{label}。", "这是 $x$。", "两倍性能。", "百分之五。", "第一段。\n第二段。"]) {
    await assert.rejects(provider.createProse!({ chinese, blockId: "new" }, signal()), errorCode("CONFIG"));
  }
  assert.equal(calls, 0);
  const result = await provider.createProse!({ chinese: "此处介绍该方法。", context: "context", blockId: "new" }, signal());
  assert.equal(result.english, "The method is described here.");
  assert.equal(calls, 1);
});

test("createProse output schema rejects TeX, protected facts, extra fields, and multi-line text", async () => {
  for (const bad of [
    { english: "The method reduces overhead by 23 percent.", summary: "unsafe", uncertain: false },
    { english: "The method triples throughput.", summary: "unsafe", uncertain: false },
    { english: "The method improves throughput by fifty percent.", summary: "unsafe", uncertain: false },
    { english: "See \\cite{prior}.", summary: "unsafe", uncertain: false },
    { english: "See Fig. A for details.", summary: "unsafe", uncertain: false },
    { english: "The algorithm uses [[LOCK_a1]].", summary: "unsafe", uncertain: false },
    { english: "The algorithm is given.\nAnother sentence.", summary: "unsafe", uncertain: false },
    { english: "The algorithm is given.", summary: "unsafe", uncertain: false, extra: "" },
    { english: "", summary: "unsafe", uncertain: false },
    { english: "这不是英文。", summary: "unsafe", uncertain: false },
  ]) {
    const provider = createProvider(realConfig, async () => envelope(bad));
    assert.ok(provider.createProse);
    await assert.rejects(provider.createProse!({ chinese: "此处介绍该方法。", blockId: "new" }, signal()), errorCode("SCHEMA"));
  }
  const provider = createProvider(realConfig, async () => envelope({ english: "", summary: "cannot safely translate", uncertain: true }));
  assert.deepEqual(await provider.createProse!({ chinese: "此处介绍该方法。", blockId: "new" }, signal()),
    { english: "", summary: "cannot safely translate", uncertain: true });
});

test("createProse cancellation and timeout follow host provider policy", async () => {
  const p = createProvider({ ...mockConfig, mockDelayMs: 100, timeoutMs: 10 });
  await assert.rejects(p.createProse!({ chinese: "这是新增的段落。", blockId: "new" }, signal()), errorCode("TIMEOUT"));
  const abort = new AbortController(); abort.abort();
  await assert.rejects(p.createProse!({ chinese: "这是新增的段落。", blockId: "new" }, abort.signal), errorCode("ABORTED"));
});
test("Qwen3.8-Flash Compatible-Mode selects fast structured non-thinking output (fake endpoint)", async () => {
  const cfg = {
    ...realConfig, baseUrl: "https://example.invalid/compatible-mode/v1",
    model: "qwen3.8-flash",
  };
  let requests = 0;
  const p = createProvider(cfg, async (url, init) => {
    requests++;
    assert.equal(String(url), "https://example.invalid/compatible-mode/v1/chat/completions");
    const body = JSON.parse(String(init?.body));
    assert.equal(body.enable_thinking, false);
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.equal(body.temperature, undefined);
    assert.equal(body.n, undefined);
    assert.equal(body.stream, false);
    return envelope({ translation: "[[LOCK_a1]]测试[[LOCK_a2]]" });
  });
  assert.equal(await p.translate({ text: "[[LOCK_a1]]Test[[LOCK_a2]]", blockId: "test" }, signal()),
    "[[LOCK_a1]]测试[[LOCK_a2]]");
  assert.equal(requests, 1);
});

test("Qwen profile has explicit JSON-mode opt-out and does not affect unrelated services", async () => {
  const configs = [
    { ...realConfig, baseUrl: "https://example.invalid/compatible-mode/v1", model: "qwen3.8-flash", jsonMode: false },
    { ...realConfig, baseUrl: "https://example.invalid/v1", model: "qwen3.8-flash" },
    { ...realConfig, baseUrl: "https://example.invalid/compatible-mode/v1", model: "unrelated-model" },
  ];
  for (const [i, cfg] of configs.entries()) {
    const p = createProvider(cfg, async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      assert.equal(body.response_format, undefined);
      if (i === 0) {
        assert.equal(body.enable_thinking, false);
        assert.equal(body.n, undefined);
      } else {
        assert.equal(body.enable_thinking, undefined);
        assert.equal(body.temperature, 0);
        assert.equal(body.n, 1);
      }
      return envelope({ translation: "测试" });
    });
    assert.equal(await p.translate({ text: "test", blockId: "test" }, signal()), "测试");
  }
});

test("only complete JSON fences and final typed text are accepted; extra commentary is not", async () => {
  const fence = String.fromCharCode(96).repeat(3);
  function response(content: unknown, finish = "stop", other = {}) {
    return new Response(JSON.stringify({ choices: [{ finish_reason: finish,
      message: { content, reasoning_content: '{"translation":"do not use me"}', ...other } }] }));
  }
  for (const content of [
    fence + 'json\n{"translation":"合法"}\n' + fence,
    [{ type: "text", text: '{"translation":' }, { type: "output_text", text: '"合法"}' }],
  ]) {
    const p = createProvider(realConfig, async () => response(content));
    assert.equal(await p.translate({ text: "valid", blockId: "x" }, signal()), "合法");
  }
  for (const content of [
    "preface\n" + fence + 'json\n{"translation":"no"}\n' + fence,
    fence + 'json\n{"translation":"no"}\n' + fence + "\nafterword",
    [{ type: "reasoning", text: '{"translation":"not final"}' }],
    null, "",
  ]) {
    const p = createProvider(realConfig, async () => response(content));
    await assert.rejects(p.translate({ text: "test", blockId: "x" }, signal()), errorCode("SCHEMA"));
  }
  const refused = createProvider(realConfig, async () => response('{"translation":"no"}', "stop", { refusal: "private response" }));
  await assert.rejects(refused.translate({ text: "test", blockId: "x" }, signal()), errorCode("SCHEMA"));
});

test("diagnostic reasons distinguish length, absent final text and lock mismatch without revealing output", async () => {
  for (const [msg, expected] of [
    [{ content: "", reasoning_content: "SECRET" }, /思考过程/],
    [{ content: '{"translation":"PRIVATE"}' }, /长度限制/],
  ] as const) {
    const p = createProvider(realConfig, async () => new Response(JSON.stringify({ choices: [{
      finish_reason: expected.source.includes("长度") ? "length" : "stop", message: msg,
    }] })));
    await assert.rejects(p.translate({ text: "test", blockId: "x" }, signal()), (e: unknown) =>
      e instanceof ProviderError && e.code === "SCHEMA" && expected.test(e.message)
      && !/SECRET|PRIVATE/.test(e.message));
  }
  const p = createProvider(realConfig, async () => envelope({ translation: "测试SECRET" }));
  await assert.rejects(p.translate({ text: "[[LOCK_a1]]Test", blockId: "x" }, signal()), (e: unknown) =>
    e instanceof ProviderError && e.code === "SCHEMA" && /锁定标记/.test(e.message) && !e.message.includes("SECRET"));
});
test("all Qwen structured requests explicitly require JSON in system prompt (simulated HTTP 400 gate)", async () => {
  const cfg = {
    ...realConfig, baseUrl: "https://example.invalid/compatible-mode/v1",
    model: "qwen3.8-flash",
  };
  let rejected = 0;
  const accepted: string[] = [];
  const compatibleGate: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.response_format, { type: "json_object" });
    assert.equal(body.enable_thinking, false);
    // Official Model Studio JSON Object mode rejects prompts without a JSON keyword.
    // The synthetic response body deliberately contains no credential/source data.
    const messages = body.messages as Array<{ role: string; content: string }>;
    if (!messages.some(m => /\bjson\b/i.test(m.content))) {
      rejected++;
      return new Response('{"error":{"code":"invalid_parameter_error","message":"JSON keyword required"}}', { status: 400 });
    }
    // Require the keyword in the host system instruction, not accidental user text.
    const system = messages.find(msg => msg.role === "system")?.content ?? "";
    assert.match(system, /\bJSON object\b/);
    const payload = JSON.parse(messages.find(msg => msg.role === "user")!.content);
    if ("beforeChinese" in payload) {
      accepted.push("revise");
      return envelope({ changes: [{ slotId: "result-prose", expectedOldText: "significantly ", replacement: "" }],
        summary: "Remove modifier.", uncertain: false });
    }
    if ("chinese" in payload) {
      accepted.push("create-prose");
      return envelope({ english: "This is a new paragraph.", summary: "Translate.", uncertain: false });
    }
    accepted.push("translate");
    return envelope({ translation: "测试" });
  };
  // Establish the mock's negative control: the old shape would be rejected.
  const rejectedLegacy = await compatibleGate("https://example.invalid/compatible-mode/v1/chat/completions", {
    body: JSON.stringify({
      response_format: { type: "json_object" }, enable_thinking: false,
      messages: [{ role: "system", content: 'Return exactly {"changes":[]}' },
        { role: "user", content: '{"beforeChinese":"示例"}' }],
    }),
  });
  assert.equal(rejectedLegacy.status, 400);

  const p = createProvider(cfg, compatibleGate);
  assert.equal(await p.translate({ text: "Test", blockId: "fixture" }, signal()), "测试");
  assert.deepEqual((await p.revise(input, signal())).changes,
    [{ slotId: "result-prose", expectedOldText: "significantly ", replacement: "" }]);
  assert.ok(p.createProse);
  assert.equal((await p.createProse!({ chinese: "这是新增的段落。", blockId: "new" }, signal())).english,
    "This is a new paragraph.");
  assert.deepEqual(accepted, ["translate", "revise", "create-prose"]);
  assert.equal(rejected, 1, "Only the deliberate legacy negative control must be rejected.");
});

test("provider strips source and nested comments, preserves escaped percent and verbatim, and sends only explicit fields", async()=>{
  const provider=createProvider(realConfig,async (_url,init)=>{
    const payload=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    assert.deepEqual(Object.keys(payload).sort(),["blockId","context","glossary","styleRules","text"].sort());
    assert.equal(payload.text,"A \\textbf{visible\r\nmore} $x\n+y$ 10\\% \\verb|%literal| [[LOCK_a1]]");
    assert.equal(payload.context,"context\nsurvives");
    assert(!JSON.stringify(payload).includes("SYNTHETIC_SECRET"));
    return envelope({translation:"译文 [[LOCK_a1]]"});
  });
  const raw={text:"A \\textbf{visible%SYNTHETIC_SECRET_A\r\nmore} $x%SYNTHETIC_SECRET_B\n+y$ 10\\% \\verb|%literal| [[LOCK_a1]]",context:"context%SYNTHETIC_SECRET_C\nsurvives",blockId:"b",extra:"SYNTHETIC_SECRET_EXTRA"};
  assert.equal(await provider.translate(raw,signal()),"译文 [[LOCK_a1]]");
});

test("source-specific mirror projection hides exact old copied comments without changing cache, percentages or literals",()=>{
  const comments=extractLatexComments("A \\footnote{visible%SYNTHETIC_NOTE\r\nx} 10\\% \\verb|%NOT_A_NOTE| \\begin{comment}\nSYNTHETIC_HIDDEN_ENV\n\\end{comment}\n");
  const cached="保留 10% 的性能，[[LOCK_a1]] %SYNTHETIC_NOTE\r\nSYNTHETIC_HIDDEN_ENV\n下一句";
  const projected=removeSourceCommentsFromMirrorText(cached,comments);
  assert.equal(projected,"保留 10% 的性能，[[LOCK_a1]] \r\n\n下一句");
  assert.match(cached,/SYNTHETIC_NOTE/);
  assert.equal(removeSourceCommentsFromMirrorText("比例 10% 而且 \\%SYNTHETIC_NOTE \\verb|%SYNTHETIC_NOTE|",comments),"比例 10% 而且 \\%SYNTHETIC_NOTE \\verb|%SYNTHETIC_NOTE|");
  assert.equal(removeSourceCommentsFromMirrorText("自然的 10% 和符号 %",["%"]),"自然的 10% 和符号 %");
  assert.equal(removeSourceCommentsFromMirrorText("ordinary text without matches",comments),"ordinary text without matches");
  assert.equal(removeSourceCommentsFromMirrorText("Use data and 模型 in legitimate prose. SYNTHETIC_NOTE is part of a sentence.",["% data","% 模型","%SYNTHETIC_NOTE"]),"Use data and 模型 in legitimate prose. SYNTHETIC_NOTE is part of a sentence.");
  assert.equal(removeSourceCommentsFromMirrorText("10% data",["% data"]),"10% data");
  const literals="\\lstinline[language=TeX]|%SYNTHETIC_NOTE| \\begin{SaveVerbatim}{v}\n%SYNTHETIC_NOTE\n\\end{SaveVerbatim}\n\\begin{alltt}\n%SYNTHETIC_NOTE\n\\end{alltt}\n";
  assert.equal(removeSourceCommentsFromMirrorText(literals,comments),literals);
});

test("revision request removes old cached/source comments locally and preserves locked tokens and natural percentage prose",async()=>{
  const comments=extractLatexComments("Data \\cite{a%SYNTHETIC_PRIVATE_NESTED\nb}");
  const original:RevisionInput={beforeEnglish:"The original text [[LOCK_a1]]",beforeChinese:"旧译 10% 维持 [[LOCK_a1]]\nSYNTHETIC_PRIVATE_NESTED",
    afterChinese:"新译 10% 维持 [[LOCK_a1]] %SYNTHETIC_PRIVATE_NESTED\n",slots:[{id:"s",text:"The original text"}],
    atoms:[{id:"a1",kind:"citation",display:"[[LOCK_a1]]"}],blockId:"b"};
  const projected=revisionModelInput(original,comments);
  assert(!JSON.stringify(projected).includes("SYNTHETIC_PRIVATE_NESTED"));
  assert.match(projected.beforeChinese,/10% 维持 \[\[LOCK_a1\]\]/);
  assert.match(original.beforeChinese,/SYNTHETIC_PRIVATE_NESTED/);
  const provider=createProvider(realConfig,async(_url,init)=>{
    const payload=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    assert(!JSON.stringify(payload).includes("SYNTHETIC_PRIVATE_NESTED"));
    assert.match(payload.afterChinese,/10% 维持 \[\[LOCK_a1\]\]/);
    assert.equal(payload.beforeEnglish,original.beforeEnglish);
    return envelope({changes:[{slotId:"s",expectedOldText:"original",replacement:"updated"}],summary:"local",uncertain:false});
  });
  assert.equal((await provider.revise(projected,signal())).changes[0].replacement,"updated");
});

test("revision direct raw source fields and create context are sanitized independently with no extra fields",async()=>{
  let calls=0;
  const provider=createProvider(realConfig,async(_url,init)=>{
    const payload=JSON.parse(JSON.parse(String(init?.body)).messages[1].content);
    assert(!JSON.stringify(payload).includes("SYNTHETIC_PRIVATE"));
    if(++calls===1){
      assert.equal(payload.beforeEnglish,"Text \\foo{x\ny}");
      assert.equal(payload.slots[0].text,"Text");
      assert.equal(payload.atoms[0].display,"$x\n+y$");
      assert.equal(payload.beforeChinese,"旧 百分号 % 后面的文字\n文本");
      return envelope({changes:[],summary:"local",uncertain:true});
    }
    assert.equal(payload.context,"Text\nmore");
    return envelope({english:"A new paragraph.",summary:"local",uncertain:false});
  });
  await provider.revise({beforeEnglish:"Text \\foo{x%SYNTHETIC_PRIVATE\n y}".replace("\n y","\ny"),beforeChinese:"旧 百分号 % 后面的文字%SYNTHETIC_PRIVATE\n文本",afterChinese:"新 百分号 % 后面的文字%SYNTHETIC_PRIVATE\n文本",slots:[{id:"s",text:"Text%SYNTHETIC_PRIVATE"}],atoms:[{id:"a",kind:"math",display:"$x%SYNTHETIC_PRIVATE\n+y$"}],blockId:"b"},signal());
  const p=createProseModelInput({chinese:"一段文字。",context:"Text%SYNTHETIC_PRIVATE\nmore",blockId:"b"});
  // Keep existing createProse restriction on numeric words: use a nonnumeric supplied Chinese sentence.
  await provider.createProse!({...p,chinese:"新的段落。"},signal());
  assert.equal(calls,2);
});

test("Retry-After is parsed as delta seconds or HTTP date, bounded, never shortened to 60 seconds",async()=>{
  assert.equal(parseRetryAfter("120"),120_000);
  assert.equal(parseRetryAfter("999999999"),3_600_000);
  assert.equal(parseRetryAfter("0"),0);
  const now=Date.UTC(2027,0,1,12,0,0);
  assert.equal(parseRetryAfter(new Date(now+180_000).toUTCString(),now),180_000);
  assert.equal(parseRetryAfter(new Date(now-10_000).toUTCString(),now),0);
  for(const v of [null,"bad","1.5","-1","2027-01-01"])assert.equal(parseRetryAfter(v),undefined);
  const provider=createProvider(realConfig,async()=>new Response("PRIVATE_CONTENT",{status:429,headers:{"Retry-After":"120"}}));
  await assert.rejects(provider.translate({text:"x",blockId:"x"},signal()),e=>e instanceof ProviderError&&e.status===429&&e.retryAfterMs===120_000&&!e.message.includes("PRIVATE_CONTENT"));
});

function providerPayload(init?:RequestInit){return JSON.parse(JSON.parse(String(init?.body)).messages[1].content)}
function segmentReply(payload:any,fn?:(g:{id:string;text:string})=>string){
  const segments=payload.gaps.map((g:{id:string;text:string})=>({id:g.id,translation:fn?fn(g):(/\p{L}/u.test(g.text)?'译'+g.text:g.text.trim())}));
  return envelope({segments:segments.reverse()});
}

test("low-lock standard success costs one request, reorder/omit/duplicate/corrupt exactly one safe segment fallback",async()=>{
  const text="Alpha[[LOCK_a1]] beta[[LOCK_a2]]";
  const ok=createProvider(realConfig,async(_url,init)=>{
    const data=providerPayload(init);assert.equal(data.gaps,undefined);return envelope({translation:"甲[[LOCK_a1]]乙[[LOCK_a2]]"});
  });
  assert.equal(await ok.translate({text,blockId:"b"},signal()),"甲[[LOCK_a1]]乙[[LOCK_a2]]");
  for(const corrupt of ["[[LOCK_a2]]甲[[LOCK_a1]]乙","甲乙","甲[[LOCK_a1]]乙[[LOCK_a2]][[LOCK_a1]]","甲[[LOCK-a1]]乙[[LOCK_a2]]","甲[[LOCK_a1]]乙[[LOCK_a2]][[LOCK a3]]"]){
    let calls=0;
    const p=createProvider(realConfig,async(_url,init)=>{
      const payload=providerPayload(init);assert.equal(payload.text,text);
      if(++calls===1){assert.equal(payload.gaps,undefined);return envelope({translation:corrupt});}
      assert.equal(calls,2);assert.deepEqual(payload.gaps,[{id:"g0",text:"Alpha"},{id:"g1",text:" beta"}]);
      return segmentReply(payload,g=>g.id==="g0"?"甲":g.id==="g1"?"乙":"");
    });
    assert.equal(await p.translate({text,blockId:"b"},signal()),"甲[[LOCK_a1]]乙[[LOCK_a2]]");
    assert.equal(calls,2);
  }
});

test("high-lock paragraph uses one deterministic segment request, restores consecutive and boundary markers by ID",async()=>{
  const text="[[LOCK_a1]][[LOCK_a2]] Alpha[[LOCK_a3]] beta[[LOCK_a4]][[LOCK_a5]] gamma[[LOCK_a6]][[LOCK_a7]][[LOCK_a8]]";
  let calls=0;
  const p=createProvider({...realConfig,baseUrl:"https://example.invalid/compatible-mode/v1",model:"qwen3.8-flash"},async(_url,init)=>{
    calls++;const body=JSON.parse(String(init?.body)),payload=providerPayload(init);
    assert.equal(body.enable_thinking,false);assert.equal(body.response_format.type,"json_object");
    assert.match(body.messages[0].content,/\bJSON object\b/);assert.equal(payload.text,text);
    assert.deepEqual(payload.gaps,[{id:"g0",text:" Alpha"},{id:"g1",text:" beta"},{id:"g2",text:" gamma"}]);
    assert.equal(payload.extra,undefined);
    return segmentReply(payload,g=>g.text.includes("Alpha")?"甲":g.text.includes("beta")?"乙":g.text.includes("gamma")?"丙":"");
  });
  const result=await p.translate({text,blockId:"b",extra:"PRIVATE_RAW_SOURCE"} as any,signal(),{protocol:"single"});
  assert.equal(result,"[[LOCK_a1]][[LOCK_a2]]甲[[LOCK_a3]]乙[[LOCK_a4]][[LOCK_a5]]丙[[LOCK_a6]][[LOCK_a7]][[LOCK_a8]]");
  assert.equal(calls,1);
});

test("host single protocol emits specific fallback hint and explicit segments protocol charges independent request",async()=>{
  let calls=0;const text="Before[[LOCK_a1]] after";
  const p=createProvider(realConfig,async(_url,init)=>{
    const payload=providerPayload(init);calls++;
    return payload.gaps?segmentReply(payload,g=>g.id==="g0"?"前":"后"):envelope({translation:"缺少标记"});
  });
  await assert.rejects(p.translate({text,blockId:"b"},signal(),{protocol:"single"}),e=>e instanceof ProviderError&&e.code==="SCHEMA"&&e.translationFallback==="compact");
  assert.equal(calls,1);
  assert.equal(await p.translate({text,blockId:"b"},signal(),{protocol:"segments"}),"前[[LOCK_a1]]后");
  assert.equal(calls,2);
});

test("segment protocol strictly rejects missing/duplicate/unknown IDs, injected markers, empty meaningful prose and extra keys",async()=>{
  const text="Alpha[[LOCK_a1]] beta";
  const good=[{id:"g0",translation:"甲"},{id:"g1",translation:"乙"}];
  const bad=[
    {segments:[good[0]]},
    {segments:[good[0],good[0]]},
    {segments:[good[0],{id:"g99",translation:"乙"}]},
    {segments:[{...good[0],translation:"甲[[LOCK_a7]]"},good[1]]},
    {segments:[{...good[0],translation:"甲［［LOCK＿a7］］"},good[1]]},
    {segments:[{...good[0],translation:"甲\\input{bad}"},good[1]]},
    {segments:[{...good[0],translation:""},good[1]]},
    {segments:[{...good[0],translation:"。"},good[1]]},
    {segments:[{...good[0],extra:"not allowed"},good[1]]},
    {segments:good,extra:"not allowed"},
    {translation:"old protocol not accepted"}
  ];
  for(const value of bad){
    let calls=0;
    const p=createProvider(realConfig,async()=>{calls++;return envelope(value)});
    await assert.rejects(p.translate({text,blockId:"b"},signal(),{protocol:"segments"}),e=>e instanceof ProviderError&&e.code==="SCHEMA"&&!e.translationFallback);
    assert.equal(calls,1);
  }
  const empty=createProvider(realConfig,async()=>envelope({segments:[{id:"g0",translation:"invented"}]}));
  await assert.rejects(empty.translate({text:"[[LOCK_a1]]Alpha[[LOCK_a2]]",blockId:"b"},signal(),{protocol:"segments"}),errorCode("SCHEMA"));
});

test("malformed standard schema, no prose, 429/abort/network never trigger fallback; second HTTP error propagated",async()=>{
  const text="Alpha[[LOCK_a1]] beta";
  for(const response of [()=>envelope({translation:42}),()=>envelope({translation:"[[LOCK_a1]]"}),()=>new Response("",{status:429,headers:{"Retry-After":"120"}}),()=>new Response("",{status:401}),()=>{throw Error("network")} ]){
    let calls=0;const p=createProvider(realConfig,async()=>{calls++;return response()});
    await assert.rejects(p.translate({text,blockId:"b"},signal()));
    assert.equal(calls,1);
  }
  const controller=new AbortController();let abortCalls=0;
  const aborting=createProvider(realConfig,async()=>{abortCalls++;controller.abort();return envelope({translation:"omitted"})});
  await assert.rejects(aborting.translate({text,blockId:"b"},controller.signal),errorCode("ABORTED"));assert.equal(abortCalls,1);
  let retryCalls=0;
  const failing=createProvider(realConfig,async()=>++retryCalls===1?envelope({translation:"omitted"}):new Response("",{status:429,headers:{"Retry-After":"120"}}));
  await assert.rejects(failing.translate({text,blockId:"b"},signal()),e=>e instanceof ProviderError&&e.status===429&&e.retryAfterMs===120_000);
  assert.equal(retryCalls,2);
});

test("dense fixed gaps are omitted from structured request and reconstructed exactly; no model request for fixed-only layout",async()=>{
  const text="[[LOCK_a1]] \t[[LOCK_a2]],[[LOCK_a3]]multi-stage[[LOCK_a4]]\r\n[[LOCK_a5]] -- [[LOCK_a6]]tail[[LOCK_a7]]![[LOCK_a8]]";
  let calls=0;
  const p=createProvider(realConfig,async(_url,init)=>{
    calls++;const payload=providerPayload(init);
    assert.equal(payload.text,text);
    assert.deepEqual(payload.gaps,[{id:"g0",text:"multi-stage"},{id:"g1",text:"tail"}]);
    return envelope({segments:[["g1","尾部"],["g0","多阶段"]]});
  });
  assert.equal(await p.translate({text,blockId:"dense"},signal()),"[[LOCK_a1]] \t[[LOCK_a2]],[[LOCK_a3]]多阶段[[LOCK_a4]]\r\n[[LOCK_a5]] -- [[LOCK_a6]]尾部[[LOCK_a7]]![[LOCK_a8]]");
  assert.equal(calls,1);
  const fixed="[[LOCK_a1]] \t[[LOCK_a2]],[[LOCK_a3]]";
  assert.equal(await p.translate({text:fixed,blockId:"fixed"},signal(),{protocol:"segments"}),fixed);
  assert.equal(calls,1);
});

test("compact high-lock omissions, duplicates or invalid pairs trigger exactly one alternate full structured request",async()=>{
  const text="[[LOCK_a1]][[LOCK_a2]] Alpha[[LOCK_a3]] beta[[LOCK_a4]][[LOCK_a5]] gamma[[LOCK_a6]][[LOCK_a7]][[LOCK_a8]]";
  const wanted="[[LOCK_a1]][[LOCK_a2]]甲[[LOCK_a3]]乙[[LOCK_a4]][[LOCK_a5]]丙[[LOCK_a6]][[LOCK_a7]][[LOCK_a8]]";
  const invalid=[
    {segments:[["g0","甲"],["g1","乙"]]},
    {segments:[["g0","甲"],["g0","乙"],["g2","丙"]]},
    {segments:[["g0","甲"],["g1",""],["g2","丙"]]},
    {segments:[["g0","甲"],["g1","乙"],["g2","[[LOCK_a4]]丙"]]},
    {segments:[["g0","甲"],{id:"g1",translation:"乙"},["g2","丙"]]},
    {segments:[["g0","甲","extra"],["g1","乙"],["g2","丙"]]},
    {segments:[["g0","甲"],["g1","乙"],["g99","丙"]]}
  ];
  for(const malformed of invalid){
    let calls=0;
    const p=createProvider(realConfig,async(_url,init)=>{
      const payload=providerPayload(init);
      if(++calls===1){assert.deepEqual(payload.gaps.map((g:any)=>g.id),["g0","g1","g2"]);return envelope(malformed);}
      assert.equal(calls,2);assert.deepEqual(payload.gaps.map((g:any)=>g.id),["g2","g3","g5"]);
      return envelope({segments:[{id:"g5",translation:"丙"},{id:"g2",translation:"甲"},{id:"g3",translation:"乙"}]});
    });
    assert.equal(await p.translate({text,blockId:"b"},signal()),wanted);
    assert.equal(calls,2);
  }
});
test("host compact failure selects alternate once, explicit retry cannot be replayed, truncation/rate/abort propagate",async()=>{
  const text="[[LOCK_a1]][[LOCK_a2]] Alpha[[LOCK_a3]] beta[[LOCK_a4]][[LOCK_a5]] gamma[[LOCK_a6]][[LOCK_a7]][[LOCK_a8]]";
  let calls=0;
  const p=createProvider(realConfig,async()=>{calls++;return envelope({segments:[["g0","甲"]]})});
  await assert.rejects(p.translate({text,blockId:"b"},signal(),{protocol:"single"}),e=>e instanceof ProviderError&&e.translationFallback==="segments");
  assert.equal(calls,1);
  await assert.rejects(p.translate({text,blockId:"b"},signal(),{protocol:"segments"}),e=>e instanceof ProviderError&&e.code==="SCHEMA"&&!e.translationFallback);
  assert.equal(calls,2);
  for(const response of [
    ()=>new Response(JSON.stringify({choices:[{finish_reason:"length",message:{content:'{"segments":[["g0","甲"]]}'}}]})),
    ()=>new Response("",{status:429,headers:{"Retry-After":"120"}}),
    ()=>new Response("",{status:401}),
    ()=>new Response(JSON.stringify({choices:[{finish_reason:"stop",message:{content:"not JSON"}}]}))
  ]){
    let count=0;const failed=createProvider(realConfig,async()=>{count++;return response()});
    await assert.rejects(failed.translate({text,blockId:"b"},signal()),e=>e instanceof ProviderError&&!e.translationFallback);
    assert.equal(count,1);
  }
  const aborter=new AbortController();let abortCalls=0;
  const aborted=createProvider(realConfig,async()=>{abortCalls++;aborter.abort();return envelope({segments:[]})});
  await assert.rejects(aborted.translate({text,blockId:"b"},aborter.signal),errorCode("ABORTED"));
  assert.equal(abortCalls,1);
});

test("obvious whole English echo fails closed without invalidating short labels or technical/mixed segment fragments",async()=>{
  const english="Our method significantly reduces the computational overhead.";
  let calls=0;
  const flat=createProvider(realConfig,async()=>{calls++;return envelope({translation:english})});
  await assert.rejects(flat.translate({text:english,blockId:"echo"},signal()),e=>e instanceof ProviderError&&e.code==="SCHEMA"&&!e.translationFallback);
  assert.equal(calls,1);
  for(const label of ["TTFT","KV cache reconstruction","Layerwise KV Cache Reconstruction and Deadline Aware Scheduling"]){
    const p=createProvider(realConfig,async()=>envelope({translation:label}));
    assert.equal(await p.translate({text:label,blockId:"label"},signal()),label);
  }
  const text="Our method[[LOCK_a1]][[LOCK_a2]] significantly reduces the overhead[[LOCK_a3]][[LOCK_a4]][[LOCK_a5]][[LOCK_a6]][[LOCK_a7]][[LOCK_a8]].";
  let n=0;
  const compact=createProvider(realConfig,async(_url,init)=>{
    n++;const payload=providerPayload(init);
    return envelope({segments:payload.gaps.map((g:any)=>({id:g.id,translation:g.text}))});
  });
  await assert.rejects(compact.translate({text,blockId:"echo"},signal(),{protocol:"single"}),e=>e instanceof ProviderError&&e.translationFallback==="segments");
  assert.equal(n,1);
  await assert.rejects(compact.translate({text,blockId:"echo"},signal(),{protocol:"segments"}),e=>e instanceof ProviderError&&!e.translationFallback);
  assert.equal(n,2);
  const mix=createProvider(realConfig,async(_url,init)=>{
    const payload=providerPayload(init);
    return envelope({segments:payload.gaps.map((g:any,i:number)=>[g.id,i===0?g.text:"显著降低开销"])});
  });
  const result=await mix.translate({text,blockId:"mixed"},signal());
  assert.match(result,/Our method/);assert.match(result,/显著降低开销/);
  assert.equal(result.match(/\[\[LOCK_[^\]]+\]\]/gu)?.length,8);
});

test("legitimate lock-free term is allowed; real malformed marker is rejected; translation oversize is block-local",async()=>{
  const flat=createProvider(realConfig,async()=>envelope({translation:"采用 lock-free 优化"}));
  assert.equal(await flat.translate({text:"Use a concurrency optimization",blockId:"b"},signal()),"采用 lock-free 优化");
  const pair=createProvider(realConfig,async()=>envelope({segments:[["g0","lock-free 方法"],["g1","吞吐量"]]}));
  assert.equal(await pair.translate({text:"Approach[[LOCK_a1]] throughput",blockId:"b"},signal(),{protocol:"compact"}),"lock-free 方法[[LOCK_a1]]吞吐量");
  let calls=0;const p=createProvider(realConfig,async()=>{calls++;return envelope({translation:"译文"})});
  for(const text of ["English ".repeat(35_000),"[[LOCK_a1]]".repeat(4096)+"prose"]){
    await assert.rejects(p.translate({text,blockId:"large"},signal(),{protocol:"single"}),e=>e instanceof ProviderError&&e.code==="SCHEMA"&&!e.translationFallback);
  }
  assert.equal(calls,0);
});

test("mixed continuous paragraph sends only canonical locks and prose delta, private atom edits remain local",async()=>{
  const {parseSource,modelText}=await import("../src/core/sourcemap");
  const {validateRevision}=await import("../src/core/safety");
  const source="Our method significantly reduces overhead by 12.34\\% for $x+1$.";
  const block=parseSource(source,"synthetic-mixed.tex").find(b=>b.editable)!;
  assert.ok(block);
  const canonical=modelText(block),tokens=canonical.match(/\[\[LOCK_[^\]]+\]\]/g)??[];
  assert.ok(tokens.length>=2);
  const slot=block.slots.find(s=>s.text.includes("significantly"))!;
  assert.ok(slot);
  // The draft has an ordinary Chinese correction plus separate, local-only
  // user-authorized edits to formula/number. The provider must see none of those.
  const before="我们的方法显著减少开销"+tokens.join("");
  const after=before.replace("显著","");
  const localExtras={atomEdits:[{id:"private-number",replacement:"987.654"},{id:"private-formula",replacement:"$PRIVATE_MIXED_FORMULA$"}]};
  const input:RevisionInput&typeof localExtras={beforeEnglish:canonical,beforeChinese:before,afterChinese:after,
    slots:block.slots.map(s=>({id:s.id,text:s.text})),atoms:block.atoms.map(a=>({id:a.id,kind:a.kind,display:"[[LOCK_"+a.id+"]]"})),
    blockId:"mixed",...localExtras};
  const mock=createProvider(mockConfig);
  const suggested=await mock.revise(input,signal());
  assert.equal(suggested.changes.length,1);assert.equal(suggested.changes[0].slotId,slot.id);
  const safe=validateRevision(source,block,suggested.changes);
  assert.equal(safe.result,source.replace("significantly ",""));
  assert.match(safe.result,/12\.34\\%/);assert.match(safe.result,/\$x\+1\$/);
  const actual=createProvider(realConfig,async(_url,init)=>{
    const payload=providerPayload(init);
    assert.deepEqual(payload.atoms,input.atoms);
    assert.equal(payload.beforeEnglish,canonical);assert.equal(payload.afterChinese,after);
    assert.equal(payload.atomEdits,undefined);
    assert.doesNotMatch(JSON.stringify(payload),/987\.654|PRIVATE_MIXED_FORMULA|12\.34|x\+1/);
    return envelope(suggested);
  });
  assert.deepEqual(await actual.revise(input,signal()),suggested);
  // Atom-only canonical Chinese has no semantic model delta (host can bypass).
  assert.deepEqual((await mock.revise({...input,afterChinese:before},signal())).changes,[]);
});

test("AI cannot modify protected formula or number through a prose slot or atom ID in mixed review",async()=>{
  const {parseSource,modelText}=await import("../src/core/sourcemap");
  const {validateRevision}=await import("../src/core/safety");
  const source="We significantly reduce overhead by 12.34\\% using $x+1$.";
  const block=parseSource(source,"synthetic-mixed.tex").find(b=>b.editable)!;
  const canonical=modelText(block),tokens=canonical.match(/\[\[LOCK_[^\]]+\]\]/g)??[];
  const slot=block.slots.find(s=>s.text.includes("significantly"))!;
  const number=block.atoms.find(a=>a.kind==="number")!;
  const formula=block.atoms.find(a=>a.kind==="math")!;
  assert.ok(number&&formula&&slot);
  const input:RevisionInput={beforeEnglish:canonical,beforeChinese:"显著"+tokens.join(""),afterChinese:tokens.join(""),
    slots:block.slots.map(s=>({id:s.id,text:s.text})),atoms:block.atoms.map(a=>({id:a.id,kind:a.kind,display:"[[LOCK_"+a.id+"]]"})),blockId:"mixed"};
  for(const atom of [number,formula]){
    assert.throws(()=>validateRevisionResponse({changes:[{slotId:atom.id,expectedOldText:atom.text,replacement:"changed"}],summary:"",uncertain:false},input),errorCode("SCHEMA"));
  }
  for(const replacement of ["999.99","$y+2$","\\input{outside}","[[LOCK_a9]]"]){
    const ai={changes:[{slotId:slot.id,expectedOldText:"significantly",replacement}],summary:"",uncertain:false};
    // Runtime provider schema accepts the exact slot shape, but the host's
    // independent source safety layer refuses protected syntax before writeback.
    const parsed=validateRevisionResponse(ai,input);
    assert.throws(()=>validateRevision(source,block,parsed.changes),/protected syntax/);
  }
  const p=createProvider(realConfig,async()=>{throw Error("no request permitted for invalid lock sequence")});
  await assert.rejects(p.revise({...input,afterChinese:"changed text without locks"},signal()),errorCode("SCHEMA"));
});

// Synthetic reproduction of the lock topology, not any private manuscript text.
test("isolated leading definite article is omitted locally for dense technical paragraph in one request",async()=>{
  const token=(n:number)=>"[[LOCK_a"+n+"]]";
  const text="The"+token(1)+token(2)+token(3)+" renderer uses a library"+token(4)+token(5)+token(6)+token(7)+" with a compatible module. Another runner reads records"+token(8)+token(9)+token(10)+" and prepares output. Every record is validated. Local metadata controls formatting. A separate process schedules work. The report stores the duration"+token(11)+token(12)+token(13)+" per run.";
  const original=text;
  let calls=0;
  const p=createProvider(realConfig,async(_url,init)=>{
    calls++;const d=providerPayload(init);
    assert.equal(d.text,original);
    const gaps=d.gaps as Array<{id:string;text:string}>;
    assert.equal(gaps.length,4);assert.equal(gaps.some(g=>/^\s*the\s*$/iu.test(g.text)),false);
    assert.deepEqual(gaps.map(g=>g.id),["g0","g1","g2","g3"]);
    return envelope({segments:gaps.map(g=>[g.id,"\u8bd1"+g.text]).reverse()});
  });
  const value=await p.translate({text,blockId:"synthetic-article"},signal(),{protocol:"single"});
  assert.equal(calls,1);
  assert.equal(text,original);
  assert.equal(value.startsWith(token(1)+token(2)+token(3)),true);
  assert.deepEqual(value.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g),original.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g));
});
test("article-local omission does not accept omitted substantive IDs, duplicate or unknown IDs or blank prose",async()=>{
  const text="The[[LOCK_a1]][[LOCK_a2]][[LOCK_a3]] renderer uses a library[[LOCK_a4]][[LOCK_a5]][[LOCK_a6]][[LOCK_a7]] with a compatible module[[LOCK_a8]] per run.";
  for(const defect of ['missing','duplicate','unknown','empty','echo'] as const){
    let calls=0;
    const p=createProvider(realConfig,async(_url,init)=>{
      calls++;const d=providerPayload(init),gaps=d.gaps as Array<{id:string;text:string}>;
      const pairs=gaps.map(g=>[g.id,defect==='echo'?g.text:"\u8bd1"+g.text]);
      if(defect==='missing')pairs.pop();
      if(defect==='duplicate')pairs[1][0]=pairs[0][0];
      if(defect==='unknown')pairs[0][0]='g999';
      if(defect==='empty')pairs[0][1]=' ';
      return envelope({segments:calls===1?pairs:pairs.map(([id,translation])=>({id,translation}))});
    });
    // In automatic mode compact structural failure can request precisely one
    // sparse-ID retry. The fake server deliberately fails again by the same defect.
    await assert.rejects(p.translate({text,blockId:"synthetic-negative"},signal()),e=>e instanceof ProviderError&&e.code==="SCHEMA");
    assert.equal(calls,2);
  }
});
test("no arbitrary article elision outside narrow leading definite article; valid sparse response accepted after one bounded fallback",async()=>{
  const text="The[[LOCK_a1]][[LOCK_a2]][[LOCK_a3]] renderer uses a library[[LOCK_a4]][[LOCK_a5]][[LOCK_a6]][[LOCK_a7]] with a compatible module[[LOCK_a8]] per run.";
  let calls=0;
  const p=createProvider(realConfig,async(_url,init)=>{
    calls++;const d=providerPayload(init),gaps=d.gaps as Array<{id:string;text:string}>;
    if(calls===1)return envelope({segments:gaps.slice(1).map(g=>[g.id,"\u8bd1"+g.text])});
    assert.deepEqual(gaps.map(g=>g.id),["g3","g7","g8"]);
    return envelope({segments:gaps.map(g=>({id:g.id,translation:"\u8bd1"+g.text})).reverse()});
  });
  const val=await p.translate({text,blockId:"synthetic-retry"},signal());
  assert.equal(calls,2);assert.equal(val.startsWith("[[LOCK_a1]]"),true);
  for(const leading of ["A","An","Theorem","The model"]){
    const nonElidable=text.replace(/^The/,leading);
    const checked=createProvider(realConfig,async(_url,init)=>{
      const d=providerPayload(init);assert.equal(d.gaps[0].text,leading);
      return envelope({segments:d.gaps.map((g:{id:string;text:string})=>[g.id,"\u8bd1"+g.text])});
    });
    await checked.translate({text:nonElidable,blockId:"synthetic-no-elision"},signal(),{protocol:"compact"});
  }
});

test("segment diagnostics reveal only shape and aggregate counts without relaxing parser",async()=>{
  const text="The[[LOCK_a1]][[LOCK_a2]][[LOCK_a3]] renderer uses a library[[LOCK_a4]][[LOCK_a5]][[LOCK_a6]][[LOCK_a7]] with a compatible module[[LOCK_a8]] per run.";
  const forbidden="PRIVATE_SYNTHETIC_ID";
  let calls=0;
  const provider=createProvider(realConfig,async(_url,init)=>{
    calls++;const d=providerPayload(init),g=d.gaps as Array<{id:string;text:string}>,first=g[0].id;
    // First protocol returns a plausible object-map, not the required array.
    if(calls===1)return envelope({segments:{[first]:"\u8bd1"+forbidden,[forbidden]:"private-value"}});
    // Second protocol returns array of malformed entries with missing/doubled
    // IDs, no letters, raw slash and reserved syntax. No content may escape.
    return envelope({segments:[{id:first,translation:" "},{id:first,translation:"[[LOCK_a9]]"+forbidden+"\\command"},{id:forbidden,translation:17}]});
  });
  let first:ProviderError|undefined,second:ProviderError|undefined;
  try{await provider.translate({text,blockId:forbidden},signal(),{protocol:'single'});}catch(e){assert.ok(e instanceof ProviderError);first=e;}
  assert.equal(first?.translationFallback,'segments');
  const d=first?.segmentDiagnostic;
  assert.ok(d);assert.equal(d.protocol,'compact');assert.equal(d.stage,'shape');assert.equal(d.root,'object');assert.equal(d.collection,'object');assert.equal(d.expected,3);assert.equal(d.actual,2);assert.equal(d.unknownIds,1);assert.equal(d.missingIds,2);
  assert.equal(calls,1);
  try{await provider.translate({text,blockId:forbidden},signal(),{protocol:'segments'});}catch(e){assert.ok(e instanceof ProviderError);second=e;}
  const d2=second?.segmentDiagnostic;
  assert.ok(d2);assert.equal(d2.protocol,'sparse');assert.equal(d2.stage,'entry');assert.equal(d2.duplicateIds,1);assert.equal(d2.unknownIds,1);assert.equal(d2.missingIds,2);assert.equal(d2.blank,1);assert.equal(d2.noLetters,1);assert.equal(d2.reserved,1);assert.equal(d2.backslash,1);assert.equal(d2.valueNumber,1);assert.equal(d2.valueType,1);
  assert.equal(calls,2);
  for(const e of [first,second]){
    assert.ok(e);const out=formatSegmentDiagnostic(e.segmentDiagnostic);assert.ok(out);
    assert.doesNotMatch(out,/PRIVATE_SYNTHETIC|private-value|command|LOCK_a9|example\.invalid|test-model/);
    assert.doesNotMatch(e.message,/PRIVATE_SYNTHETIC|private-value|command|LOCK_a9|example\.invalid|test-model/);
  }
});
test("diagnostic categories distinguish root arrays, invalid value/ID types, and unchanged projected English echo",async()=>{
  const text="The[[LOCK_a1]][[LOCK_a2]][[LOCK_a3]] renderer uses a library[[LOCK_a4]][[LOCK_a5]][[LOCK_a6]][[LOCK_a7]] with a compatible module[[LOCK_a8]] per run.";
  for(const mode of ['root-array','types','echo'] as const){
    const p=createProvider(realConfig,async(_url,init)=>{
      const d=providerPayload(init),g=d.gaps as Array<{id:string;text:string}>;
      if(mode==='root-array')return envelope(["Private shape data",17,true]);
      if(mode==='types')return envelope({segments:[[12,{}],[g[1].id,null],[g[2].id,true]]});
      return envelope({segments:g.map(x=>[x.id,x.text])});
    });
    await assert.rejects(p.translate({text,blockId:'synthetic'},signal(),{protocol:'compact'}),e=>{
      assert.ok(e instanceof ProviderError);const d=e.segmentDiagnostic;assert.ok(d);
      if(mode==='root-array'){assert.equal(d.root,'array');assert.equal(d.collection,'missing');assert.equal(d.actual,3);}
      else if(mode==='types'){assert.equal(d.invalidIds,1);assert.equal(d.valueObject,1);assert.equal(d.valueNull,1);assert.equal(d.valueBoolean,1);assert.equal(d.valueType,3);}
      else {assert.equal(d.stage,'result');assert.equal(d.resultEcho,1);}
      assert.doesNotMatch(e.message,/Private shape data/);return true;
    });
  }
  assert.equal(formatSegmentDiagnostic(undefined),undefined);
  assert.equal(formatSegmentDiagnostic({protocol:"private-endpoint",stage:"entry",root:"object",collection:"array"}),undefined);
});

test("known input ordinal and punctuation/digit counts do not disclose IDs or loosen validation",async()=>{
  const text="The[[LOCK_a1]][[LOCK_a2]][[LOCK_a3]] renderer uses a library[[LOCK_a4]][[LOCK_a5]][[LOCK_a6]][[LOCK_a7]] with a compatible module[[LOCK_a8]] per run.";
  let calls=0;
  const provider=createProvider(realConfig,async(_url,init)=>{
    calls++;const d=providerPayload(init),g=d.gaps as Array<{id:string;text:string}>;
    return envelope({segments:[[g[2].id,"\u3002"],["PRIVATE_UNKNOWN_ID","987.6"],[g[0].id,"\u8bd1"]]});
  });
  await assert.rejects(provider.translate({text,blockId:"synthetic"},signal(),{protocol:'compact'}),e=>{
    assert.ok(e instanceof ProviderError);const d=e.segmentDiagnostic;assert.ok(d);
    assert.equal(d.firstNoLettersOrdinal,3);assert.equal(d.punctuationOnly,1);assert.equal(d.digitOnly,1);assert.equal(d.noLetters,2);
    assert.equal(d.unknownIds,1);assert.equal(d.missingIds,1);
    assert.doesNotMatch(e.message,/PRIVATE_UNKNOWN_ID|987\.6/);
    assert.match(e.message,/firstNoLettersOrdinal=3,punctuationOnly=1,digitOnly=1/);
    return true;
  });
  assert.equal(calls,1);
});

// Same structural failure, wholly synthetic prose and placeholders.
test("isolated trailing on average. is translated locally; complete 7-sentence high-lock paragraph uses one request",async()=>{
  const token=(n:number)=>"[[LOCK_a"+n+"]]";
  const text="The"+token(1)+token(2)+token(3)+" renderer uses a library"+token(4)+token(5)+token(6)+token(7)+" with a compatible module. Another runner reads records"+token(8)+token(9)+token(10)+" and prepares output. Every record is validated. Local metadata controls formatting. A separate process schedules work. The final sample records the duration"+token(11)+token(12)+token(13)+" on average. ";
  let calls=0;
  const p=createProvider(realConfig,async(_url,init)=>{
    calls++;const d=providerPayload(init),gaps=d.gaps as Array<{id:string;text:string}>;
    assert.equal(d.hostHandledAverage,true);
    assert.equal(d.text.endsWith(token(13)+" . "),true);
    assert.doesNotMatch(d.text,/on average\./i);
    assert.equal(gaps.length,3);
    assert.deepEqual(gaps.map(g=>g.id),["g0","g1","g2"]);
    assert.ok(gaps.every(g=>!/^\s*(?:the|on average\.)\s*$/iu.test(g.text)));
    return envelope({segments:gaps.map(g=>[g.id,"\u8bd1"+g.text]).reverse()});
  });
  const output=await p.translate({text,blockId:"synthetic-average"},signal(),{protocol:"single"});
  assert.equal(calls,1);
  assert.equal(output.endsWith(token(13)+" \uff08\u5e73\u5747\uff09\u3002 "),true);
  assert.deepEqual(output.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g),text.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g));
  assert.match(text,/on average\./);
});
test("average-tail handling still rejects English echo, substantive missing/duplicate/unknown IDs and punctuation-only gap",async()=>{
  const text="The[[LOCK_a1]][[LOCK_a2]][[LOCK_a3]] renderer uses a library[[LOCK_a4]][[LOCK_a5]][[LOCK_a6]][[LOCK_a7]] with a compatible module[[LOCK_a8]] on average.";
  for(const defect of ["echo","missing","duplicate","unknown","punct"] as const){
    let calls=0;
    const p=createProvider(realConfig,async(_url,init)=>{
      calls++;const d=providerPayload(init),g=d.gaps as Array<{id:string;text:string}>;
      assert.equal(g.length,2);assert.equal(d.hostHandledAverage,true);
      const pairs=g.map(x=>[x.id,defect==="echo"?x.text:"\u8bd1"+x.text]);
      if(defect==="missing")pairs.pop();
      if(defect==="duplicate")pairs[1][0]=pairs[0][0];
      if(defect==="unknown")pairs[0][0]="g999";
      if(defect==="punct")pairs[0][1]="\u3002";
      return envelope({segments:pairs});
    });
    await assert.rejects(p.translate({text,blockId:"synthetic-negative-average"},signal(),{protocol:"compact"}),e=>{
      assert.ok(e instanceof ProviderError);assert.equal(e.code,"SCHEMA");
      if(defect==="echo")assert.equal(e.segmentDiagnostic?.resultEcho,1);
      return true;
    });
    assert.equal(calls,1);
  }
});
test("average local tail is exact, not generic short text; valid sparse recovery stays bounded",async()=>{
  const text="The[[LOCK_a1]][[LOCK_a2]][[LOCK_a3]] renderer uses a library[[LOCK_a4]][[LOCK_a5]][[LOCK_a6]][[LOCK_a7]] with a compatible module[[LOCK_a8]] on average.";
  let calls=0;
  const p=createProvider(realConfig,async(_url,init)=>{
    calls++;const d=providerPayload(init),g=d.gaps as Array<{id:string;text:string}>;
    assert.equal(d.hostHandledAverage,true);
    if(calls===1)return envelope({segments:[]});
    assert.deepEqual(g.map(x=>x.id),["g3","g7"]);
    return envelope({segments:g.map(x=>({id:x.id,translation:"\u8bd1"+x.text}))});
  });
  const recovered=await p.translate({text,blockId:"synthetic-average-retry"},signal());
  assert.equal(calls,2);assert.ok(recovered.endsWith("\uff08\u5e73\u5747\uff09\u3002"));
  for(const tail of ["on median.","at most.","on average","on average. Additional prose."]){
    const other=text.replace(/on average\.$/,tail);
    const next=createProvider(realConfig,async(_url,init)=>{
      const d=providerPayload(init);assert.equal(d.hostHandledAverage,undefined);
      assert.equal(d.gaps[d.gaps.length-1].text.trim(),tail);
      return envelope({segments:d.gaps.map((x:{id:string;text:string})=>[x.id,"\u8bd1"+x.text])});
    });
    await next.translate({text:other,blockId:"synthetic-other-tail"},signal(),{protocol:"compact"});
  }
});

function typedRegionFixture(){
  const source="A synthetic evaluation reports 42 units and offers\n  an elementary description using $x+1$ and a stable baseline.";
  const {parseSource,modelText}=require("../src/core/sourcemap");
  const block=parseSource(source,"synthetic-typed-region.tex").find((b:{editable:boolean})=>b.editable);
  assert.ok(block);
  return {source,block,text:modelText(block) as string,lockKinds:block.atoms.map((a:{kind:string})=>a.kind) as string[]};
}
test("typed anchor regions join only genuine whitespace-separated prose, preserve all hard quantities/formulas, and use one HTTP",async()=>{
  const f=typedRegionFixture(),input={text:f.text,blockId:"synthetic-typed",lockKinds:f.lockKinds};let calls=0;
  const p=createProvider(realConfig,async(_url,init)=>{
    calls++;const d=providerPayload(init);
    assert.deepEqual(d.lockKinds,f.lockKinds);assert.ok(Array.isArray(d.regions));assert.equal(d.gaps,undefined);
    assert.doesNotMatch(JSON.stringify(d),/42 units|\$x\+1\$/);
    const fullLocks=f.text.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g)!;
    const ws=new Set(fullLocks.filter((_,i)=>f.lockKinds[i]==="whitespace"));
    assert.ok(d.regions.some((r:{id:string;text:string})=>r.text.split(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g).filter(x=>/[a-z]/i.test(x)).length>=2));
    const parts=d.regions.map((r:{id:string;text:string})=>{
      const locks=r.text.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g)??[];
      assert.ok(locks.every(x=>ws.has(x)),"hard anchor never occurs in region wire");
      // Deliberately move layout whitespace relative to prose, while preserving
      // its local order; hard anchors are never produced by the model.
      return [r.id,"\u81ea\u7136\u4e2d\u6587"+locks.join("")];
    });
    return envelope({regions:parts.reverse()});
  });
  const out=await p.translate(input,signal(),{protocol:"single"});
  assert.equal(calls,1);
  assert.deepEqual(out.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g),f.text.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g));
  assert.match(out,/\u81ea\u7136\u4e2d\u6587/);
  assert.equal(f.source,"A synthetic evaluation reports 42 units and offers\n  an elementary description using $x+1$ and a stable baseline.");
});
test("typed anchor invalid/missing/duplicate/extra IDs, hard lock injection, raw new number, and layout marker loss fail closed",async()=>{
  const f=typedRegionFixture(),input={text:f.text,blockId:"synthetic-typed-bad",lockKinds:f.lockKinds};
  const hard=(f.text.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g)??[]).find((_,i)=>f.lockKinds[i]==="math")!;
  for(const defect of ["missing","duplicate","unknown","hard-lock","layout-loss","raw-digit","echo"] as const){
    let calls=0;
    const p=createProvider(realConfig,async(_url,init)=>{
      calls++;const d=providerPayload(init);
      const regions=d.regions as Array<{id:string;text:string}>;
      assert.ok(regions.length>1);
      const pairs=regions.map(r=>[r.id,"\u8bd1"+(r.text.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g)??[]).join("")]);
      if(defect==="missing")pairs.pop();
      if(defect==="duplicate")pairs[1][0]=pairs[0][0];
      if(defect==="unknown")pairs[0][0]="r999";
      if(defect==="hard-lock")pairs[0][1]+=hard;
      if(defect==="layout-loss"){const k=regions.findIndex(r=>r.text.includes("[[LOCK_"));pairs[k][1]="\u8bd1";}
      if(defect==="raw-digit")pairs[0][1]+="999";
      if(defect==="echo")for(let i=0;i<pairs.length;i++)pairs[i][1]=regions[i].text;
      return envelope({regions:pairs});
    });
    await assert.rejects(p.translate(input,signal(),{protocol:"single"}),e=>e instanceof ProviderError&&e.code==="SCHEMA"&&e.translationFallback==="segments");
    assert.equal(calls,1);
  }
});
test("typed region fallback is one bounded request; unknown kinds and wrong shape never loosen hard anchors",async()=>{
  const f=typedRegionFixture(),input={text:f.text,blockId:"synthetic-typed-retry",lockKinds:f.lockKinds};let calls=0;
  const p=createProvider(realConfig,async(_url,init)=>{
    calls++;const d=providerPayload(init);
    if(calls===1){assert.ok(d.regions);return envelope({regions:[]});}
    assert.ok(d.gaps);assert.equal(d.regions,undefined);return envelope({segments:d.gaps.map((g:{id:string;text:string})=>({id:g.id,translation:"\u8bd1"+g.text}))});
  });
  const out=await p.translate(input,signal());assert.equal(calls,2);
  assert.deepEqual(out.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g),f.text.match(/\[\[LOCK_[A-Za-z0-9_-]+\]\]/g));
  for(const kinds of [f.lockKinds.map(k=>k==="whitespace"?"PRIVATE_UNKNOWN_KIND":k),["whitespace"]]){
    const q=createProvider(realConfig,async(_url,init)=>{
      const d=providerPayload(init);assert.equal(d.regions,undefined);
      assert.doesNotMatch(JSON.stringify(d),/PRIVATE_UNKNOWN_KIND/);
      if(kinds.length===1)assert.equal(d.lockKinds,undefined);else assert.ok(d.lockKinds.includes("opaque"));
      if(d.gaps)return envelope({segments:d.gaps.map((g:{id:string;text:string})=>[g.id,"\u8bd1"+g.text])});
      return envelope({translation:"\u8bd1"+d.text});
    });
    await q.translate({...input,lockKinds:kinds},signal());
  }
});
test("typed sentence batch keeps old gaps protocol with sanitized kinds; long untouched natural prose is not cached as success",async()=>{
  const text="This report describes a synthetic example and explains how the procedure works. [[LOCK_s1]] The stable result remains consistent.";
  const p=createProvider(realConfig,async(_url,init)=>{
    const d=providerPayload(init),s=d.sentences[0];
    assert.deepEqual(s.lockKinds,["math"]);assert.equal(s.regions,undefined);
    return envelope({sentences:[{id:s.id,segments:s.gaps.map((g:{id:string;text:string},i:number)=>[g.id,i===0?g.text:"\u7ed3\u679c\u4fdd\u6301\u4e00\u81f4"])}]});
  });
  await assert.rejects(p.translateSentences!([{id:"s0",input:{text,blockId:"synthetic",lockKinds:["math"]}}],signal()),e=>e instanceof ProviderError&&e.code==="SCHEMA"&&e.segmentDiagnostic?.resultEcho===1);
});
