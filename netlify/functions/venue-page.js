// Renders a venue-specific version of index.html for search engines and
// direct links (/venue/:id). The SPA normally shows one generic <title>/
// <meta description> no matter which venue is open client-side, which
// means Google/Naver have no way to tell "세종문화회관" and "잠실야구장"
// apart, or to rank either for a search naming that specific venue.
//
// This fetches the real, currently-deployed index.html (so it never drifts
// out of sync with the actual app shell) and rewrites just the per-page
// bits: <title>, meta description, OG tags, a JSON-LD block, and a plain
// visible text summary of the venue crawlers can read without running JS.
// Real visitors get the exact same interactive app underneath — see the
// pathname-based deep link added in app_v6.js's init() (mirrors the
// existing ?venue= query-param one used by shareVenue()).
//
// No npm dependencies: relies on Node 18's built-in fetch, which is what
// Netlify Functions run on by default.

const SUPABASE_URL = "https://zgdumfqkhqroehaszmau.supabase.co/rest/v1";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpnZHVtZnFraHFyb2VoYXN6bWF1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ5MDA2NDcsImV4cCI6MjEwMDQ3NjY0N30.ZtbbY2R0iKMtmNyB36EF6YRR62TRV-_l6huo87FQ41g";

// JSON.stringify doesn't escape "<", so a value containing the literal
// text "</script>" (venue name/food/parking info is admin-entered today,
// but nothing stops that from changing) would prematurely close this
// script tag and let whatever follows execute as real HTML/JS. < is
// valid inside a JSON string and round-trips through JSON.parse fine, so
// this only changes what the raw HTML looks like, not the parsed value.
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

// 제목·설명에 넣을 "등록된 시야 사진 장수". 후기 건수가 아니라 사진 장수(후기 하나에
// 여러 장일 수 있음)를 센다. PostgREST 기본 1000행 제한 때문에 끝까지 나눠서 읽는다.
// 실패해도 페이지 자체는 만들어야 하므로 호출하는 쪽에서 try/catch로 감싼다.
// 2026-12-17: 사진 장수만 세던 조회를 넓혀, 같은 한 번의 조회로 검색엔진용 본문(층별 요약·최근 후기)에
// 쓸 좌석 위치·후기 글·관람일·공연도 함께 받는다(DB 조회 횟수는 그대로).
async function fetchVenueReviews(id) {
  const PAGE = 1000;
  const all = [];
  for (let offset = 0; ; offset += PAGE) {
    const rows = await supabaseGet(
      `/musical_seat_reviews?is_blocked=eq.false` +
        `&select=image_urls,content,watched_date,ins_dtm,musical_show_id,show_name_text,user_id,` +
        `musical_seats!inner(id,row_num,seat_num,musical_blocks!inner(venue_id,floor,full_name,block_code))` +
        `&musical_seats.musical_blocks.venue_id=eq.${id}` +
        `&order=id.asc&limit=${PAGE}&offset=${offset}`
    );
    all.push(...rows);
    if (rows.length < PAGE) break;
  }
  return all;
}

const photoCountOf = (r) => (Array.isArray(r.image_urls) ? r.image_urls.filter(Boolean).length : 0);

// 검색엔진용 본문에 넣을 최근 후기 개수와 글 길이. 페이지가 너무 커지지 않게(넷리파이 전송량) 제한한다.
// 공연장 공식 시야(홈페이지 인용) 계정 — 사진 수·층별 요약에는 넣되, "최근 후기"에는 넣지 않는다
// (글이 "출처 : ○○ 공식 홈페이지" 같은 인용 문구라 관람객 후기가 아님). app_v6.js 와 같은 값.
const OFFICIAL_SOURCE_USER_ID = "ca42d30f-a372-4cc7-8651-3cb49f473dd7";

const SEO_RECENT_REVIEWS = 12;
const SEO_MIN_CONTENT_CHARS = 15;
const SEO_MAX_CONTENT_CHARS = 120;

function seatPlaceLabel(seat) {
  const b = (seat && seat.musical_blocks) || {};
  const block = b.full_name || (b.block_code ? `${b.block_code}구역` : "");
  const row = seat && seat.row_num != null && seat.row_num !== "" ? `${seat.row_num}열` : "";
  const num = seat && seat.seat_num != null ? `${seat.seat_num}번` : "";
  // 구역 이름에 이미 "1층"이 들어 있으면(예: "1층 B구역") 층을 한 번 더 붙이지 않는다.
  const floor = b.floor != null && !String(block).includes(`${b.floor}층`) ? `${b.floor}층` : "";
  return [floor, block, row, num].filter(Boolean).join(" ");
}

