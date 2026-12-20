import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { pipeline } from "node:stream/promises";

import { base, downloadDisabled, handlePattern, loadProfile, lookupVideos, maxVideos, videoDetail, videoPattern } from "./tiktok.mjs";

const page = await readFile(new URL("./index.html", import.meta.url));
const host = process.env.HOST ?? "127.0.0.1";
const port = Number(process.env.PORT ?? 4765);
const isLocal = host === "127.0.0.1" || host === "localhost";
const cache = new Map();
const profileRequests = new Map();

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

const run = promisify(execFile);
const maxBytes = 150 * 1024 * 1024;
const maxBatchBytes = 300 * 1024 * 1024;
const maxBatchSize = 20;
let active = 0;
let activeLookups = 0;

async function getMp4(handle, id, directory, signal, timeout = 180000) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  const item = await videoDetail(handle, id, AbortSignal.any([deadline, AbortSignal.timeout(6500)])).catch(() => null);
  deadline.throwIfAborted();
  if (downloadDisabled(item)) {
    throw Object.assign(new Error("O criador desativou o download deste vídeo."), { status: 403 });
  }
  const file = join(directory, `tiktok-${id}.mp4`);
  await run("yt-dlp", [
    "--ignore-config", "--no-playlist", "--quiet", "--no-progress",
    "--socket-timeout", "20", "--max-filesize", "150M",
    "--match-filter", "duration < 600",
    "--format", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]",
    "--merge-output-format", "mp4",
    "--output", join(directory, `tiktok-${id}.%(ext)s`),
    "--", `${base}/@${handle}/video/${id}`,
  ], { windowsHide: true, signal: deadline });
  const files = await readdir(directory);
  if (!files.includes(`tiktok-${id}.mp4`)) {
    throw Object.assign(new Error("O baixador não gerou um MP4. Confira se o vídeo tem menos de 10 minutos e até 150 MB."), { status: 422 });
  }
  const { size } = await stat(file);
  if (!size || size > maxBytes) throw Object.assign(new Error("Arquivo vazio ou acima de 150 MB."), { status: 422 });
  return { file, size };
}

function downloadError(error) {
  if (error.status) return { status: error.status, message: error.message };
  if (error.name === "AbortError" || error.name === "TimeoutError") {
    return { status: 504, message: "O download levou mais tempo que o permitido." };
  }
  if (error.code === "ENOENT") {
    return { status: 503, message: "O servidor não encontrou o yt-dlp. No Windows, execute Instalar-Baixador.cmd." };
  }
  if (/ffmpeg/i.test(error.stderr ?? "")) {
    return { status: 503, message: "Este vídeo precisa do FFmpeg. No Windows, execute Instalar-Baixador.cmd." };
  }
  return { status: 422, message: "O baixador não conseguiu gerar o MP4. Confira o vídeo no TikTok ou atualize o yt-dlp." };
}

async function download(res, handle, ids, batch = false) {
  if (active >= 2) return json(res, 429, { error: "Aguarde um download terminar." });
  active++;
  let directory;
  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => { if (!res.writableFinished) controller.abort(); };
  res.once("close", abort);
  try {
    directory = await mkdtemp(join(tmpdir(), "tokrank-"));
    let file, name, contentType;
    if (!batch) {
      ({ file } = await getMp4(handle, ids[0], directory, signal));
      name = `tiktok-${ids[0]}.mp4`;
      contentType = "video/mp4";
    } else {
      const entries = [];
      const failures = [];
      const deadline = Date.now() + 120000;
      let remainingBytes = maxBatchBytes;
      for (const id of ids) {
        signal.throwIfAborted();
        try {
          const remainingTime = deadline - Date.now();
          if (remainingTime <= 0) throw Object.assign(new Error("Tempo do lote esgotado."), { status: 504 });
          if (remainingBytes <= 0) throw Object.assign(new Error("Limite de 300 MB do ZIP atingido."), { status: 422 });
          const video = await getMp4(handle, id, directory, signal, Math.min(remainingTime, 45000));
          if (video.size > remainingBytes) {
            await rm(video.file, { force: true });
            throw Object.assign(new Error("Este vídeo ultrapassaria o limite de 300 MB do ZIP."), { status: 422 });
          }
          remainingBytes -= video.size;
          entries.push(`tiktok-${id}.mp4`);
        } catch (error) {
          if (error.code === "ENOENT" || signal.aborted) throw error;
          for (const partial of await readdir(directory)) {
            if (partial.startsWith(`tiktok-${id}.`)) await rm(join(directory, partial), { force: true });
          }
          const reason = downloadError(error).message;
          failures.push(`${base}/@${handle}/video/${id} — ${reason}`);
        }
      }
      if (!entries.length) return json(res, 422, { error: "Nenhum vídeo do lote foi baixado.", failures });
      if (failures.length) {
        await writeFile(join(directory, "falhas.txt"), failures.join("\r\n") + "\r\n", "utf8");
        entries.push("falhas.txt");
      }
      name = `tokrank-${handle}.zip`;
      file = join(directory, name);
      contentType = "application/zip";
      try {
        const windows = process.platform === "win32";
        await run(windows ? "tar.exe" : "zip",
          windows ? ["-a", "-cf", name, ...entries] : ["-0", "-q", name, ...entries],
          { cwd: directory, timeout: 180000, windowsHide: true, signal });
      } catch {
        return json(res, 500, { error: "Não foi possível criar o ZIP. Verifique se tar.exe (Windows) ou zip (Linux/macOS) está disponível." });
      }
      res.setHeader("X-TokRank-Downloaded", String(entries.length - Number(failures.length > 0)));
      res.setHeader("X-TokRank-Failed", String(failures.length));
    }
    const { size } = await stat(file);
    res.writeHead(200, {
      "Content-Type": contentType, "Content-Length": size,
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    });
    await pipeline(createReadStream(file), res);
  } catch (error) {
    if (res.headersSent || res.destroyed) return;
    const { status, message } = downloadError(error);
    return json(res, status, { error: message });
  } finally {
    res.off("close", abort);
    if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    active--;
  }
}

