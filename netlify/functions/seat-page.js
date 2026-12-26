// Renders a seat-specific version of index.html for search engines and
// direct links (/seat/:id) — the long-tail queries people actually type
// ("샤롯데씨어터 2층 A구역 4열 4번 시야") name an exact seat, not just a venue,
// so a venue-level page alone can't rank for them. Only seats that already
// have at least one real, non-blocked review with a photo get a page here
// (see app_v6.js's earlier discussion) — an empty seat page would just be
// thin duplicate-ish content dragging the rest of the site down.
//
// Same approach as venue-page.js: fetch the real, currently-deployed
// index.html and rewrite the per-page bits, so this never drifts out of
// sync with the actual app shell. No npm dependencies — Node 18's built-in
// fetch is all this needs.

const SUPABASE_URL = "https://zgdumfqkhqroehaszmau.supabase.co/rest/v1";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpnZHVtZnFraHFyb2VoYXN6bWF1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ5MDA2NDcsImV4cCI6MjEwMDQ3NjY0N30.ZtbbY2R0iKMtmNyB36EF6YRR62TRV-_l6huo87FQ41g";

// JSON.stringify doesn't escape "<", so a review whose content contains
// the literal text "</script>" would prematurely close this script tag
// and let the rest of the value execute as real HTML/JS — reviewBody
// here is raw user-submitted text with no moderation gate before it's
// live, so this is a real stored-XSS vector, not just a theoretical one.
// < is valid inside a JSON string and round-trips through JSON.parse
// fine, so this only changes what the raw HTML looks like.
function safeJsonLd(obj) {
  return JSON.stringify(obj).replace(/</g, "\\u003c");
}

function escapeHtml(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function supabaseGet(path) {
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
  });
  if (!res.ok) throw new Error(`Supabase request failed: ${res.status}`);
  return res.json();
}

function seatLabel(seat) {
  const hasSeatNum = seat.seat_num !== null && seat.seat_num !== undefined && seat.seat_num !== "";
  if (!hasSeatNum) return `${seat.row_num}열 장애인석`;
  return `${seat.row_num}열 ${seat.seat_num}번`;
}

// 요청 헤더의 호스트 값을 그대로 쓰면, 조작된 헤더로 다른 사이트의 HTML을
// 가져와 우리 도메인의 페이지처럼 내보내게 만들 수 있다 — 허용 목록만 쓰고
// 그 외에는 대표 도메인으로 고정한다.
const ALLOWED_HOSTS = ["xn--on3b27no0awn.com", "www.xn--on3b27no0awn.com"];
function resolveOrigin(event) {
  const reqHost = event.headers["x-forwarded-host"] || event.headers.host;
  return ALLOWED_HOSTS.includes(reqHost) ? `https://${reqHost}` : "https://xn--on3b27no0awn.com";
}

// 없는 좌석(또는 사진이 아직 없는 좌석) 주소는 글자만 있는 "Not found" 대신 사이트
// 디자인의 안내 화면(404.html)을 404 상태 코드 그대로 보여준다.
async function notFoundPage(event) {
  try {
    const res = await fetch(`${resolveOrigin(event)}/404.html`);
    if (res.ok) {
      return {
        statusCode: 404,
        headers: { "Content-Type": "text/html; charset=utf-8", "X-Content-Type-Options": "nosniff" },
        body: await res.text(),
      };
    }
  } catch (e) {
    console.error("seat-page function: failed to fetch 404.html", e);
  }
  return { statusCode: 404, body: "Not found" };
}

