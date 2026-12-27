/**
 * YouTube'daki KPSS coğrafya oynatma listelerini bulur ve GeoKPSS'in okuduğu
 * dosyaları yazar: bütün listeler liste.json'a, her listenin videoları
 * videolar/<liste>.json'a. Paket gerektirmez.
 *
 *   YOUTUBE_API_KEY=... node liste-olustur.mjs site/liste.json
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Her biri günlük yaklaşık 100 aramadan birini kullanır. */
export const ARAMALAR = [
  'kpss coğrafya',
  'kpss coğrafya konu anlatımı',
  'kpss coğrafya soru çözümü',
  'kpss coğrafya genel tekrar',
  'ags coğrafya',
];

/** Arama getirmese de listede kalan öneriler; YouTube'dan silinen çıkarılır. */
export const ONERILER = [
  'PLnBnugScc-7ImTQrm8DvvMFHByN5Pg31V',
  'PLnBnugScc-7IKYJgSCVqj7_Ozd4l0lN1t',
  'PLnBnugScc-7JVBL1LinFUVz3nzLPe7ROE',
  'PLnBnugScc-7IGIbGbMU46xf6pBV6YyEtd',
  'PL5kIOunpmSBOBDQbSpgzjR8PgClHVmxgK',
  'PLPlLdubQ1fMufCjzSafcuK3z0vqmoechH',
  'PL8xiaE-wCWlaqe7mplhO-fd6kQgOAYHh_',
  'PL5kIOunpmSBNtQ4Z78DUUI_YCj_zebfiN',
];

const EN_FAZLA_LISTE = 200;

