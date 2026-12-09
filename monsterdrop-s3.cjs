"use strict";
const http = require("node:http");
const { randomUUID, timingSafeEqual } = require("node:crypto");

function createServer({ key, host, upload }) {
  const origin = "https://linky1234.github.io";
  const limit = 2 * 1024 * 1024;
  let busy = false;
  if (!key || key.length < 32 || !/^[a-z0-9-]+\.cloudfront\.net$/.test(host || "")) {
    throw Error("Set S3_PUBLISH_KEY and CLOUDFRONT_HOST.");
  }
  return http.createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && req.url === "/health") return reply(200, { status: "ok" });
    res.setHeader("Vary", "Origin");
    if (req.headers.origin !== origin) return reply(403, { error: "Open the publisher from MonsterDrop." });
    res.setHeader("Access-Control-Allow-Origin", origin);
    if (req.url !== "/publish") return reply(404, { error: "Unknown endpoint." });
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type, X-MonsterDrop-S3-Key" });
      return res.end();
    }
    if (req.method !== "POST") return reply(405, { error: "Use POST." });
    const supplied = Buffer.from(String(req.headers["x-monsterdrop-s3-key"] || ""));
    const expected = Buffer.from(key);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return reply(403, { error: "Incorrect publisher connection key." });
    }
    if (req.headers["content-type"] !== "application/octet-stream") {
      return reply(415, { error: "Select an HTML file to upload." });
    }
    if (busy) return reply(409, { error: "Another file is publishing." });
    busy = true;
    try {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > limit) return reply(413, { error: "The file must be 2 MiB or smaller." });
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);
      if (!body.length || body.includes(0)) {
        return reply(400, { error: "Choose a nonempty UTF-8 HTML file." });
      }
      try { new TextDecoder("utf-8", { fatal: true }).decode(body); } catch {
        return reply(400, { error: "Save the HTML file using UTF-8 encoding." });
      }
      const objectKey = "monsterdrop/" + randomUUID() + "/index.html";
      await upload(objectKey, body);
      return reply(201, { url: "https://" + host + "/" + objectKey });
    } catch (error) {
      const code = error.$metadata?.httpStatusCode;
      return reply(502, { error: "Upload not confirmed. Check the S3 bucket, region and publisher permissions." +
        (Number.isInteger(code) ? " AWS HTTP " + code + "." : "") });
    } finally {
      busy = false;
    }
  });
}

if (require.main === module) {
  const { S3Client, PutObjectCommand } = require("@aws-sdk/client-s3");
  if (!process.env.S3_BUCKET || !process.env.AWS_REGION) throw Error("Set S3_BUCKET and AWS_REGION.");
  const client = new S3Client({ region: process.env.AWS_REGION, maxAttempts: 2 });
  const server = createServer({
    key: process.env.S3_PUBLISH_KEY,
    host: process.env.CLOUDFRONT_HOST,
    upload: (Key, Body) => client.send(new PutObjectCommand({
      Bucket: process.env.S3_BUCKET, Key, Body,
      ContentType: "text/html; charset=utf-8",
      IfNoneMatch: "*"
    }), { abortSignal: AbortSignal.timeout(30000) })
  });
  server.requestTimeout = 20000;
  server.listen(Number(process.env.PORT) || 10000, "0.0.0.0");
}
module.exports = { createServer };