exports.handler = async (event) => {
  const idMatch = (event.path || "").match(/\/seat\/(\d+)/);
  const id = (event.queryStringParameters && event.queryStringParameters.id) || (idMatch && idMatch[1]);
  if (!id || !/^\d+$/.test(id)) {
    return notFoundPage(event);
  }

  const origin = resolveOrigin(event);

  let seat, block, venue, reviews;
  try {
    // One request instead of four sequential round trips — PostgREST
    // follows the real FK relationships (musical_seats -> musical_blocks
    // -> venues, and the reverse musical_seats -> musical_seat_reviews) to
    // embed everything in a single response. Verified against the live
    // schema before relying on it here.
    const seats = await supabaseGet(
      `/musical_seats?id=eq.${id}&select=id,row_num,seat_num,` +
        `musical_blocks(id,venue_id,floor,full_name,block_code,venues(id,name,address)),` +
        `musical_seat_reviews(image_urls,content,is_ticket_verified,watched_date,user_id,is_anonymous,ins_dtm)` +
        `&musical_seat_reviews.is_blocked=eq.false&musical_seat_reviews.order=ins_dtm.desc&limit=1`
    );
    seat = seats[0];
    if (!seat) return notFoundPage(event);
    block = seat.musical_blocks;
    if (!block) return notFoundPage(event);
    venue = block.venues;
    if (!venue) return notFoundPage(event);
    // DB에는 "극장명_홀명"으로 저장돼 있지만 제목·설명·본문·구조화 데이터에는
    // 밑줄 대신 공백으로 내보낸다 (검색엔진이 단어를 나눠 읽도록).
    venue.name = String(venue.name || "").replace(/_/g, " ");
    reviews = seat.musical_seat_reviews || [];
  } catch (e) {
    console.error("seat-page function: Supabase fetch failed", e);
    return { statusCode: 502, body: "Upstream error" };
  }

  const photoUrls = [];
  reviews.forEach((r) => {
    if (Array.isArray(r.image_urls)) photoUrls.push(...r.image_urls.filter(Boolean));
  });

  // No real content to show — this is exactly the "thin page" case we
  // decided to skip rather than generate for every seat regardless.
  if (photoUrls.length === 0) {
    return notFoundPage(event);
  }

  let indexHtml;
  try {
    const indexRes = await fetch(`${origin}/index.html`);
    indexHtml = await indexRes.text();
  } catch (e) {
    console.error("seat-page function: failed to fetch index.html", e);
    return { statusCode: 502, body: "Upstream error" };
  }

  const blockLabel = block.full_name || (block.block_code ? `${block.block_code}구역` : `${block.floor}층`);
  const seatLbl = seatLabel(seat);
  const fullLabel = `${venue.name} ${blockLabel} ${seatLbl}`;

  const title = `${fullLabel} 좌석 시야 후기 | 잘보여유`;
  // 네이버 서치어드바이저가 설명을 80자 이내로 권장하므로, 공연장·구역 이름이 길어도
  // 80자 이하가 되도록 풍부한 문구부터 차례로 시도한다.
  const description = [
    `${fullLabel}에서 실제 관람객이 등록한 좌석 시야 사진과 후기입니다. 뮤지컬·연극 공연장 잘보여유.`,
    `${fullLabel}의 실제 좌석 시야 사진과 후기입니다. 잘보여유.`,
    `${fullLabel} 시야 사진과 후기 | 잘보여유`,
  ].find((s) => [...s].length <= 80) || [...`${fullLabel} 시야 사진과 후기 | 잘보여유`].slice(0, 80).join("");
  const canonicalUrl = `https://xn--on3b27no0awn.com/seat/${id}`;

  // Google's Review rich-result validator flagged two real problems here
  // (via a Search Console email): "PerformingArtsTheater" isn't one of the
  // types Google supports as itemReviewed for a Review snippet, and
  // "author" is required but was missing entirely. Also fixed along the
  // way: reviewBody was joining every review on the seat into one string
  // under a single fake Review — schema.org's Review is meant to be one
  // person's review, so this now only describes the most recent one
  // (all photos across every review still show up in `image`, and on the
  // page itself).
  const primaryReview = reviews[0];
  let authorName = "잘보여유 이용자";
  if (primaryReview && !primaryReview.is_anonymous && primaryReview.user_id) {
    try {
      const profiles = await supabaseGet(`/profiles_public?id=eq.${primaryReview.user_id}&select=nickname&limit=1`);
      if (profiles[0] && profiles[0].nickname) authorName = profiles[0].nickname;
    } catch (e) {
      console.error("seat-page function: nickname fetch failed", e);
    }
  }

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Review",
    itemReviewed: {
      "@type": "LocalBusiness",
      name: venue.name,
    },
    author: {
      "@type": "Person",
      name: authorName,
    },
    // Google's own docs: reviewRating is normally required too, but can be
    // omitted "if your marked-up content contains both an author and a
    // review date" — we have no real star-rating data to report (this app
    // never collects one), so datePublished is what earns that exemption
    // instead of fabricating a rating. ins_dtm (registration date) is used
    // over watched_date since the latter can be null.
    datePublished: (primaryReview && primaryReview.ins_dtm) || undefined,
    name: fullLabel,
    reviewBody: (primaryReview && primaryReview.content) || undefined,
    image: photoUrls,
  };

  // 화면에는 보이지 않는, 검색엔진용 경로 정보("잘보여유 > 공연장 > 좌석"). 주소는 그대로
  // 두고 계층 구조만 알려준다. "공연장 목록"은 별도 주소가 없는 화면이라 경로에서 뺐다.
  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "잘보여유", item: "https://xn--on3b27no0awn.com/" },
      { "@type": "ListItem", position: 2, name: venue.name, item: `https://xn--on3b27no0awn.com/venue/${venue.id}` },
      { "@type": "ListItem", position: 3, name: `${blockLabel} ${seatLbl}` },
    ],
  };

  const photosHtml = photoUrls
    .slice(0, 6)
    .map((u) => `<img src="${escapeHtml(u)}" alt="${escapeHtml(fullLabel)} 시야 사진" style="max-width:100%;border-radius:8px;margin-bottom:10px;" loading="lazy">`)
    .join("\n");

  const reviewTextHtml = reviews
    .filter((r) => r.content)
    .slice(0, 5)
    .map((r) => `<p>${escapeHtml(r.content)}</p>`)
    .join("\n");

  // See venue-page.js for why this needs position:fixed (flex-layout
  // squish) and why the first-fold content is a loading spinner rather
  // than the crawler text itself (a wall of text flashing then vanishing
  // read as "a broken page" even once the squish was fixed — the text is
  // still genuinely present just below the fold, so this isn't cloaking).
  const seoContentHtml = `
<div id="ssr-seo-content" style="position:fixed;inset:0;z-index:9999;overflow-y:auto;background:var(--bg-app,#080a0f);color:var(--text-primary,#f3f4f6);">
  <div style="min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;">
    <img src="/assets/header-logo.png" alt="잘보여유" style="height:28px;">
    <div style="width:26px;height:26px;border:3px solid rgba(255,255,255,0.15);border-top-color:#8b5cf6;border-radius:50%;animation:ssr-spin 0.8s linear infinite;"></div>
    <style>@keyframes ssr-spin{to{transform:rotate(360deg)}}</style>
  </div>
  <div style="max-width:640px;margin:0 auto;padding:0 16px 20px;font-family:sans-serif;line-height:1.6;">
    <h1>${escapeHtml(fullLabel)} 좌석 시야</h1>
    <p>${escapeHtml(venue.address || "")}</p>
    ${photosHtml}
    ${reviewTextHtml}
    <p>${escapeHtml(fullLabel)}의 실제 관람객이 등록한 좌석 시야 사진과 후기를 앱에서 바로 확인하실 수 있습니다.</p>
  </div>
</div>`;

  const titleTag = escapeHtml(title);
  const descTag = escapeHtml(description);
  // 2026-12-26 운영자 결정: 후기 글이 100자 이상인 좌석만 구글에 다시 연다(나머지는 계속 구글 전용 noindex).
  // 글자 수는 앞뒤 공백을 빼고 연속 공백을 한 칸으로 센 값. 한 좌석에 후기가 여러 개면 가장 긴 글 기준.
  // 사이트맵의 구글용 좌석 제외(sitemap.js)는 그대로 둔다 — 구글은 공연장 페이지 링크로 천천히 찾아간다.
  const GOOGLE_INDEX_MIN_CHARS = 100;
  const longestReviewChars = reviews.reduce((max, r) => {
    const len = Array.from(String(r.content || "").replace(/\s+/g, " ").trim()).length;
    return len > max ? len : max;
  }, 0);
  const googleNoindex = longestReviewChars >= GOOGLE_INDEX_MIN_CHARS ? "" : `<meta name="googlebot" content="noindex">\n`;

  let html = indexHtml
    .replace(/<title>[^<]*<\/title>/, () => `<title>${titleTag}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, () => `<meta name="description" content="${descTag}">`)
    .replace(/<meta property="og:title" content="[^"]*">/, () => `<meta property="og:title" content="${titleTag}">`)
    .replace(/<meta property="og:description" content="[^"]*">/, () => `<meta property="og:description" content="${descTag}">`)
    .replace(/<meta property="og:url" content="[^"]*">/, () => `<meta property="og:url" content="${canonicalUrl}">`)
    // 공유·검색 썸네일 후보를 사이트 공통 이미지 대신 이 좌석의 실제 시야 사진으로 바꾼다.
    // (최신 후기의 첫 사진. https 주소가 아니면 공통 이미지를 그대로 둔다.)
    .replace(/<meta property="og:image" content="[^"]*">/, (m) =>
      /^https:\/\//.test(photoUrls[0]) ? `<meta property="og:image" content="${escapeHtml(photoUrls[0])}">` : m
    )
    // 구글에서만 좌석 페이지를 검색 색인에서 뺀다(2026-10-19). 2026년 9월 구글 스팸
    // 업데이트 기간(10/2~3)에 사이트 전체의 구글 일반 검색 노출이 거의 0이 됐고,
    // 틀이 같은 좌석 페이지 1천여 개가 "찍어낸 얇은 페이지"로 평가됐을 가능성이 커서다.
    // name="googlebot" 은 구글 봇만 읽는 표시라 네이버(Yeti)·다른 검색엔진의 수집과
    // 노출에는 영향이 없다 — 네이버가 실제 유입 대부분이라 절대 일반 "robots"로 바꾸지 말 것.
    .replace(
      "</head>",
      () => `${googleNoindex}<link rel="canonical" href="${canonicalUrl}">\n<script type="application/ld+json">${safeJsonLd(jsonLd)}</script>\n<script type="application/ld+json">${safeJsonLd(breadcrumbLd)}</script>\n</head>`
    )
    // 홈 화면 문구("이 자리에서 경기/무대가 잘 보일까?")의 <h1>을 같은 모양의 <p>로 바꿔
    // 이 페이지의 <h1>은 좌석 이름 하나만 남긴다(네이버 진단 "H1 2개 이상" 대응).
    // 스타일은 .hero-title 클래스와 전역 margin:0 리셋으로 정해져 있어 화면은 같다.
    .replace(/<h1 class="hero-title">([\s\S]*?)<\/h1>/, (m, inner) => `<p class="hero-title">${inner}</p>`)
    .replace("<body>", () => `<body>\n${seoContentHtml}`);

  return {
    statusCode: 200,
    // netlify.toml의 [[headers]]는 함수 응답에는 적용되지 않아서 여기서 직접 넣는다.
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "X-Frame-Options": "SAMEORIGIN",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Content-Security-Policy": "object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
      // 8-3 (2026-12-11): 정상 페이지(200)만 Netlify CDN에 1시간 저장해 두고 재사용한다.
      // 같은 주소면 누가 오든(네이버·구글 봇, 방문자) 완전히 같은 HTML이라 검색엔진이 받는
      // 내용·상태 코드·주소는 그대로이고, 함수 실행 횟수(Netlify 크레딧)만 줄어든다.
      // 404·502 응답에는 넣지 않아 오류 페이지가 저장되지 않는다. 새로 배포하면 Netlify가
      // 저장본을 전부 비운다. 브라우저에는 저장하지 않게(max-age=0) 해서 방문자 쪽은 지금과 같다.
      // 새 후기가 검색용 HTML 문구(사진 수 등)에 반영되는 데 최대 2시간 걸릴 수 있다(화면은 즉시).
      "Cache-Control": "public, max-age=0, must-revalidate",
      "Netlify-CDN-Cache-Control": "public, durable, s-maxage=3600, stale-while-revalidate=3600",
    },
    body: html,
  };
};