async function serveProfile(res, handle, limit) {
  const cached = cache.get(handle);
  const previous = cached?.expires > Date.now() ? cached.data : null;
  try {
    let data = previous;
    if (!data || (data.videos.length < limit && !data.end)) {
      const key = `${handle}:${limit}`;
      let request = profileRequests.get(key);
      if (!request) {
        if (profileRequests.size >= 4) return json(res, 429, { error: "Há várias consultas em andamento. Tente novamente em instantes." });
        request = loadProfile(handle, limit, previous).then(result => {
          const current = cache.get(handle)?.data;
          const canSave = !current || current.videos.length <= result.videos.length ||
            cache.get(handle).expires <= Date.now() || result.profile.status === "Privado";
          if (canSave) {
            if (cache.size >= 40 && !cache.has(handle)) cache.delete(cache.keys().next().value);
            cache.set(handle, { data: result, expires: Date.now() + 180000 });
          }
          return result;
        }).finally(() => profileRequests.delete(key));
        profileRequests.set(key, request);
      }
      data = await request;
    }
    const videos = data.videos.slice(0, limit);
    return json(res, 200, {
      ...data.profile,
      videos,
      maxVideos,
      maxBatchSize,
      hasMore: videos.length < data.videos.length || (!data.end && videos.length < maxVideos),
      notice: videos.length < limit ? data.notice : "",
    });
  } catch (error) {
    return json(res, error.status ?? 502, { error: error.message });
  }
}

const server = createServer(async (req, res) => {
  if (!req.url?.startsWith("/") || req.url.startsWith("//")) return json(res, 400, { error: "Endereço inválido." });
  const url = new URL(req.url, "http://localhost");
  if (req.method !== "GET") return json(res, 405, { error: "Método inválido." });

  if (url.pathname === "/healthz") return json(res, 200, { status: "ok" });
  if (isLocal && !["127.0.0.1:" + port, "localhost:" + port, "localhost"].includes(req.headers.host)) {
    return json(res, 403, { error: "Acesso local necessário." });
  }
  if (url.pathname === "/") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    return res.end(page);
  }
  if (!["/api/profile", "/api/videos", "/api/download", "/api/download-zip"].includes(url.pathname)) {
    return json(res, 404, { error: "Rota desconhecida." });
  }
  if (req.headers["sec-fetch-site"] === "cross-site") {
    return json(res, 403, { error: "Abra o TokRank para usar esta rota." });
  }
  const handle = (url.searchParams.get("handle") ?? "").toLowerCase();
  if (!handlePattern.test(handle)) return json(res, 400, { error: "Informe um @usuário válido." });
  if (url.pathname === "/api/download") {
    const id = url.searchParams.get("id") ?? "";
    if (!videoPattern.test(id)) return json(res, 400, { error: "Vídeo inválido." });
    return download(res, handle, [id]);
  }
  if (url.pathname === "/api/download-zip") {
    const ids = url.searchParams.getAll("id");
    if (!ids.length || ids.length > maxBatchSize || ids.some(id => !videoPattern.test(id))) {
      return json(res, 400, { error: `Selecione de 1 a ${maxBatchSize} vídeos válidos.` });
    }
    return download(res, handle, [...new Set(ids)], true);
  }
  if (url.pathname === "/api/videos") {
    const ids = url.searchParams.getAll("id");
    if (!ids.length || ids.length > 20 || ids.some(id => !videoPattern.test(id))) {
      return json(res, 400, { error: "Envie de 1 a 20 links válidos por consulta." });
    }
    if (activeLookups >= 2) return json(res, 429, { error: "Aguarde outra consulta de vídeos terminar." });
    activeLookups++;
    try {
      const videos = await lookupVideos(handle, [...new Set(ids)]);
      return json(res, 200, { videos });
    } finally { activeLookups--; }
  }
  const rawLimit = url.searchParams.get("limit") ?? "10";
  const limit = Number(rawLimit);
  if (!/^\d{1,3}$/.test(rawLimit) || limit < 1 || limit > maxVideos) {
    return json(res, 400, { error: `Escolha de 1 a ${maxVideos} vídeos.` });
  }
  return serveProfile(res, handle, limit);
});

server.listen(port, host, () => console.log(`TokRank aberto em http://${host}:${port}`));
