#!/usr/bin/env node
/**
 * 网关模型能力探测 - 逐个模型验证是否为 chat 模型、是否出 thinking 块、是否调工具.
 *
 * 用法:
 *   node probe-gateway-models.mjs            探测全部模型
 *   node probe-gateway-models.mjs GLM        只探测 id 含该子串的模型
 *   PI_CPA_BASE_URL=... PI_CPA_API_KEY=... node probe-gateway-models.mjs
 *
 * 判据:
 *   - 协议层错误 -> 模型不可用 (410 Gone / not a chat model / model_not_found)
 *   - 正常返回但无 thinking 块 -> 记 unknown, 不能直接判死: 同一模型不同档位的
 *     thinking 字符数波动很大, 只有反复探到 0 才可信
 *   - rate_limit / capacity / timeout 不是能力判据, 会重试
 *   - 设 PI_CPA_PROBE_IMAGE=1 时额外探一次图片输入: 能正常返回即视为支持,
 *     明确报 does not support image / multimodal 未启用则视为不支持
 */

const BASE = (process.env.PI_CPA_BASE_URL || "http://localhost:8317").replace(/\/+$/, "");
const KEY = process.env.PI_CPA_API_KEY || "key";
const FILTER = process.argv[2] || "";
const TIMEOUT_MS = Number(process.env.PI_CPA_PROBE_TIMEOUT_MS || 200_000);
const MAX_ATTEMPTS = 3;

const ASK =
  "A bat and a ball cost $1.10 together. The bat costs $1.00 more than the ball. How much does the ball cost? Think it through, then answer.";
const TOOL_PROMPT = "Call the ping tool with x=1. Then say done.";
const TOOLS = [
  {
    name: "ping",
    description: "ping",
    input_schema: { type: "object", properties: { x: { type: "string" } } },
  },
];

const IMAGE_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAYklEQVR4nO3PMQ0AIADAMEAD/pUhBhEcDcmqYJtn7/GzpQNeNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaA1oDWgNaBdQ5MBhKWjHDQAAAAASUVORK5CYII=";
const IMAGE_PROMPT = "What color is this image? Answer with one word.";
const PROBE_IMAGE = process.env.PI_CPA_PROBE_IMAGE === "1";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function errorText(raw) {
  try {
    const parsed = JSON.parse(raw);
    let message = parsed?.error?.message ?? parsed?.message ?? raw;
    try {
      // 网关有时把上游 JSON 塞进 message 字符串里
      const inner = JSON.parse(message);
      message = inner?.detail?.error?.message ?? inner?.error?.message ?? message;
    } catch {
      // 不是嵌套 JSON, 保持原样
    }
    const status = parsed?.error?.status ? `${parsed.error.status} ` : "";
    return `${status}${String(message)}`.slice(0, 120);
  } catch {
    return raw.slice(0, 120);
  }
}

async function call(model, { thinking, tools, image }) {
  const body = {
    model,
    max_tokens: 1024,
    ...(thinking ? { thinking: { type: "adaptive" }, output_config: { effort: "high" } } : {}),
    ...(tools ? { tools: TOOLS } : {}),
    messages: [
      {
        role: "user",
        content: image
          ? [
              { type: "image", source: { type: "base64", media_type: "image/png", data: IMAGE_B64 } },
              { type: "text", text: IMAGE_PROMPT },
            ]
          : tools
            ? TOOL_PROMPT
            : ASK,
      },
    ],
  };
  const response = await fetch(`${BASE}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const raw = await response.text();
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // 非 JSON 响应按错误处理
  }
  if (!parsed || parsed.type === "error" || parsed.error) {
    return { kind: "error", detail: errorText(raw) };
  }
  const blocks = Array.isArray(parsed.content) ? parsed.content : [];
  const thinkChars = blocks
    .filter((block) => block.type === "thinking")
    .reduce((total, block) => total + (block.thinking || "").length, 0);
  const text = blocks
    .filter((block) => block.type === "text")
    .map((block) => block.text || "")
    .join("");
  return {
    kind: "ok",
    thinkChars,
    toolCalls: blocks.filter((b) => b.type === "tool_use").length,
    text,
  };
}

async function callWithRetry(model, options) {
  let last = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      last = await call(model, options);
    } catch (error) {
      last = { kind: "exception", detail: String(error?.message || error).slice(0, 80) };
    }
    const retriable =
      last.kind === "exception" ||
      (last.kind === "error" && /rate_limit|capacity|cooling/i.test(last.detail));
    if (!retriable || attempt === MAX_ATTEMPTS) {
      return last;
    }
    process.stderr.write(`  retry ${model} (${attempt}/${MAX_ATTEMPTS}): ${last.detail || "timeout"}\n`);
    await sleep(12_000);
  }
  return last;
}

const listing = await fetch(`${BASE}/v1/models`, { headers: { authorization: `Bearer ${KEY}` } });
if (!listing.ok) {
  console.error(`gateway ${BASE}/v1/models -> ${listing.status}`);
  process.exit(1);
}
const all = (await listing.json()).data.map((entry) => entry.id);
const ids = FILTER ? all.filter((id) => id.includes(FILTER)) : all;
console.log(`${BASE} | 共 ${all.length} 个, 探测 ${ids.length} 个`);

const rows = [];
for (const id of ids) {
  const think = await callWithRetry(id, { thinking: true, tools: false });
  if (think.kind !== "ok") {
    rows.push([id, "no", "-", "-", "-", think.detail]);
    continue;
  }
  const tool = await callWithRetry(id, { thinking: false, tools: true });
  const toolVerdict =
    tool.kind === "ok" ? (tool.toolCalls > 0 ? "yes" : "no") : `err:${tool.detail.slice(0, 40)}`;
  const thinkVerdict = think.thinkChars > 0 ? `yes(${think.thinkChars})` : "unknown(0)";
  let imageVerdict = "-";
  if (PROBE_IMAGE) {
    const image = await callWithRetry(id, { thinking: false, tools: false, image: true });
    if (image.kind === "ok") {
      imageVerdict = /\bred\b/i.test(image.text || "") ? "yes(red)" : "yes";
    } else if (/does not support image|multimodal.*not enabled|not support.*image/i.test(image.detail)) {
      imageVerdict = "no";
    } else {
      imageVerdict = `err:${image.detail.slice(0, 40)}`;
    }
  }
  rows.push([id, "yes", thinkVerdict, toolVerdict, imageVerdict, ""]);
}

const header = ["model", "chat", "thinking", "tool_use", "image", "note"];
const widths = header.map((name, index) =>
  Math.max(name.length, ...rows.map((row) => String(row[index] ?? "").length)),
);
const format = (cells) =>
  cells.map((cell, index) => String(cell ?? "").padEnd(widths[index])).join("  ");
console.log(format(header));
for (const row of rows) {
  console.log(format(row));
}
