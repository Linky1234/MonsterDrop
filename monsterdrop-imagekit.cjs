"use strict";
const http = require("node:http");
const { timingSafeEqual } = require("node:crypto");

function createServer({ key, upload }) {
  const origin = "https://linky1234.github.io";
  const limit = 2 * 1024 * 1024;
  let busy = false;
  if (!key || key.length < 32) {
    throw Error("Set IMAGEKIT_PUBLISH_KEY to at least 32 characters.");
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
      res.writeHead(204, { "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "Content-Type, X-MonsterDrop-ImageKit-Key, X-Filename" });
      return res.end();
    }
    if (req.method !== "POST") return reply(405, { error: "Use POST." });
    const supplied = Buffer.from(String(req.headers["x-monsterdrop-imagekit-key"] || ""));
    const expected = Buffer.from(key);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return reply(403, { error: "Incorrect publisher connection key." });
    }
    if (req.headers["content-type"] !== "application/octet-stream") {
      return reply(415, { error: "Select an HTML or SVG file to upload." });
    }
    const name = String(req.headers['x-filename'] || '');
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,110}\.(html?|svg)$/i.test(name)) {
      return reply(400, { error: 'Use a valid HTML or SVG filename.' });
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
        return reply(400, { error: "Choose a nonempty UTF-8 HTML or SVG file." });
      }
      try { new TextDecoder("utf-8", { fatal: true }).decode(body); } catch {
        return reply(400, { error: "Save the HTML file using UTF-8 encoding." });
      }
      const url = new URL(await upload(name, body));
      if (url.origin !== "https://ik.imagekit.io" || url.username || url.password) {
        throw Error("Unexpected upload URL.");
      }
      return reply(201, { url: url.href });
    } catch (error) {
      return reply(502, { error: Number.isInteger(error.status)
        ? "ImageKit returned HTTP " + error.status + ". Check the private key and upload permissions."
        : "Upload not confirmed. Check the ImageKit Media Library before trying again." });
    } finally {
      busy = false;
    }
  });
}

async function uploadToImageKit(privateKey, name, body, request = fetch) {
  const data = new FormData();
  data.set("file", new Blob([body], {
    type: /\.svg$/i.test(name) ? "image/svg+xml" : "text/html"
  }), name);
  data.set("fileName", name);
  data.set("folder", "/monsterdrop");
  data.set("useUniqueFileName", "true");
  const response = await request("https://upload.imagekit.io/api/v1/files/upload", {
    method: "POST",
    headers: { Authorization: "Basic " + Buffer.from(privateKey + ":").toString("base64") },
    body: data,
    redirect: "error",
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw Object.assign(Error("ImageKit upload failed."), { status: response.status });
  return (await response.json()).url;
}

if (require.main === module) {
  const privateKey = process.env.IMAGEKIT_PRIVATE_KEY;
  if (!privateKey) throw Error("Set IMAGEKIT_PRIVATE_KEY in the server environment.");
  const server = createServer({
    key: process.env.IMAGEKIT_PUBLISH_KEY,
    upload: (name, body) => uploadToImageKit(privateKey, name, body)
  });
  server.requestTimeout = 20000;
  server.listen(Number(process.env.PORT) || 10000, "0.0.0.0");
}
module.exports = { createServer, uploadToImageKit };
