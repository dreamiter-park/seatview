// Serves /sitemap.xml with every visible venue's /venue/:id URL included,
// generated fresh on each request instead of a static file someone has to
// remember to regenerate every time a venue is added. The static pages
// (home, terms, privacy, event-terms) are kept here too so this one file
// stays the single source of truth for the sitemap.

const SUPABASE_URL = "https://zgdumfqkhqroehaszmau.supabase.co/rest/v1";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpnZHVtZnFraHFyb2VoYXN6bWF1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ5MDA2NDcsImV4cCI6MjEwMDQ3NjY0N30.ZtbbY2R0iKMtmNyB36EF6YRR62TRV-_l6huo87FQ41g";
const SITE = "https://xn--on3b27no0awn.com";

async function supabaseGet(path) {
  const res = await fetch(`${SUPABASE_URL}${path}`, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` },
  });
  if (!res.ok) throw new Error(`Supabase request failed: ${res.status}`);
  return res.json();
}

// 구글 크롤러에게만 좌석(/seat/) 주소를 빼고 보여준다. 좌석 페이지는 seat-page.js에서
// 구글 전용 noindex(<meta name="googlebot">)를 걸어 두었는데, 사이트맵에는 계속 1,200개
// 넘게 올라가 있어 "색인하지 마라"와 "찾아보라"가 동시에 가는 모순 신호였다(GSC
// '발견됨 - 현재 색인이 생성되지 않음' 1,194건). 네이버(Yeti) 등 다른 검색엔진은
// 지금처럼 좌석 주소까지 전부 받는다 — 네이버 유입에는 영향이 없어야 한다.
const GOOGLE_CRAWLER_RE = /googlebot|google-inspectiontool|googleother/i;

exports.handler = async (event) => {
  const userAgent = (event && event.headers && event.headers["user-agent"]) || "";
  const isGoogleCrawler = GOOGLE_CRAWLER_RE.test(userAgent);

  let venues = [];
  try {
    // 노출을 꺼둔(is_visible=false) 공연장은 사이트맵에 넣지 않는다 — 좌석 배치가
    // 준비되기 전에 검색엔진에 빈 페이지가 잡히는 걸 막는다.
    venues = await supabaseGet(`/venues?is_visible=eq.true&select=id&order=id.asc`);
  } catch (e) {
    console.error("sitemap function: Supabase fetch failed", e);
    // Fall through and still return the static pages below rather than
    // failing the whole sitemap over a transient Supabase hiccup.
  }

  // Only seats with at least one real, non-blocked photo get their own
  // page (seat-page.js 404s on the rest) — pulling every review's
  // image_urls here and filtering client-side, since PostgREST has no
  // "array is non-empty" filter to push this down to the query itself.
  // PostgREST는 한 번에 최대 1000행만 돌려주므로(후기가 1000건을 넘으면 뒤쪽 좌석이
  // 사이트맵에서 조용히 빠진다) 끝까지 나눠서 읽는다. order=id.asc는 페이지 사이에
  // 행이 겹치거나 빠지지 않게 순서를 고정하기 위한 것.
  let seatIds = [];
  try {
    const PAGE = 1000;
    const withPhotos = [];
    for (let offset = 0; ; offset += PAGE) {
      const rows = await supabaseGet(
        `/musical_seat_reviews?is_blocked=eq.false&select=musical_seat_id,image_urls` +
          `&order=id.asc&limit=${PAGE}&offset=${offset}`
      );
      rows.forEach((r) => {
        if (Array.isArray(r.image_urls) && r.image_urls.length > 0) withPhotos.push(r);
      });
      if (rows.length < PAGE) break;
    }
    seatIds = [...new Set(withPhotos.map((r) => r.musical_seat_id).filter((id) => id != null))];
  } catch (e) {
    console.error("sitemap function: seat review fetch failed", e);
  }

  const staticUrls = [
    { loc: `${SITE}/`, changefreq: "daily", priority: "1.0" },
    { loc: `${SITE}/terms.html`, changefreq: "yearly", priority: "0.3" },
    { loc: `${SITE}/privacy.html`, changefreq: "yearly", priority: "0.3" },
    { loc: `${SITE}/event-terms.html`, changefreq: "monthly", priority: "0.3" },
    { loc: `${SITE}/faq.html`, changefreq: "monthly", priority: "0.5" },
    { loc: `${SITE}/about.html`, changefreq: "monthly", priority: "0.5" },
    { loc: `${SITE}/notice`, changefreq: "weekly", priority: "0.4" },
  ];

  // 2026-12-26: 구글에게만, 시야 사진이 한 장도 없는 공연장을 사이트맵에서 뺀다. 그 공연장 페이지는
  // venue-page.js 에서 구글 전용 noindex 를 달기 때문에 "색인하지 마라"와 "찾아보라"가 같이 가지 않게
  // 맞춘 것(기준도 같음: 숨김 아닌 후기의 사진 수 0). 사진이 생기면 다음 요청부터 자동으로 다시 들어간다.
  // 네이버(Yeti) 등 다른 검색엔진 사이트맵은 그대로 — 이 조회는 구글 요청일 때만 한다.
  // 조회가 실패하면 빼지 않고 기존처럼 전부 넣는다(멀쩡한 공연장이 빠지는 일이 없게).
  if (isGoogleCrawler && venues.length) {
    try {
      const PAGE = 1000;
      const litVenueIds = new Set();
      for (let offset = 0; ; offset += PAGE) {
        const rows = await supabaseGet(
          `/musical_seat_reviews?is_blocked=eq.false&select=image_urls,musical_seats!inner(musical_blocks!inner(venue_id))` +
            `&order=id.asc&limit=${PAGE}&offset=${offset}`
        );
        rows.forEach((r) => {
          const hasPhoto = Array.isArray(r.image_urls) && r.image_urls.filter(Boolean).length > 0;
          const vid = r.musical_seats && r.musical_seats.musical_blocks && r.musical_seats.musical_blocks.venue_id;
          if (hasPhoto && vid != null) litVenueIds.add(vid);
        });
        if (rows.length < PAGE) break;
      }
      venues = venues.filter((v) => litVenueIds.has(v.id));
    } catch (e) {
      console.error("sitemap function: venue photo check failed (keeping all venues)", e);
    }
  }

  const venueUrls = venues.map((v) => ({
    loc: `${SITE}/venue/${v.id}`,
    changefreq: "weekly",
    priority: "0.8",
  }));

  const seatUrls = seatIds.map((id) => ({
    loc: `${SITE}/seat/${id}`,
    changefreq: "monthly",
    priority: "0.6",
  }));

  const today = new Date().toISOString().slice(0, 10);
  const allUrls = isGoogleCrawler ? [...staticUrls, ...venueUrls] : [...staticUrls, ...venueUrls, ...seatUrls];
  const body =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    allUrls
      .map(
        (u) =>
          `  <url>\n    <loc>${u.loc}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`
      )
      .join("\n") +
    `\n</urlset>\n`;

  return {
    statusCode: 200,
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      // 요청자(구글/그 외)에 따라 내용이 달라지므로 CDN에 캐시하지 않는다. 캐시하면
      // 구글용(좌석 제외) 사이트맵이 네이버에게 그대로 나갈 수 있다. 크롤러가 사이트맵을
      // 자주 받지 않아 매번 새로 만들어도 부담이 거의 없다.
      "Cache-Control": "public, max-age=0, must-revalidate",
      Vary: "User-Agent",
    },
    body,
  };
};