function clipText(str, max) {
  const chars = [...String(str || "").replace(/\s+/g, " ").trim()];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

// 사진이 이 장수 이상일 때만 제목·설명에 숫자를 넣는다("3장"처럼 너무 적으면 오히려 약해 보임).
const MIN_PHOTOS_FOR_COUNT = 3;

// 요청 헤더의 호스트 값을 그대로 쓰면, 조작된 헤더로 다른 사이트의 HTML을
// 가져와 우리 도메인의 페이지처럼 내보내게 만들 수 있다 — 허용 목록만 쓰고
// 그 외에는 대표 도메인으로 고정한다.
const ALLOWED_HOSTS = ["xn--on3b27no0awn.com", "www.xn--on3b27no0awn.com"];
function resolveOrigin(event) {
  const reqHost = event.headers["x-forwarded-host"] || event.headers.host;
  return ALLOWED_HOSTS.includes(reqHost) ? `https://${reqHost}` : "https://xn--on3b27no0awn.com";
}

// 없는 공연장 주소는 글자만 있는 "Not found" 대신 사이트 디자인의 안내 화면(404.html)을
// 404 상태 코드 그대로 보여준다(검색엔진에는 계속 "없는 페이지"로 전달됨).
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
    console.error("venue-page function: failed to fetch 404.html", e);
  }
  return { statusCode: 404, body: "Not found" };
}

