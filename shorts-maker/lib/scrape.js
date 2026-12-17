// 상품 페이지 URL → 상품명/가격/설명/이미지 추출 (OpenGraph, JSON-LD 기반)
// 쿠팡 등 일부 쇼핑몰은 봇 접근을 차단하므로 실패 시 수동 입력을 사용하세요.
import * as cheerio from "cheerio";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export async function scrapeProduct(url) {
  const res = await fetch(url, {
    headers: { "User-Agent": UA, "Accept-Language": "ko-KR,ko;q=0.9" },
    redirect: "follow",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`페이지 응답 오류 (HTTP ${res.status}) - 쇼핑몰이 자동 접근을 막았을 수 있습니다`);
  const html = await res.text();
  const $ = cheerio.load(html);
  const meta = (k) =>
    $(`meta[property="${k}"]`).attr("content") || $(`meta[name="${k}"]`).attr("content") || "";

  const out = {
    name: meta("og:title") || $("title").text().trim(),
    description: meta("og:description") || meta("description"),
    price: meta("product:price:amount") || meta("og:price:amount") || "",
    images: [],
    url: res.url,
  };

  // JSON-LD Product 스키마
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const data = JSON.parse($(el).text());
      for (const item of [data, ...(data["@graph"] || [])].flat()) {
        if (!item || !/Product/i.test(item["@type"])) continue;
        out.name = item.name || out.name;
        out.description = item.description || out.description;
        const offer = Array.isArray(item.offers) ? item.offers[0] : item.offers;
        if (offer?.price) out.price = offer.price;
        for (const img of [item.image].flat().filter(Boolean)) {
          out.images.push(typeof img === "string" ? img : img.url);
        }
      }
    } catch {}
  });

  const og = meta("og:image");
  if (og) out.images.unshift(og);
  out.images = [...new Set(out.images.map((u) => absolutize(u, res.url)).filter(Boolean))].slice(0, 8);
  if (out.price && /^\d+(\.\d+)?$/.test(String(out.price))) {
    out.price = `${Number(out.price).toLocaleString("ko-KR")}원`;
  }
  return out;
}

function absolutize(u, base) {
  try {
    return new URL(u, base).href;
  } catch {
    return null;
  }
}

export async function downloadImage(url, destPath) {
  const res = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`이미지 다운로드 실패: ${url}`);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(destPath, Buffer.from(await res.arrayBuffer()));
  return destPath;
}
