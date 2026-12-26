import { test } from "node:test";
import assert from "node:assert/strict";
import { Diagnostics } from "../src/host/diagnostics";
import { ProviderError } from "../src/core/provider";

const capture = () => {
  const lines: string[] = [];
  const log = new Diagnostics({ appendLine: line => lines.push(line) });
  return { lines, log };
};

test("diagnostics records successful operation, bounded elapsed milliseconds, and cancellation", () => {
  const { lines, log } = capture();
  log.record("api-test", 123.8);
  log.record("translate", 10, new ProviderError("ABORTED", "Nothing to reveal"));
  log.cancel("revise", 29);
  log.record("refresh", Infinity);
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT\S+Z phase=api-test outcome=success elapsed_ms=124$/);
  assert.match(lines[1], /phase=translate outcome=cancelled elapsed_ms=10 code=ABORTED$/);
  assert.match(lines[2], /phase=revise outcome=cancelled elapsed_ms=29 code=ABORTED$/);
  assert.match(lines[3], /phase=refresh outcome=success elapsed_ms=0$/);
  assert.ok(!lines.join("\n").includes("Nothing to reveal"));
});

test("provider errors emit only known code and valid HTTP status, not raw hints", () => {
  const { lines, log } = capture();
  log.record("api-test", 400, new ProviderError("HTTP", "Bearer EXAMPLE-KEY https://private.example/path", 401));
  log.record("translate", 999, new ProviderError("TIMEOUT", "private manuscript"));
  log.record("create-prose", -2, new ProviderError("NETWORK", "D:\\private\\paper.tex", 403));
  log.record("config", 1, new ProviderError("HTTP", "fake", 99));
  assert.match(lines[0], /outcome=failure elapsed_ms=400 code=HTTP http_status=401$/);
  assert.match(lines[1], /code=TIMEOUT$/);
  assert.match(lines[2], /elapsed_ms=0 code=NETWORK$/);
  assert.match(lines[3], /code=HTTP$/);
  assert.doesNotMatch(lines.join("\n"), /EXAMPLE-KEY|https:|private|paper\.tex|fake/);
});

test("schema failures map exact messages to a closed whitelist and redact unknown wording", () => {
  const { lines, log } = capture();
  const cases = [
    ["模型最终回答不是有效 JSON；请检查模型结构化输出支持。", "invalid-json"],
    ["模型未返回所需的 translation JSON 字段。", "missing-json"],
    ["模型改变了锁定标记的顺序或数量；未覆盖原文，可重试。", "locked-markers"],
    ["模型输出达到长度限制，未返回完整结果；请缩小段落后重试。", "length"],
    ["模型没有返回最终正文；请检查接口与模型配置。", "empty-text"],
    ["模型仅返回思考过程，未提供最终正文；请关闭深度思考后重试。", "reasoning-only"],
    ["模型最终回答不是有效 JSON；请检查模型结构化输出支持。 PRIVATE manuscript body", "invalid-schema"],
  ] as const;
  for (const [input] of cases) log.record("translate", 20, new ProviderError("SCHEMA", input));
  for (const [i, [, reason]] of cases.entries()) {
    assert.ok(lines[i].endsWith("code=SCHEMA reason=" + reason));
  }
  assert.doesNotMatch(lines.join("\n"), /PRIVATE|manuscript|模型|JSON 字段/);
});

test("unknown errors, codes, phase labels and malicious getters cannot leak or disrupt work", () => {
  const { lines, log } = capture();
  log.record("private-file.tex\nsecret", Number.NaN, new Error("PRIVATE URL key"));
  log.record("translate", 12, { code: "HTTP", status: 401, message: "SECRET" });
  log.record("translate", 12, new ProviderError("SECRET" as never, "leak"));
  const bad = new ProviderError("SCHEMA", "ignored");
  Object.defineProperty(bad, "message", { get() { throw new Error("DO NOT LOG"); } });
  log.record("translate", 12, bad);
  log.record("translate", Number.MAX_VALUE);
  assert.match(lines[0], /phase=other outcome=failure elapsed_ms=0 code=UNKNOWN$/);
  for (const line of lines.slice(1, 4)) assert.match(line, /code=UNKNOWN$/);
  assert.match(lines[4], /elapsed_ms=86400000$/);
  assert.doesNotMatch(lines.join("\n"), /private|SECRET|DO NOT LOG|URL|key|leak/);
  const disposed = new Diagnostics({ appendLine() { throw new Error("disposed"); } });
  assert.doesNotThrow(() => disposed.record("api-test", 1));
});

test("segment diagnostics use only fixed enums and bounded counts, never arbitrary fields",()=>{
  const {lines,log}=capture();
  const diagnostic={
    protocol:"compact",stage:"entry",root:"object",collection:"array",expected:4,actual:4,rootKeys:1,
    pairCount:4,objectCount:0,otherCount:0,malformed:0,missingIds:1,duplicateIds:1,unknownIds:0,invalidIds:0,
    valueType:0,valueString:4,valueArray:0,valueObject:0,valueNumber:0,valueBoolean:0,valueNull:0,valueMissing:0,valueOther:0,
    blank:1,noLetters:1,firstNoLettersOrdinal:4,punctuationOnly:1,digitOnly:0,reserved:0,backslash:0,oversized:0,resultSize:0,resultLocks:0,resultProse:0,resultEcho:0,
    unknownField:"PRIVATE_RESPONSE_CONTENT",other:"API_KEY_EXAMPLE"
  } as const;
  log.record("retry",5,new ProviderError("SCHEMA","private error",undefined,undefined,"segments",diagnostic));
  assert.match(lines[0],/segment_shape=protocol=compact,stage=entry,root=object,collection=array,expected=4,actual=4/);
  assert.match(lines[0],/missingIds=1,duplicateIds=1,unknownIds=0/);
  assert.match(lines[0],/firstNoLettersOrdinal=4,punctuationOnly=1/);
  assert.doesNotMatch(lines[0],/PRIVATE_RESPONSE_CONTENT|API_KEY_EXAMPLE|private error|unknownField/);
});
