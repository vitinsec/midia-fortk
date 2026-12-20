export const base = "https://www.tiktok.com";
export const handlePattern = /^(?!.*\.$)[a-z0-9_][a-z0-9_.]{0,23}$/i;
export const videoPattern = /^\d{8,25}$/;
export const maxVideos = 100;

const tiktokDomains = /(^|\.)(tiktok\.com|tiktokcdn(?:-us|-eu)?\.com|tiktokv\.com|tiktokstatic\.com|ttwstatic\.com|ttlivecdn\.com|byteoversea\.(?:com|net)|ibytedtos\.com|byteimg\.com|muscdn\.com)$/i;
let scanning = false;

async function fetchPage(path, signal = AbortSignal.timeout(12000)) {
  const response = await fetch(base + path, {
    redirect: "error", signal,
    headers: { Accept: "text/html", "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8" },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`TikTok respondeu HTTP ${response.status}.`);
  }
  return response.text();
}

function state(html, id) {
  const content = html.match(new RegExp(`<script\\b[^>]*\\bid=["']${id}["'][^>]*>([\\s\\S]*?)<\\/script>`, "i"))?.[1];
  try { return content ? JSON.parse(content) : {}; }
  catch { return {}; }
}

function safeImage(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.port && !url.username && !url.password &&
      tiktokDomains.test(url.hostname) ? url.href : "";
  } catch { return ""; }
}

function metric(value) {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+$/.test(value))) return null;
  const result = Number(value);
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
}

function sameHandle(value, handle) {
  return typeof value === "string" && value.toLowerCase() === handle.toLowerCase();
}

function authorOf(item) {
  return item.author?.uniqueId ?? item.authorUniqueId ?? item.author;
}

function isRestricted(item) {
  return item.privateItem || item.secret || item.forFriend || item.isProhibited;
}

function downloadable(item) {
  return item.item_control?.can_download ?? item.itemControl?.canDownload ?? item.downloadable ?? null;
}

export async function videoDetail(handle, id, signal) {
  const html = await fetchPage(`/@${handle}/video/${id}`, signal);
  const item = state(html, "__UNIVERSAL_DATA_FOR_REHYDRATION__").__DEFAULT_SCOPE__
    ?.["webapp.video-detail"]?.itemInfo?.itemStruct;
  if (String(item?.id) !== id || !sameHandle(authorOf(item), handle) || isRestricted(item)) return null;
  return item;
}

export function downloadDisabled(item) {
  return item != null && downloadable(item) === false;
}

function profileData(user, stats) {
  return {
    handle: user.uniqueId,
    name: user.nickname || user.uniqueId,
    bio: user.signature || "",
    avatar: safeImage(user.avatarThumbUrl ?? user.avatarThumb),
    followers: metric(stats?.followerCount ?? user.followerCount),
    status: user.privateAccount ? "Privado" : user.verified ? "Público · Verificado" : "Público",
    total: metric(stats?.videoCount ?? user.videoCount),
  };
}

function addVideos(videos, items, handle) {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const id = String(item.id);
    const author = authorOf(item);
    if (!videoPattern.test(id) || (author && !sameHandle(author, handle))) continue;
    if (isRestricted(item)) {
      videos.delete(id);
      continue;
    }
    if (videos.size >= maxVideos && !videos.has(id)) continue;
    const previous = videos.get(id);
    videos.set(id, {
      id,
      title: item.desc || previous?.title || "Vídeo sem descrição",
      cover: safeImage(item.video?.cover ?? item.coverUrl) || previous?.cover || "",
      likes: metric(item.statsV2?.diggCount ?? item.stats?.diggCount ?? item.diggCount) ?? previous?.likes ?? null,
      downloadable: (downloadable(item) ?? previous?.downloadable) !== false,
    });
  }
}

async function embeddedProfile(handle) {
  const path = `/embed/@${handle}`;
  const data = state(await fetchPage(path, AbortSignal.timeout(6500)), "__FRONTITY_CONNECT_STATE__").source?.data ?? {};
  const entry = data[path] ?? Object.entries(data).find(([key]) => key.toLowerCase() === path)?.[1];
  const user = entry?.userInfo;
  if (!sameHandle(user?.uniqueId, handle)) return null;
  const videos = new Map();
  if (!user.privateAccount) addVideos(videos, entry.videoList, handle);
  return { profile: profileData(user, entry.stats), videos: [...videos.values()] };
}

