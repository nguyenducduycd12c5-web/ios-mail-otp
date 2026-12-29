// Sinh Script chạy ngầm trên app Scriptable (iOS) để Nổ Thông Báo Đỉnh Màn Hình + Tự Copy OTP khi đang ở bên trang Muse
window.ScriptableBridge = (() => {
  const SCRIPT_NAME = "MuseMail_AutoOTP";

  function generateScriptableSource(appWebUrl) {
    const cleanWebUrl = (appWebUrl || window.location.origin + window.location.pathname).replace(/\/index\.html$/, "/");
    return `// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: cyan; icon-glyph: key;

// ============================================================================
// MUSE MAIL & AUTO-OTP (CHẠY NGẦM TRÊN IPHONE - TỰ NỔ THÔNG BÁO & TỰ COPY OTP)
// Tích hợp đồng bộ danh sách Acc với Web App: ${cleanWebUrl}
// ============================================================================

const APP_WEB_URL = "${cleanWebUrl}";
const BASE_API = "https://tinyhost.shop";
const CLEAN_DOMAINS = [
  "workhorsefilms.com", "parisdaily.fr", "empva11.com", "orbixacoa.com",
  "depdocla.net", "dreamadventure.org", "jrhmail.com", "bbmailku.com",
  "bangdieukhien.net", "kpmn-design.org"
];
const FIRST = ["kenji","haruto","sota","ren","yuto","riku","kaito","aoi","sakura","takumi","naoki"];
const LAST = ["sato","suzuki","tanaka","ito","watanabe","yamamoto","nakamura","kobayashi","kato"];

function pick(a) { return a[Math.floor(Math.random() * a.length)]; }
function rand(a, b) { return Math.floor(Math.random() * (b - a + 1)) + a; }

async function notify(title, body, openUrl = null) {
  const n = new Notification();
  n.title = title;
  n.body = body;
  n.sound = "default";
  if (openUrl) n.openURL = openUrl;
  await n.schedule();
}

async function createCleanTinyhostEmail() {
  let domain = null;
  try {
    const r = new Request(BASE_API + "/api/random-domains/?page=1&limit=40");
    r.timeoutInterval = 6;
    const data = await r.loadJSON();
    const list = (data.domains || []).filter(d => !d.includes(".io.vn") && d.split(".").length === 2 && (/\\.(com|net|org|fr|site|online)$/.test(d)));
    for (const d of list.slice(0, 5)) {
      try {
        const mxReq = new Request(BASE_API + "/api/check-mx/" + encodeURIComponent(d));
        mxReq.timeoutInterval = 4;
        const mx = await mxReq.loadJSON();
        if (mx.result === "online" && !mx.blocked) { domain = d; break; }
      } catch (_) {}
    }
  } catch (_) {}
  if (!domain) domain = pick(CLEAN_DOMAINS);
  const first = pick(FIRST);
  const last = pick(LAST);
  const user = first + "." + last + rand(12, 989);
  return { email: user + "@" + domain, first, last, dob: rand(1992, 2003) + "-0" + rand(1, 9) + "-" + rand(10, 28) };
}

function extractOtpFromText(subj, body, html) {
  const sMatch = String(subj || "").match(/(?<!\\d)(\\d{6})(?!\\d)/);
  if (sMatch) return sMatch[1];
  const cleanHtml = String(html || "").replace(/<[^>]+>/g, " ");
  const full = [subj, body, cleanHtml].join(" ");
  const kw = full.match(/(?:認証コード|confirmation\\s*code|verification\\s*code|mã\\s*xác\\s*nhận|otp|code)[^\\d]{0,40}(\\d{4,8})/i);
  if (kw) return kw[1];
  const six = full.match(/(?<!\\d)(\\d{6})(?!\\d)/);
  return six ? six[1] : null;
}

async function watchOtpLoop(email, pass = "") {
  const [user, domain] = email.split("@");
  const startMs = Date.now();
  const maxWaitMs = 95000; // Canh ngầm tối đa 95 giây

  while (Date.now() - startMs < maxWaitMs) {
    try {
      const req = new Request(BASE_API + "/api/email/" + encodeURIComponent(domain) + "/" + encodeURIComponent(user) + "/?page=1&limit=5&_t=" + Date.now());
      req.timeoutInterval = 6;
      const data = await req.loadJSON();
      const emails = data.emails || [];
      for (const em of emails) {
        const otp = extractOtpFromText(em.subject, em.body, em.html_body);
        if (otp) {
          Pasteboard.copy(otp);
          const syncPayload = encodeURIComponent(JSON.stringify({ email, password: pass, otp, note: "Muse" }));
          const syncUrl = APP_WEB_URL + "#sync_acc=" + syncPayload;
          await notify("🔑 OTP Muse: " + otp + " (Đã tự Copy!)", "Dán ngay vào ô mã! Chạm thông báo này nếu muốn lưu vào danh sách Web App.", syncUrl);
          return otp;
        }
      }
    } catch (_) {}
    await new Promise(r => Timer.schedule(2200, false, r));
  }
  await notify("⏳ Hết 95s chờ OTP", "Chưa thấy thư mới cho " + email + ". Mở Web App để kiểm tra tiếp.");
  return null;
}

async function main() {
  const params = args.queryParameters || {};
  let email = (params.email || "").trim();
  let pass = (params.pass || "Muse@2026!").trim();

  if (!email) {
    const info = await createCleanTinyhostEmail();
    email = info.email;
  }

  Pasteboard.copy(email);
  await notify("📧 Đã Copy Mail: " + email, "Qua Muse dán mail và bấm gửi mã đi anh! Tool đang canh OTP ngầm 95s...");
  await watchOtpLoop(email, pass);
  Script.complete();
}

await main();
`;
  }

  function downloadScriptableFile() {
    const code = generateScriptableSource();
    const blob = new Blob([code], { type: "application/javascript;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${SCRIPT_NAME}.js`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 600);
  }

  function launchBackgroundWatcher(email, password = "") {
    if (!email) return;
    const url = `scriptable:///run?scriptName=${encodeURIComponent(SCRIPT_NAME)}&email=${encodeURIComponent(email)}&pass=${encodeURIComponent(password)}`;
    window.location.href = url;
  }

  return {
    SCRIPT_NAME,
    generateScriptableSource,
    downloadScriptableFile,
    launchBackgroundWatcher
  };
})();
