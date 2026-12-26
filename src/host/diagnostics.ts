import { ProviderError,formatSegmentDiagnostic } from "../core/provider";

/** vscode.OutputChannel satisfies this interface; plain injected sinks make testing isolated. */
export interface DiagnosticSink {
  appendLine(line: string): void;
}
export type DiagnosticPhase = "api-test" | "settings-test" | "settings-save" |
  "translate" | "revise" | "create-prose" | "apply" | "refresh" | "connect" |
  "open" | "config" | "load" | "save" | "retry" | "other";
type Outcome = "success" | "failure" | "cancelled";
type KnownCode = "CONFIG" | "ABORTED" | "TIMEOUT" | "NETWORK" | "HTTP" | "SCHEMA";
type Reason = "invalid-json" | "missing-json" | "locked-markers" | "length" |
  "empty-text" | "reasoning-only" | "protocol-shape" | "unfinished" | "non-text" |
  "refusal" | "invalid-schema";

const PHASES = new Set<string>([
  "api-test", "settings-test", "settings-save", "translate", "revise", "create-prose",
  "apply", "refresh", "connect", "open", "config", "load", "save", "retry", "other",
]);
const CODES = new Set<string>(["CONFIG", "ABORTED", "TIMEOUT", "NETWORK", "HTTP", "SCHEMA"]);

// Exact comparison against trusted, source-defined messages. Never copy the message to output.
// Unknown provider error wording maps to invalid-schema (no raw content, fragments or URLs).
const SCHEMA_REASONS = new Map<string, Reason>([
  ["模型最终回答不是有效 JSON；请检查模型结构化输出支持。", "invalid-json"],
  ["模型未返回所需的 translation JSON 字段。", "missing-json"],
  ["模型改变了锁定标记的顺序或数量；未覆盖原文，可重试。", "locked-markers"],
  ["模型输出达到长度限制，未返回完整结果；请缩小段落后重试。", "length"],
  ["模型没有返回最终正文；请检查接口与模型配置。", "empty-text"],
  ["模型仅返回思考过程，未提供最终正文；请关闭深度思考后重试。", "reasoning-only"],
  ["接口返回体不是 Chat Completions JSON 对象。", "protocol-shape"],
  ["接口未返回唯一 Chat Completions 候选；请检查接口协议。", "protocol-shape"],
  ["模型未正常完成回答；未使用不完整内容。", "unfinished"],
  ["接口正文包含非文本内容，未解析。", "non-text"],
  ["模型未返回可使用的正文回答。", "refusal"],
]);

function safePhase(value: unknown): DiagnosticPhase {
  return typeof value === "string" && PHASES.has(value) ? value as DiagnosticPhase : "other";
}
function safeElapsed(value: unknown): number {
  // Durations are bounded integers; never stringify untrusted input.
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(86_400_000, Math.max(0, Math.round(value))) : 0;
}
function classify(error: unknown): { code: KnownCode | "UNKNOWN"; status?: number; reason?: Reason; segmentShape?:string } {
  try {
    if (!(error instanceof ProviderError)) return { code: "UNKNOWN" };
    const rawCode: unknown = error.code;
    if (typeof rawCode !== "string" || !CODES.has(rawCode)) return { code: "UNKNOWN" };
    const code = rawCode as KnownCode;
    const info: { code: KnownCode; status?: number; reason?: Reason; segmentShape?:string } = { code };
    // Only a trusted ProviderError HTTP status may appear. Unknown errors and fields are ignored.
    const status: unknown = error.status;
    if (code === "HTTP" && typeof status === "number" && Number.isInteger(status)
        && status >= 100 && status <= 599) info.status = status;
    if (code === "SCHEMA") {
      info.segmentShape=formatSegmentDiagnostic(error.segmentDiagnostic);
      const message: unknown = error.message;
      info.reason = typeof message === "string" ? SCHEMA_REASONS.get(message) ?? "invalid-schema" : "invalid-schema";
    }
    return info;
  } catch {
    // Defensive against unusual subclasses/getters; diagnostics cannot fail the real operation.
    return { code: "UNKNOWN" };
  }
}

/**
 * Privacy-preserving operation diagnostics. Never log dynamic messages, URLs, model names,
 * API keys, block/operation IDs, manuscript text, request/response payloads, file names or paths.
 * The caller should pass only phase, elapsed milliseconds, and error (if any).
 */
export class Diagnostics {
  constructor(private readonly sink: DiagnosticSink) {}

  /** No error = success. A ProviderError ABORTED = cancellation. Every other error = failure. */
  record(phase: DiagnosticPhase | string, elapsedMs: number, error?: unknown): void {
    if (error === undefined) {
      this.write(phase, elapsedMs, "success");
      return;
    }
    const info = classify(error);
    this.write(phase, elapsedMs, info.code === "ABORTED" ? "cancelled" : "failure", info);
  }

  /** Explicit cancellation when the caller aborts/skips a stale operation without throwing. */
  cancel(phase: DiagnosticPhase | string, elapsedMs: number): void {
    this.write(phase, elapsedMs, "cancelled", { code: "ABORTED" });
  }

  private write(phase: unknown, elapsedMs: unknown, outcome: Outcome,
    info?: { code: KnownCode | "UNKNOWN"; status?: number; reason?: Reason; segmentShape?:string }): void {
    try {
      const fields = [
        new Date().toISOString(), "phase=" + safePhase(phase),
        "outcome=" + outcome, "elapsed_ms=" + safeElapsed(elapsedMs),
      ];
      if (info) {
        fields.push("code=" + info.code);
        if (info.status !== undefined) fields.push("http_status=" + info.status);
        if (info.reason) fields.push("reason=" + info.reason);
        if (info.segmentShape) fields.push("segment_shape=" + info.segmentShape);
      }
      this.sink.appendLine(fields.join(" "));
    } catch {
      // Output channel may be disposed during shutdown. Do not disturb the host's result.
    }
  }
}
