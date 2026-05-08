import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const port = Number(process.env.PORT || 5173);
const host = process.env.HOST || "127.0.0.1";
const defaultEndpoint = "https://www.packyapi.com/v1/images/generations";
const endpointFromEnv = process.env.PACKY_API_URL || defaultEndpoint;
const upstreamTimeoutMs = Number(process.env.UPSTREAM_TIMEOUT_MS || 300000);

const sizePattern = /^(\d+)x(\d+)$/;
const qualities = new Set(["low", "medium", "high", "auto"]);

function sendJson(response, status, payload) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload));
}

function sendText(response, status, text) {
  response.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(text);
}

async function readJsonBody(request) {
  const chunks = [];
  let total = 0;

  for await (const chunk of request) {
    total += chunk.length;
    if (total > 1024 * 1024) {
      throw new Error("请求体过大。");
    }
    chunks.push(chunk);
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) {
    return {};
  }

  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("请求体不是有效 JSON。");
  }
}

function validateSize(size) {
  if (size === "auto") {
    return true;
  }

  const match = sizePattern.exec(size);
  if (!match) {
    return false;
  }

  const width = Number(match[1]);
  const height = Number(match[2]);
  const longSide = Math.max(width, height);
  const shortSide = Math.min(width, height);
  const pixels = width * height;

  return width > 0
    && height > 0
    && width <= 3840
    && height <= 3840
    && width % 16 === 0
    && height % 16 === 0
    && longSide / shortSide <= 3
    && pixels >= 655360
    && pixels <= 8294400;
}

function validateEndpoint(endpoint) {
  try {
    const parsed = new URL(endpoint);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function normalizeImages(payload, outputFormat) {
  const data = Array.isArray(payload?.data) ? payload.data : [];

  return data
    .map((item) => {
      if (item?.url) {
        return {
          src: item.url,
          url: item.url
        };
      }

      if (item?.b64_json) {
        return {
          src: `data:image/${outputFormat};base64,${item.b64_json}`,
          url: ""
        };
      }

      return null;
    })
    .filter(Boolean);
}

function upstreamErrorMessage(status, payload) {
  if (payload?.error?.message) {
    return payload.error.message;
  }

  if (typeof payload?.error === "string") {
    return payload.error;
  }

  if (payload?.message) {
    return payload.message;
  }

  return `上游接口请求失败：HTTP ${status}`;
}

function formatDuration(startedAt) {
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  return `${seconds}s`;
}

async function handleGenerate(request, response) {
  let body;

  try {
    body = await readJsonBody(request);
  } catch (error) {
    sendJson(response, 400, { error: error.message });
    return;
  }

  const endpoint = String(body.endpoint || endpointFromEnv).trim();
  const token = String(process.env.PACKY_API_TOKEN || body.apiKey || "").trim();
  const prompt = String(body.prompt || "").trim();
  const size = String(body.size || "auto").trim();
  const quality = String(body.quality || "auto").trim();
  const n = Number(body.n || 1);
  const outputFormat = "png";

  if (!prompt) {
    sendJson(response, 400, { error: "prompt 不能为空。" });
    return;
  }

  if (!token) {
    sendJson(response, 400, { error: "缺少 Sora 分组令牌。请在页面输入，或设置 PACKY_API_TOKEN。" });
    return;
  }

  if (!validateEndpoint(endpoint)) {
    sendJson(response, 400, { error: "请求地址必须是有效的 https URL。" });
    return;
  }

  if (!validateSize(size)) {
    sendJson(response, 400, { error: "尺寸不满足接口限制。" });
    return;
  }

  if (!qualities.has(quality)) {
    sendJson(response, 400, { error: "quality 必须是 low、medium、high 或 auto。" });
    return;
  }

  if (!Number.isInteger(n) || n < 1 || n > 4) {
    sendJson(response, 400, { error: "n 必须是 1 到 4 之间的整数。" });
    return;
  }

  const upstreamPayload = {
    model: "gpt-image-2",
    prompt,
    size,
    quality,
    output_format: outputFormat,
    response_format: "b64_json",
    n
  };

  let upstreamResponse;
  let raw;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, upstreamTimeoutMs);

  console.log(`[generate] start size=${size} quality=${quality} n=${n} endpoint=${new URL(endpoint).host}`);
  try {
    upstreamResponse = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${token}`,
        "Accept": "*/*"
      },
      body: JSON.stringify(upstreamPayload),
      signal: controller.signal
    });
    raw = await upstreamResponse.text();
  } catch (error) {
    const duration = formatDuration(startedAt);
    if (error?.name === "AbortError") {
      console.warn(`[generate] timeout after ${duration}`);
      sendJson(response, 504, { error: `上游接口超过 ${Math.round(upstreamTimeoutMs / 1000)} 秒仍未返回。` });
      return;
    }

    console.warn(`[generate] network error after ${duration}: ${error.message}`);
    sendJson(response, 502, { error: `无法连接上游接口：${error.message}` });
    return;
  } finally {
    clearTimeout(timeout);
  }

  let upstreamJson;

  try {
    upstreamJson = raw ? JSON.parse(raw) : {};
  } catch {
    console.warn(`[generate] invalid json after ${formatDuration(startedAt)}`);
    sendJson(response, 502, { error: "上游接口返回的不是有效 JSON。" });
    return;
  }

  if (!upstreamResponse.ok) {
    console.warn(`[generate] upstream ${upstreamResponse.status} after ${formatDuration(startedAt)}`);
    sendJson(response, upstreamResponse.status, {
      error: upstreamErrorMessage(upstreamResponse.status, upstreamJson)
    });
    return;
  }

  const images = normalizeImages(upstreamJson, outputFormat);
  if (!images.length) {
    console.warn(`[generate] empty image data after ${formatDuration(startedAt)}`);
    sendJson(response, 502, { error: "上游接口没有返回 url 或 b64_json 图片数据。" });
    return;
  }

  console.log(`[generate] success images=${images.length} after ${formatDuration(startedAt)}`);
  sendJson(response, 200, {
    created: upstreamJson.created || Math.floor(Date.now() / 1000),
    images
  });
}

async function serveStatic(pathname, response) {
  if (pathname !== "/" && pathname !== "/index.html") {
    sendText(response, 404, "Not found");
    return;
  }

  try {
    const content = await readFile(new URL("./index.html", import.meta.url));
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store"
    });
    response.end(content);
  } catch {
    sendText(response, 404, "Not found");
  }
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);

  if (url.pathname === "/api/config") {
    if (request.method !== "GET") {
      sendJson(response, 405, { error: "Method Not Allowed" });
      return;
    }

    sendJson(response, 200, {
      hasToken: Boolean(process.env.PACKY_API_TOKEN),
      endpoint: endpointFromEnv
    });
    return;
  }

  if (url.pathname === "/api/generate") {
    if (request.method !== "POST") {
      sendJson(response, 405, { error: "Method Not Allowed" });
      return;
    }

    await handleGenerate(request, response);
    return;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    sendText(response, 405, "Method Not Allowed");
    return;
  }

  await serveStatic(url.pathname, response);
});

server.listen(port, host, () => {
  console.log(`GPT Image 2 drawing app running at http://${host}:${port}`);
  console.log("Set PACKY_API_TOKEN to keep the API token on the server.");
});
