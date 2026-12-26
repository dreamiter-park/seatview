// /notice : 공지사항을 검색엔진도 읽을 수 있는 별도 페이지로 보여 준다 (2026-12-26, 애드센스 '가치 없는 콘텐츠' 대응).
// 앱 안의 공지 화면(#notice)은 그대로 두고, 이 페이지는 FAQ 페이지와 같은 모양의 독립 페이지다.
// 운영자 결정: '안내'·'이벤트' 공지만 싣는다. '당첨자 발표'(닉네임·이메일 일부가 들어 있음)는 검색에 남지 않도록
// 절대 넣지 않는다 — 아래 SHOWN_CATEGORIES 에 발표 분류를 추가하지 말 것.
// 사람과 검색봇이 같은 내용을 본다(봇 전용 내용 없음).

const SUPABASE_URL = "https://zgdumfqkhqroehaszmau.supabase.co/rest/v1";
const SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InpnZHVtZnFraHFyb2VoYXN6bWF1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ5MDA2NDcsImV4cCI6MjEwMDQ3NjY0N30.ZtbbY2R0iKMtmNyB36EF6YRR62TRV-_l6huo87FQ41g";
const SITE = "https://xn--on3b27no0awn.com";
const SHOWN_CATEGORIES = ["안내", "이벤트"];

function escapeHtml(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// 앱(app_v6.js renderNoticeBody)과 같은 규칙: "---" 한 줄은 구분선, 선 위는 요약, 선 아래는 본문 카드.
function renderBody(body) {
  const parts = String(body == null ? "" : body)
    .split(/\r?\n[ \t]*-{3,}[ \t]*\r?\n/)
    .map((p) => escapeHtml(p.replace(/^(\r?\n)+|(\r?\n)+$/g, "")));
  if (parts.length < 2) return parts[0];
  return `<div class="notice-summary">${parts[0]}</div><hr class="notice-divider"><div class="notice-card">${parts.slice(1).join('<hr class="notice-divider">')}</div>`;
}

function formatDate(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return "";
  const parts = new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const pick = (t) => (parts.find((p) => p.type === t) || {}).value || "";
  return `${pick("year")}.${pick("month")}.${pick("day")}`;
}

const BASE_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "X-Frame-Options": "SAMEORIGIN",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Content-Security-Policy": "object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
};