function readProfilePage(html, handle, videos) {
  const scope = state(html, "__UNIVERSAL_DATA_FOR_REHYDRATION__").__DEFAULT_SCOPE__ ?? {};
  const detail = scope["webapp.user-detail"]?.userInfo;
  const sigi = state(html, "SIGI_STATE");
  const legacyUser = Object.values(sigi.UserModule?.users ?? {}).find(user => sameHandle(user?.uniqueId, handle));
  const user = detail?.user ?? legacyUser;
  if (!sameHandle(user?.uniqueId, handle)) return null;
  const profile = profileData(user, detail?.statsV2 ?? detail?.stats ?? sigi.UserModule?.stats?.[user.uniqueId]);
  if (user.privateAccount) return profile;
  for (const key of ["webapp.user-detail", "webapp.user-post", "webapp.user-posts"]) {
    const section = scope[key];
    addVideos(videos, section?.itemList ?? section?.userInfo?.itemList, handle);
  }
  const legacyIds = sigi.ItemList?.["user-post"]?.list;
  if (Array.isArray(legacyIds)) addVideos(videos, legacyIds.map(id => sigi.ItemModule?.[id]), handle);
  return profile;
}

async function visibleVideos(page, handle) {
  return page.evaluate(target => {
    const videos = [];
    for (const link of document.querySelectorAll('a[href*="/video/"]')) {
      const url = new URL(link.href);
      const match = url.pathname.match(/^\/@([\w.]+)\/video\/(\d{8,25})\/?$/i);
      if (url.hostname !== location.hostname || !match || match[1].toLowerCase() !== target) continue;
      const image = link.querySelector("img");
      videos.push({ id: match[2], desc: link.getAttribute("title") || image?.alt, coverUrl: image?.currentSrc || image?.src });
    }
    return videos;
  }, handle);
}

async function scrollProfile(page, handle) {
  await page.evaluate(target => {
    const links = [...document.querySelectorAll('a[href*="/video/"]')];
    const last = links.findLast(link => link.pathname.toLowerCase().startsWith(`/@${target}/video/`));
    last?.scrollIntoView({ block: "end" });
    let container = last?.parentElement;
    while (container && getComputedStyle(container).overflowY !== "auto" &&
           getComputedStyle(container).overflowY !== "scroll") container = container.parentElement;
    (container ?? document.scrollingElement)?.scrollBy(0, 1600);
  }, handle);
  await page.mouse.move(520, 620);
  await page.mouse.wheel(0, 1700);
}

async function browseProfile(handle, known, limit) {
  if (scanning) return { notice: "Há outra consulta em andamento. Tente carregar novamente em instantes." };
  scanning = true;
  let browser;
  try {
    const { chromium } = await import("playwright-core");
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
      timeout: 7000,
      args: ["--disable-dev-shm-usage"],
    });
    const context = await browser.newContext({
      locale: "pt-BR", viewport: { width: 1100, height: 780 }, serviceWorkers: "block", acceptDownloads: false,
    });
    await context.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      const allowed = url.protocol === "https:" && !url.port && tiktokDomains.test(url.hostname);
      const dataType = !["font", "image", "media", "websocket"].includes(request.resourceType());
      return allowed && dataType ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    const videos = new Map();
    let end = false;
    const pending = new Set();
    page.on("response", response => {
      const url = new URL(response.url());
      if (url.origin !== base || !/^\/api\/post\/item_list\/?$/.test(url.pathname) || !response.ok()) return;
      const request = response.json().then(data => {
        if ((data?.statusCode ?? 0) !== 0 || !Array.isArray(data?.itemList)) return;
        const items = data.itemList.filter(item => sameHandle(authorOf(item ?? {}), handle));
        if (data.itemList.length && !items.length) return;
        addVideos(videos, items, handle);
        if (data.hasMore === false || data.hasMore === 0) end = true;
      }).catch(() => {});
      pending.add(request);
      void request.finally(() => pending.delete(request));
    });

    const deadline = Date.now() + 23000;
    const response = await page.goto(`${base}/@${handle}`, { waitUntil: "domcontentloaded", timeout: 10000 });
    if (!response?.ok() || new URL(page.url()).origin !== base) throw new Error("Página indisponível.");
    const profile = readProfilePage(await page.content(), handle, videos);
    if (profile?.status === "Privado") return { profile, videos: [], end: true };
    const knownIds = new Set(known.map(video => video.id));
    const count = () => knownIds.size + [...videos.keys()].filter(id => !knownIds.has(id)).length;
    let stagnant = 0;
    while (Date.now() < deadline) {
      await Promise.race([Promise.all([...pending]), new Promise(resolve => setTimeout(resolve, 300))]);
      // Preserve structured metadata when a visible link supplies only a thumbnail.
      const links = new Map();
      addVideos(links, await visibleVideos(page, handle), handle);
      for (const [id, video] of links) if (!videos.has(id)) videos.set(id, video);
      if (count() >= limit || end || stagnant >= 4) break;
      const before = count();
      await scrollProfile(page, handle);
      await new Promise(resolve => setTimeout(resolve, 750));
      const updated = await visibleVideos(page, handle);
      addVideos(videos, updated.filter(video => !videos.has(video.id)), handle);
      stagnant = count() === before ? stagnant + 1 : 0;
    }
    if (!profile && !videos.size) throw new Error("A página não exibiu o perfil.");
    return { profile, videos: [...videos.values()], end };
  } catch (error) {
    const missing = error.code === "ERR_MODULE_NOT_FOUND" || /executable doesn't exist|failed to launch|ENOENT/i.test(error.message);
    return { notice: missing
      ? "O Chromium está indisponível no servidor. No Windows, use Iniciar.cmd para instalar."
      : "O TikTok não abriu a página pública no servidor. Tente novamente ou adicione os vídeos por link." };
  } finally {
    await browser?.close().catch(() => {});
    scanning = false;
  }
}