async function youtube(path, params, apiKey) {
  // Anahtar adrese değil başlığa yazılır, böylece hata kayıtlarına düşmez.
  const response = await fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams(params)}`, {
    headers: { 'X-Goog-Api-Key': apiKey },
  });
  if (!response.ok) throw new Error(`YouTube ${path} isteğine ${response.status} yanıtı verdi.`);
  const body = await response.json();
  if (!Array.isArray(body.items)) throw new Error(`YouTube ${path} yanıtı beklenen biçimde değil.`);
  return body;
}

const sadelestir = (text) =>
  text
    .replace(/[İIı]/g, 'i')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

function kpssCografyaMi(title, description = '') {
  const name = sadelestir(title);
  if (!name.includes('cografya') || name.includes('oabt')) return false;
  // "Tarih Coğrafya Denemeleri" gibi karışık listeler. "Sınav tarihi" takılmaz.
  if (/\btarih\b/.test(name)) return false;
  return /\b(kpss|ags)/.test(`${name} ${sadelestir(description)}`);
}

/** Kapak, listenin ilk videosudur. */
const ilkVideo = (playlist) => playlist.thumbnailUrl.match(/\/vi\/([^/]+)\//)?.[1];

/**
 * Aynı videoyla başlayan iki listeden biri çoğu zaman kopyadır: başka bir
 * kanalın kaydettiği ya da öğretmenin aynı dersleri ikinci kez dizdiği liste.
 */
const kopyaMi = (a, b) =>
  ilkVideo(a) !== undefined &&
  ilkVideo(a) === ilkVideo(b) &&
  (a.channel !== b.channel || Math.abs(a.videoCount - b.videoCount) <= 2);

export async function listeOlustur(apiKey, aramalar = ARAMALAR, now = Date.now()) {
  const found = [];
  for (const q of aramalar) {
    const { items } = await youtube(
      'search',
      { part: 'id', type: 'playlist', q, maxResults: '50', relevanceLanguage: 'tr', regionCode: 'TR' },
      apiKey,
    );
    for (const item of items) if (item.id?.playlistId) found.push(item.id.playlistId);
  }
  // Boş arama yanıtı, dünkü iyi dosyanın üzerine yazılmasın.
  if (found.length === 0) throw new Error('YouTube araması hiç liste getirmedi.');

  const ids = [...new Set([...found, ...ONERILER])];
  const byId = new Map();
  for (let start = 0; start < ids.length; start += 50) {
    const { items } = await youtube(
      'playlists',
      { part: 'snippet,contentDetails', id: ids.slice(start, start + 50).join(','), maxResults: '50' },
      apiKey,
    );
    for (const item of items) byId.set(item.id, item);
  }

  const playlists = [];
  for (const id of ids) {
    const { snippet, contentDetails } = byId.get(id) ?? {};
    const videoCount = contentDetails?.itemCount ?? 0;
    if (!snippet?.title || videoCount < 2) continue;
    if (!ONERILER.includes(id) && !kpssCografyaMi(snippet.title, snippet.description)) continue;
    const playlist = {
      playlistId: id,
      title: snippet.title.trim(),
      channel: (snippet.channelTitle ?? '').trim(),
      thumbnailUrl: snippet.thumbnails?.medium?.url ?? snippet.thumbnails?.high?.url ?? '',
      videoCount,
    };
    if (!ONERILER.includes(id) && playlists.some((other) => kopyaMi(playlist, other))) continue;
    playlists.push(playlist);
  }
  if (playlists.length === 0) throw new Error('Uygun liste kalmadı.');
  return { fetchedAt: now, playlists: playlists.slice(0, EN_FAZLA_LISTE) };
}

const EN_FAZLA_SAYFA = 4; // 200 video

/** Bir listenin videoları, sırasıyla. 50 video başına günlük 10.000 birimin 1'ini kullanır. */
export async function videolariAl(apiKey, playlistId, now = Date.now()) {
  const videos = [];
  let pageToken;
  for (let sayfa = 0; sayfa < EN_FAZLA_SAYFA; sayfa += 1) {
    const params = { part: 'snippet', playlistId, maxResults: '50', ...(pageToken ? { pageToken } : {}) };
    const body = await youtube('playlistItems', params, apiKey);
    for (const { snippet } of body.items) {
      const videoId = snippet?.resourceId?.videoId;
      // Gizli ve silinmiş videolar listede kalır ama kapakları olmaz.
      if (!videoId || !snippet.title || !(snippet.thumbnails?.medium || snippet.thumbnails?.high)) continue;
      videos.push({ videoId, title: snippet.title.trim() });
    }
    pageToken = body.nextPageToken;
    if (!pageToken) break;
  }
  return { fetchedAt: now, videos };
}

/** Her liste için videolar/<liste>.json yazar. Bir listenin hatası diğerlerini durdurmaz. */
export async function videolariYaz(apiKey, playlists, klasor) {
  mkdirSync(klasor, { recursive: true });
  let yazilan = 0;
  for (const { playlistId } of playlists) {
    try {
      const icerik = await videolariAl(apiKey, playlistId);
      if (icerik.videos.length === 0) continue;
      writeFileSync(join(klasor, `${playlistId}.json`), `${JSON.stringify(icerik)}\n`);
      yazilan += 1;
    } catch (error) {
      console.error(`${playlistId}: ${error.message}`);
    }
  }
  return yazilan;
}

async function main() {
  const apiKey = process.env.YOUTUBE_API_KEY?.trim();
  if (!apiKey) throw new Error('YOUTUBE_API_KEY yok. Settings > Secrets and variables > Actions altına ekle.');
  const target = process.argv[2] ?? 'site/liste.json';
  const liste = await listeOlustur(apiKey);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(liste)}\n`);
  const videoluListe = await videolariYaz(apiKey, liste.playlists, join(dirname(target), 'videolar'));
  writeFileSync(
    'durum.json',
    `${JSON.stringify({ sonGuncelleme: new Date(liste.fetchedAt).toISOString(), listeSayisi: liste.playlists.length, videoluListe }, null, 2)}\n`,
  );
  console.log(`${liste.playlists.length} liste, ${videoluListe} listenin videoları yazıldı.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