exports.handler = async () => {
  let notices;
  try {
    const cats = encodeURIComponent(`(${SHOWN_CATEGORIES.map((c) => `"${c}"`).join(",")})`);
    const res = await fetch(
      `${SUPABASE_URL}/notices?is_visible=eq.true&category=in.${cats}` +
        `&select=id,category,title,body,is_pinned,published_at&order=is_pinned.desc,published_at.desc&limit=50`,
      { headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${SUPABASE_ANON_KEY}` } }
    );
    if (!res.ok) throw new Error(`Supabase request failed: ${res.status}`);
    notices = await res.json();
  } catch (e) {
    console.error("notice-page function: fetch failed", e);
    // 오류 화면은 CDN에 저장하지 않는다(Cache-Control 없음).
    return { statusCode: 503, headers: BASE_HEADERS, body: "<!DOCTYPE html><html lang=\"ko\"><meta charset=\"UTF-8\"><title>공지사항 - 잘보여유</title><p>공지사항을 불러오지 못했어요. 잠시 후 다시 시도해 주세요.</p></html>" };
  }
  // 혹시 분류 조건이 바뀌어도 발표 공지가 섞이지 않게 한 번 더 거른다.
  notices = (notices || []).filter((n) => SHOWN_CATEGORIES.includes(n.category));

  const items = notices.length
    ? notices.map((n) => `
    <details class="notice-item">
      <summary><span class="notice-cat">${escapeHtml(n.category)}</span><span class="notice-title">${n.is_pinned ? "📌 " : ""}${escapeHtml(n.title)}</span><span class="notice-date">${formatDate(n.published_at)}</span></summary>
      <div class="notice-body">${renderBody(n.body)}</div>
    </details>`).join("\n")
    : `<p class="doc-intro">등록된 공지사항이 없어요.</p>`;

  const html = `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>공지사항 - 잘보여유</title>
  <meta name="description" content="잘보여유 서비스 이용 안내와 시야 사진 공유 이벤트 소식을 알려 드려요.">
  <link rel="canonical" href="${SITE}/notice">
  <link href="https://fonts.googleapis.com/css2?family=Noto+Sans+KR:wght@400;500;700;900&display=swap" rel="stylesheet">
  <style>
    :root {
      --bg-app: #080a0f;
      --bg-card: #121620;
      --bg-input: #1b202e;
      --border-color: rgba(255, 255, 255, 0.08);
      --text-primary: #f3f4f6;
      --text-secondary: #9ca3af;
      --text-muted: #6b7280;
      --accent-purple: #8b5cf6;
    }
    * { box-sizing: border-box; }
    body { margin: 0; background-color: var(--bg-app); color: var(--text-primary); font-family: 'Noto Sans KR', sans-serif; line-height: 1.7; }
    .page-header { position: sticky; top: 0; background: rgba(8, 10, 15, 0.9); backdrop-filter: blur(12px); border-bottom: 1px solid var(--border-color); padding: 16px 20px; display: flex; align-items: center; gap: 12px; z-index: 5; }
    .page-header a { color: var(--text-primary); text-decoration: none; font-size: 1.2rem; }
    .page-header h1 { font-size: 1.05rem; margin: 0; }
    .doc-container { max-width: 720px; margin: 0 auto; padding: 28px 20px 80px; }
    .doc-intro { color: var(--text-secondary); font-size: 0.84rem; margin: 0 0 16px; }
    a { color: var(--accent-purple); }
    .notice-item { background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 12px; margin-bottom: 10px; overflow: hidden; }
    .notice-item[open] { border-color: rgba(139, 92, 246, 0.4); }
    .notice-item summary { list-style: none; cursor: pointer; padding: 14px 16px; display: flex; align-items: center; gap: 8px; -webkit-tap-highlight-color: transparent; }
    .notice-item summary::-webkit-details-marker { display: none; }
    .notice-cat { flex-shrink: 0; font-size: 0.7rem; font-weight: 700; color: var(--accent-purple); background: rgba(139, 92, 246, 0.14); border-radius: 6px; padding: 2px 7px; }
    .notice-title { flex: 1; min-width: 0; font-size: 0.88rem; font-weight: 700; line-height: 1.5; }
    .notice-date { flex-shrink: 0; font-size: 0.7rem; color: var(--text-muted); }
    .notice-body { padding: 14px 16px 16px; border-top: 1px solid var(--border-color); font-size: 0.84rem; line-height: 1.7; color: var(--text-secondary); white-space: pre-wrap; word-break: keep-all; }
    .notice-summary { color: var(--text-primary); }
    .notice-divider { border: 0; border-top: 1px solid var(--border-color); margin: 14px 0; }
    .notice-card { padding: 14px; border-radius: 12px; background: var(--bg-input); border: 1px solid var(--border-color); }
    .note-box { background: var(--bg-card); border: 1px solid var(--border-color); border-radius: 12px; padding: 14px 16px; font-size: 0.8rem; color: var(--text-muted); margin-top: 40px; }
  </style>
</head>
<body>
  <header class="page-header">
    <a href="/" aria-label="홈으로">←</a>
    <h1>공지사항</h1>
  </header>
  <main class="doc-container">
    <p class="doc-intro">잘보여유 이용 안내와 이벤트 소식이에요. 궁금한 점은 <a href="/faq.html">자주 묻는 질문</a>에서 확인하거나 <a href="mailto:j2mi.help@gmail.com">j2mi.help@gmail.com</a>으로 보내 주세요.</p>
${items}
    <div class="note-box">
      <a href="/about.html">서비스 소개</a> · <a href="/terms.html">이용약관</a> · <a href="/privacy.html">개인정보처리방침</a> · <a href="/event-terms.html">이벤트 참여규정</a>
    </div>
  </main>
</body>
</html>`;

  return {
    statusCode: 200,
    headers: {
      ...BASE_HEADERS,
      // 공연장·좌석 페이지와 같은 방식: CDN에 1시간 저장(함수 실행 횟수 절약), 브라우저에는 저장하지 않음.
      "Cache-Control": "public, max-age=0, must-revalidate",
      "Netlify-CDN-Cache-Control": "public, durable, s-maxage=3600, stale-while-revalidate=3600",
    },
    body: html,
  };
};