exports.handler = async (event) => {
  const idMatch = (event.path || "").match(/\/venue\/(\d+)/);
  const id = (event.queryStringParameters && event.queryStringParameters.id) || (idMatch && idMatch[1]);
  if (!id || !/^\d+$/.test(id)) {
    return notFoundPage(event);
  }

  const origin = resolveOrigin(event);

  let venue, blocks, photoCount = 0, reviews = [];
  let reviewsLoaded = true; // 후기 조회가 실패했는지(실패면 사진 0장이어도 구글 제외 표시를 달지 않는다)
  try {
    // Independent of each other (blocks is filtered by the URL's id, not
    // by anything the venue query returns) — no reason to wait for one
    // before starting the other.
    const [venues, blockRows, reviewRows] = await Promise.all([
      supabaseGet(`/venues?id=eq.${id}&select=id,name,address,food_info,parking_info,is_visible,bg_image_url&limit=1`),
      supabaseGet(`/musical_blocks?venue_id=eq.${id}&is_visible=eq.true&select=floor,full_name,block_code&order=floor.asc`),
      // 후기 조회가 실패해도 페이지는 기존 문구로 그대로 내보낸다(사진 수 0·후기 본문 없음).
      fetchVenueReviews(id).catch((e) => {
        console.error("venue-page function: review fetch failed", e);
        reviewsLoaded = false;
        return [];
      }),
    ]);
    reviews = reviewRows;
    photoCount = reviews.reduce((sum, r) => sum + photoCountOf(r), 0);
    venue = venues[0];
    // 노출을 꺼둔 공연장은 주소를 직접 입력해도 페이지를 만들지 않는다(사이트맵과 동일 기준).
    if (!venue || venue.is_visible === false) return notFoundPage(event);
    // DB에는 "극장명_홀명"으로 저장돼 있지만 제목·설명·본문·구조화 데이터에는
    // 밑줄 대신 공백으로 내보낸다 (검색엔진이 "충무아트센터 대극장"처럼 단어를
    // 나눠 읽도록).
    venue.name = String(venue.name || "").replace(/_/g, " ");
    blocks = blockRows;
  } catch (e) {
    console.error("venue-page function: Supabase fetch failed", e);
    return { statusCode: 502, body: "Upstream error" };
  }

  let indexHtml;
  try {
    const indexRes = await fetch(`${origin}/index.html`);
    indexHtml = await indexRes.text();
  } catch (e) {
    console.error("venue-page function: failed to fetch index.html", e);
    return { statusCode: 502, body: "Upstream error" };
  }

  // "뮤지컬"/"연극" spelled out explicitly in the title/description — the
  // venue name alone won't surface for someone searching the broader
  // category rather than a specific venue by name.
  const canonicalUrl = `https://xn--on3b27no0awn.com/venue/${id}`;

  const floors = [...new Set(blocks.map((b) => b.floor))].sort((a, b) => a - b);

  // 사진이 충분히 쌓인 공연장은 제목·설명에 공연장별 고유 정보(사진 장수·층 구성)를 넣어
  // 검색 결과에서 공연장끼리 구분되게 한다. 현재 공연명은 공연이 바뀔 때마다 검색엔진이
  // 다시 수집해야 하므로 일부러 넣지 않는다. 부족하면 기존 문구를 그대로 쓴다.
  const hasCount = photoCount >= MIN_PHOTOS_FOR_COUNT;
  const floorsText = floors.length ? `${floors.map((f) => `${f}층`).join("·")} ` : "";
  const title = hasCount
    ? `${venue.name} 좌석 시야 후기 | 시야 사진 ${photoCount}장 - 잘보여유`
    : `${venue.name} 좌석 시야 후기 | 뮤지컬·연극 공연장 - 잘보여유`;
  // 네이버 서치어드바이저가 설명을 80자 이내로 권장하므로(넘으면 검색 결과에서 잘림),
  // 공연장 이름이 길어도 80자 이하가 되도록 풍부한 문구부터 차례로 시도한다.
  const fitDescription = (candidates) =>
    candidates.find((s) => [...s].length <= 80) || [...candidates[candidates.length - 1]].slice(0, 80).join("");
  const description = hasCount
    ? fitDescription([
        `${venue.name} ${floorsText}실제 시야 사진 ${photoCount}장과 후기를 확인하세요. 뮤지컬·연극 공연장 시야 공유 서비스 잘보여유.`,
        `${venue.name} ${floorsText}실제 시야 사진 ${photoCount}장과 후기를 확인하세요. 뮤지컬·연극 공연장 잘보여유.`,
        `${venue.name} 실제 시야 사진 ${photoCount}장과 후기를 확인하세요. 뮤지컬·연극 공연장 잘보여유.`,
        `${venue.name} 시야 사진 ${photoCount}장과 후기를 확인하세요. 잘보여유.`,
      ])
    : fitDescription([
        `${venue.name}에서 실제 관람객이 등록한 구역별 좌석 시야 사진과 후기를 확인하세요. 잘보여유.`,
        `${venue.name}의 구역별 좌석 시야 사진과 후기를 확인하세요. 뮤지컬·연극 공연장 잘보여유.`,
        `${venue.name}의 좌석 시야 사진과 후기를 확인하세요. 잘보여유.`,
      ]);
  const floorListHtml = floors
    .map((floor) => {
      const names = blocks
        .filter((b) => b.floor === floor)
        .map((b) => escapeHtml(b.full_name || (b.block_code ? `${b.block_code}구역` : "구역")))
        .join(", ");
      return `<li>${floor}층: ${names}</li>`;
    })
    .join("");

  // ── 검색엔진용 본문 보강(2026-12-17) ─────────────────────────────────────
  // 공연장 페이지에 글이 거의 없어(배치도·사진 위주) 검색엔진이 내용을 판단하기 어렵던 문제 대응.
  // 실제 관람객 후기 글을 넣어 "충무아트센터 2층 시야" 같은 검색어에 걸릴 고유한 글을 만든다.
  // 숨김(is_blocked) 후기는 조회 단계에서 빠지고, 작성자 닉네임은 넣지 않는다. 문구를 지어내지 않고
  // DB 값(장수·좌석 위치·후기 글)만 쓴다. 화면 모양은 그대로(아래 ssr-seo-content 안, 앱이 뜨면 사라짐).
  const withPhoto = reviews.filter((r) => photoCountOf(r) > 0);
  const floorStats = new Map();
  withPhoto.forEach((r) => {
    const f = r.musical_seats && r.musical_seats.musical_blocks ? r.musical_seats.musical_blocks.floor : null;
    if (f == null) return;
    const s = floorStats.get(f) || { photos: 0, seats: new Set(), blocks: new Map() };
    s.photos += photoCountOf(r);
    s.seats.add(r.musical_seats.id);
    const bName = r.musical_seats.musical_blocks.full_name || r.musical_seats.musical_blocks.block_code;
    if (bName) s.blocks.set(bName, (s.blocks.get(bName) || 0) + photoCountOf(r));
    floorStats.set(f, s);
  });
  const floorSummaryHtml = [...floorStats.keys()]
    .sort((a, b) => a - b)
    .map((f) => {
      const s = floorStats.get(f);
      const topBlocks = [...s.blocks.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([name, n]) => `${escapeHtml(name)} ${n}장`)
        .join(", ");
      return `<li>${escapeHtml(venue.name)} ${f}층 시야: 좌석 ${s.seats.size}곳, 시야 사진 ${s.photos}장${topBlocks ? ` (사진이 많은 구역: ${topBlocks})` : ""}</li>`;
    })
    .join("");

  const recent = withPhoto
    .filter((r) => r.user_id !== OFFICIAL_SOURCE_USER_ID && [...String(r.content || "").trim()].length >= SEO_MIN_CONTENT_CHARS)
    .sort((a, b) => String(b.ins_dtm || "").localeCompare(String(a.ins_dtm || "")))
    .slice(0, SEO_RECENT_REVIEWS);
  let showNames = new Map();
  const showIds = [...new Set(recent.map((r) => r.musical_show_id).filter(Boolean))];
  if (showIds.length) {
    try {
      const shows = await supabaseGet(`/musical_shows?id=in.(${showIds.join(",")})&select=id,show_name`);
      showNames = new Map(shows.map((s) => [s.id, s.show_name]));
    } catch (e) {
      console.error("venue-page function: show name fetch failed", e);
    }
  }
  const recentHtml = recent
    .map((r) => {
      const place = seatPlaceLabel(r.musical_seats);
      const date = String(r.watched_date || r.ins_dtm || "").slice(0, 10);
      const show = showNames.get(r.musical_show_id) || r.show_name_text || "";
      const meta = [date ? `${date} 관람` : "", show].filter(Boolean).map(escapeHtml).join(" · ");
      return `<li><a href="/seat/${r.musical_seats.id}">${escapeHtml(venue.name)} ${escapeHtml(place)} 시야</a>${meta ? ` <small>(${meta})</small>` : ""}<br>${escapeHtml(clipText(r.content, SEO_MAX_CONTENT_CHARS))}</li>`;
    })
    .join("");

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "PerformingArtsTheater",
    name: venue.name,
    address: venue.address || undefined,
    url: canonicalUrl,
  };

  // 화면에는 보이지 않는, 검색엔진용 경로 정보("잘보여유 > 공연장"). 주소는 그대로 둔다.
  const breadcrumbLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "잘보여유", item: "https://xn--on3b27no0awn.com/" },
      { "@type": "ListItem", position: 2, name: venue.name },
    ],
  };

  // app_v6.js's <body> is `display:flex; align-items:center; justify-content:center`
  // to center the phone-frame #app-content div — dropping this as a plain
  // sibling made it a second flex item fighting #app-content for space
  // (visible as a broken/squished flash right after landing, before JS
  // removes this div). position:fixed takes it out of that flex flow
  // entirely so it just overlays full-screen instead of participating in
  // body's layout, and the inline bg/text colors (with hard-coded
  // fallbacks matching the dark theme default) keep it from flashing
  // unstyled before style_v6.css has painted.
  // First-fold content is a loading spinner, not the crawler text — a real
  // visitor landing here was flashing a whole wall of text (title, floor
  // list, food/parking info) for the ~0.5-1s it takes app_v6.js to load
  // and remove this div, which read as "some other broken page" even
  // after the flex-layout squish itself was fixed. The rich text is still
  // genuinely present and visible in the DOM (just below the fold) —
  // scrolling reveals it — so crawlers see the exact same content as
  // before; this isn't cloaking, just ordering what a human notices first.
  const seoContentHtml = `
<div id="ssr-seo-content" style="position:fixed;inset:0;z-index:9999;overflow-y:auto;background:var(--bg-app,#080a0f);color:var(--text-primary,#f3f4f6);">
  <div style="min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;">
    <img src="/assets/header-logo.png" alt="잘보여유" style="height:28px;">
    <div style="width:26px;height:26px;border:3px solid rgba(255,255,255,0.15);border-top-color:#8b5cf6;border-radius:50%;animation:ssr-spin 0.8s linear infinite;"></div>
    <style>@keyframes ssr-spin{to{transform:rotate(360deg)}}</style>
  </div>
  <div style="max-width:640px;margin:0 auto;padding:0 16px 20px;font-family:sans-serif;line-height:1.6;">
    <h1>${escapeHtml(venue.name)} 좌석 시야 후기</h1>
    <p>${escapeHtml(venue.address || "")}</p>
    ${floorSummaryHtml ? `<h2>층별 시야 사진</h2><ul>${floorSummaryHtml}</ul>` : ""}
    ${recentHtml ? `<h2>최근 등록된 ${escapeHtml(venue.name)} 시야 후기</h2><ul>${recentHtml}</ul>` : ""}
    <h2>구역 정보</h2>
    <ul>${floorListHtml}</ul>
    ${venue.food_info ? `<h2>맛집 정보</h2><p>${escapeHtml(venue.food_info)}</p>` : ""}
    ${venue.parking_info ? `<h2>주차 정보</h2><p>${escapeHtml(venue.parking_info)}</p>` : ""}
    <p>실제 관람객이 등록한 ${escapeHtml(venue.name)}의 구역별 좌석 시야 사진은 앱에서 바로 확인하실 수 있습니다.</p>
  </div>
</div>`;

  // Replacement strings hold free-text venue data (food_info/parking_info
  // etc. can contain arbitrary characters) — using a function as the
  // second arg to .replace() instead of a plain string sidesteps String
  // .replace's special "$&"/"$1"-style pattern substitution, which would
  // otherwise silently mangle output if any of that text ever contains a
  // literal "$".
  const titleTag = escapeHtml(title);
  const descTag = escapeHtml(description);
  // 2026-12-26 애드센스 '가치 없는 콘텐츠' 대응: 시야 사진이 한 장도 없는 공연장은 구글에서만 제외한다.
  // name="googlebot" 은 구글만 읽는 표시라 네이버(Yeti) 수집·노출에는 영향이 없다 — 일반 "robots"로 바꾸지 말 것.
  // 사진이 한 장이라도 생기면 다음 요청부터 표시가 자동으로 빠진다. 후기 조회가 실패한 경우는 달지 않는다.
  const googleNoindex = reviewsLoaded && photoCount === 0 ? `<meta name="googlebot" content="noindex">\n` : "";

  let html = indexHtml
    .replace(/<title>[^<]*<\/title>/, () => `<title>${titleTag}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, () => `<meta name="description" content="${descTag}">`)
    .replace(/<meta property="og:title" content="[^"]*">/, () => `<meta property="og:title" content="${titleTag}">`)
    .replace(/<meta property="og:description" content="[^"]*">/, () => `<meta property="og:description" content="${descTag}">`)
    .replace(/<meta property="og:url" content="[^"]*">/, () => `<meta property="og:url" content="${canonicalUrl}">`)
    // 공유·검색 썸네일 후보를 사이트 공통 이미지 대신 이 공연장의 대표 이미지로 바꾼다.
    // 대표 이미지가 없거나 https 주소가 아니면 공통 이미지를 그대로 둔다.
    .replace(/<meta property="og:image" content="[^"]*">/, (m) =>
      /^https:\/\//.test(venue.bg_image_url || "") ? `<meta property="og:image" content="${escapeHtml(venue.bg_image_url)}">` : m
    )
    .replace(
      "</head>",
      () => `${googleNoindex}<link rel="canonical" href="${canonicalUrl}">\n<script type="application/ld+json">${safeJsonLd(jsonLd)}</script>\n<script type="application/ld+json">${safeJsonLd(breadcrumbLd)}</script>\n</head>`
    )
    // 홈 화면 문구의 <h1>을 같은 모양의 <p>로 바꿔 이 페이지의 <h1>은 공연장 이름 하나만
    // 남긴다(네이버 진단 "H1 2개 이상" 대응). seat-page.js 와 같은 처리.
    .replace(/<h1 class="hero-title">([\s\S]*?)<\/h1>/, (m, inner) => `<p class="hero-title">${inner}</p>`)
    // 구글 전용: 이 공연장 화면(view-venue-detail)을 뺀 나머지 숨은 화면·창(홈 목록, 마이페이지,
    // "준비 중인 구장" 안내, 이벤트 팝업 등)에 data-nosnippet 을 달아 구글이 검색 설명문을
    // 거기서 뽑아 쓰지 않게 한다(2026-10-28, 구글 설명이 "나의 시야 등록 내역 · 준비 중인
    // 구장입니다…"로 나오던 문제). 구글이 정한 속성이라 네이버 수집·노출과는 무관하고 화면도 그대로다.
    .replace(/<section id="view-(?!venue-detail")/g, '<section data-nosnippet id="view-')
    .replace(/<div class="modal([ "])/g, '<div data-nosnippet class="modal$1')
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