function mergeVideos(existing, incoming) {
  const videos = new Map(existing.map(video => [video.id, video]));
  for (const video of incoming) {
    const previous = videos.get(video.id);
    videos.set(video.id, {
      ...video,
      title: video.title === "Vídeo sem descrição" ? previous?.title ?? video.title : video.title,
      cover: video.cover || previous?.cover || "",
      likes: video.likes ?? previous?.likes ?? null,
      downloadable: video.downloadable && previous?.downloadable !== false,
    });
  }
  return [...videos.values()].slice(0, maxVideos);
}

async function fillDetails(profile, videos, limit) {
  const pending = videos.slice(0, limit).filter(video => video.likes === null).slice(0, 20);
  const signal = AbortSignal.timeout(9000);
  for (let index = 0; index < pending.length && !signal.aborted; index += 5) {
    await Promise.all(pending.slice(index, index + 5).map(async video => {
      const detail = await videoDetail(profile.handle, video.id, signal).catch(() => null);
      if (!detail) return;
      profile.total ??= metric(detail.authorStatsV2?.videoCount ?? detail.authorStats?.videoCount);
      video.title = detail.desc || video.title;
      video.cover = safeImage(detail.video?.cover) || video.cover;
      video.likes = metric(detail.statsV2?.diggCount ?? detail.stats?.diggCount);
      video.downloadable &&= !downloadDisabled(detail);
    }));
  }
}

export async function lookupVideos(handle, ids) {
  const videos = ids.map(id => ({ id, title: "Vídeo " + id, cover: "", likes: null, downloadable: true }));
  await fillDetails({ handle, total: null }, videos, videos.length);
  return videos;
}

export async function loadProfile(handle, limit, previous) {
  const embedded = previous ?? await embeddedProfile(handle).catch(() => null);
  let profile = embedded?.profile;
  let videos = (embedded?.videos ?? []).map(video => ({ ...video }));
  let end = previous?.end ?? false;
  let notice = "";

  if (profile?.status !== "Privado" && videos.length < limit && !end &&
      (profile?.total == null || profile.total > videos.length)) {
    const browser = await browseProfile(handle, videos, limit);
    if (browser.profile) {
      const old = profile;
      profile = { ...browser.profile };
      profile.avatar ||= old?.avatar || "";
      profile.followers ??= old?.followers ?? null;
      profile.total ??= old?.total ?? null;
    }
    if (browser.videos) videos = mergeVideos(videos, browser.videos);
    end ||= browser.end ?? false;
    notice = browser.notice ?? "";
    if (!notice && !end && videos.length < limit && (profile?.total == null || profile.total > videos.length)) {
      notice = "O TikTok retornou apenas os vídeos exibidos. Você pode tentar carregar mais novamente.";
    }
  }

  if (!profile && !videos.length) {
    const error = new Error(notice || "O TikTok não retornou dados para esse perfil. Confira o @usuário.");
    if (scanning) error.status = 429;
    throw error;
  }
  profile = profile ? { ...profile } : {
    handle, name: handle, bio: "", avatar: "", followers: null, status: "Público", total: null,
  };
  if (profile.status === "Privado") videos = [];
  await fillDetails(profile, videos, limit);
  end ||= profile.status === "Privado" || (profile.total !== null && profile.total <= videos.length);
  if (end) notice = "";
  return { profile, videos, end, notice };
}
