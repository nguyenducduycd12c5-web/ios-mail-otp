// Quản lý nguồn tạo Mail Hide (Tinyhost.shop, custom domain, hoặc 1secmail) & tạo hồ sơ Muse
window.MailProviders = (() => {
  const MUSE_CLEAN_DOMAINS = [
    "ironbrookco.com", "rezeptegesunde.com", "orbixacoa.com", "kpmn-design.org",
    "parisdaily.fr", "skingkong.com", "bbmailku.com", "empva11.com",
    "depdocla.net", "bangdieukhien.net"
  ];

  const BLOCKED_PATTERNS = [".io.vn", "gmail.com", "googlemail.com", "icloud.com", "clone", "spam", "temp", "trash", "fake"];
  const CLEAN_TLDS = [".com", ".org", ".net", ".fr"];

  const JP_FIRST = ["kenji", "haruto", "sota", "ren", "yuto", "riku", "kaito", "aoi", "sakura", "yui", "hikari", "takumi", "naoki", "daiki", "ryo"];
  const JP_LAST = ["sato", "suzuki", "tanaka", "ito", "watanabe", "yamamoto", "nakamura", "kobayashi", "kato", "yoshida", "yamada"];
  const US_FIRST = ["liam", "noah", "ethan", "lucas", "mason", "logan", "emma", "olivia", "sophia", "chloe", "grace", "hannah"];
  const US_LAST = ["miller", "carter", "bennett", "foster", "hayes", "morgan", "brooks", "parker", "collins", "turner"];

  let cachedDomains = [];

  function pick(arr) {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  function randInt(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  }

  // Phân tích link web tạo mail mà anh Duy dán vào
  function parseInputUrl(rawInput) {
    const text = (rawInput || "https://tinyhost.shop/").trim();

    // Nếu dán trực tiếp một địa chỉ email có sẵn (để lấy lại OTP đăng nhập Muse)
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) && !text.startsWith("http")) {
      const [user, domain] = text.toLowerCase().split("@");
      return { provider: "tinyhost", baseOrigin: "https://tinyhost.shop", fixedDomain: domain, fixedUser: user };
    }

    // Nếu dán tên miền trần (vd: bbmailku.com)
    if (!text.includes("://") && /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(text) && !text.includes("tinyhost.shop") && !text.includes("1secmail")) {
      return { provider: "tinyhost", baseOrigin: "https://tinyhost.shop", fixedDomain: text.toLowerCase(), fixedUser: null };
    }

    let urlObj;
    try {
      urlObj = new URL(text.startsWith("http") ? text : `https://${text}`);
    } catch (_) {
      return { provider: "tinyhost", baseOrigin: "https://tinyhost.shop", fixedDomain: null, fixedUser: null };
    }

    const host = urlObj.hostname.toLowerCase();
    const parts = urlObj.pathname.split("/").filter(Boolean);

    if (host.includes("1secmail.")) {
      return { provider: "1secmail", baseOrigin: "https://www.1secmail.com", fixedDomain: null, fixedUser: null };
    }

    // Mặc định hỗ trợ Tinyhost.shop và mọi mirror cùng cấu trúc API
    const baseOrigin = host.includes("tinyhost") ? "https://tinyhost.shop" : urlObj.origin;
    let fixedDomain = null;
    let fixedUser = null;

    // Hỗ trợ link dạng https://tinyhost.shop/email@domain.com hoặc https://tinyhost.shop/domain.com/user
    if (parts.length === 1) {
      if (parts[0].includes("@")) {
        const sp = parts[0].toLowerCase().split("@");
        fixedUser = sp[0];
        fixedDomain = sp[1];
      } else if (parts[0].includes(".")) {
        fixedDomain = parts[0].toLowerCase();
      }
    } else if (parts.length >= 2 && parts[0] !== "api") {
      if (parts[0].includes(".")) {
        fixedDomain = parts[0].toLowerCase();
        fixedUser = parts[1].toLowerCase();
      }
    }

    return { provider: "tinyhost", baseOrigin, fixedDomain, fixedUser };
  }

  function isCleanDomain(domain, strictMuse = true) {
    const d = (domain || "").toLowerCase();
    if (!d || BLOCKED_PATTERNS.some((b) => d.includes(b))) return false;
    if (!strictMuse) return true;
    const dotCount = d.split(".").length - 1;
    if (dotCount > 1 && !d.endsWith(".co.uk") && !d.endsWith(".com.au")) return false;
    return CLEAN_TLDS.some((tld) => d.endsWith(tld));
  }

  async function checkTinyhostMx(baseOrigin, domain) {
    try {
      const res = await fetch(`${baseOrigin}/api/check-mx/${encodeURIComponent(domain)}`, { cache: "no-store" });
      if (!res.ok) return true;
      const data = await res.json();
      return data.result === "online" && !data.blocked;
    } catch (_) {
      return true;
    }
  }

  async function fetchAvailableDomains(rawUrl, strictMuse = true) {
    const parsed = parseInputUrl(rawUrl);
    if (parsed.provider === "1secmail") {
      try {
        const r = await fetch("https://www.1secmail.com/api/v1/?action=getDomainList");
        const list = await r.json();
        return Array.isArray(list) && list.length ? list : ["1secmail.com", "1secmail.org", "1secmail.net"];
      } catch (_) {
        return ["1secmail.com", "1secmail.org"];
      }
    }

    if (parsed.fixedDomain) {
      return [parsed.fixedDomain];
    }

    try {
      const res = await fetch(`${parsed.baseOrigin}/api/random-domains/?page=1&limit=50`, { cache: "no-store" });
      const data = await res.json();
      const rawList = Array.isArray(data.domains) ? data.domains : [];
      const prioritized = [
        ...MUSE_CLEAN_DOMAINS,
        ...rawList.filter((d) => !MUSE_CLEAN_DOMAINS.includes(d) && isCleanDomain(d, strictMuse)),
        ...rawList.filter((d) => !MUSE_CLEAN_DOMAINS.includes(d) && !isCleanDomain(d, strictMuse) && isCleanDomain(d, false))
      ];
      const unique = [...new Set(prioritized)];
      if (unique.length > 0) {
        cachedDomains = unique;
        return unique;
      }
    } catch (_) {
      // Fallback sang danh sách domain sạch đã kiểm chứng
    }
    return cachedDomains.length ? cachedDomains : [...MUSE_CLEAN_DOMAINS];
  }

  function generateMuseProfile(region = "jp", customPassword = "") {
    const isJp = region === "jp";
    const first = isJp ? pick(JP_FIRST) : pick(US_FIRST);
    const last = isJp ? pick(JP_LAST) : pick(US_LAST);
    const username = `${first}.${last}${randInt(12, 989)}`;
    const year = randInt(1991, 2003); // >= 18 tuổi chuẩn điều kiện Meta/Muse
    const month = String(randInt(1, 12)).padStart(2, "0");
    const day = String(randInt(1, 28)).padStart(2, "0");
    const dob = `${year}-${month}-${day}`;
    const capFirst = first.charAt(0).toUpperCase() + first.slice(1);
    const capLast = last.charAt(0).toUpperCase() + last.slice(1);
    const password = (customPassword || "").trim() || `Muse@${capFirst}${randInt(108, 998)}!`;

    return { username, firstName: capFirst, lastName: capLast, dob, password };
  }

  async function createMailbox({ rawUrl, selectedDomain = "auto", region = "jp", customPassword = "", customPrefix = "" }) {
    const parsed = parseInputUrl(rawUrl);
    const profile = generateMuseProfile(region, customPassword);

    if (parsed.fixedUser && parsed.fixedDomain) {
      const email = `${parsed.fixedUser}@${parsed.fixedDomain}`;
      return {
        ...profile,
        username: parsed.fixedUser,
        domain: parsed.fixedDomain,
        email,
        provider: parsed.provider,
        baseOrigin: parsed.baseOrigin,
        inboxWebUrl: `${parsed.baseOrigin}/${parsed.fixedDomain}/${parsed.fixedUser}`
      };
    }

    const user = (customPrefix || "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "") || profile.username;
    let domain = selectedDomain && selectedDomain !== "auto" ? selectedDomain : parsed.fixedDomain;

    if (domain && parsed.provider === "tinyhost" && !parsed.fixedDomain) {
      const stillOnline = await checkTinyhostMx(parsed.baseOrigin, domain);
      if (!stillOnline) {
        throw new Error(`Tên miền ${domain} hiện đang Offline MX, anh chọn tên miền ⭐ khác hoặc để Tự chọn nhé!`);
      }
    }

    if (!domain) {
      const candidates = await fetchAvailableDomains(rawUrl, true);
      const tier1 = candidates.filter((d) => isCleanDomain(d, true)).sort(() => Math.random() - 0.5);
      const tier2 = candidates.filter((d) => !isCleanDomain(d, true)).sort(() => Math.random() - 0.5);
      const ordered = [...tier1, ...tier2];
      for (const candidate of ordered.slice(0, 8)) {
        if (parsed.provider === "tinyhost") {
          const ok = await checkTinyhostMx(parsed.baseOrigin, candidate);
          if (ok) {
            domain = candidate;
            break;
          }
        } else {
          domain = candidate;
          break;
        }
      }
      if (!domain) domain = tier1[0] || ordered[0] || MUSE_CLEAN_DOMAINS[0];
    }

    const email = `${user}@${domain}`;
    const inboxWebUrl = parsed.provider === "1secmail"
      ? `https://www.1secmail.com/?login=${user}&domain=${domain}`
      : `${parsed.baseOrigin}/${domain}/${user}`;

    return {
      ...profile,
      username: user,
      domain,
      email,
      provider: parsed.provider,
      baseOrigin: parsed.baseOrigin,
      inboxWebUrl
    };
  }

  async function fetchMessages(mailbox) {
    if (!mailbox || !mailbox.email) return [];
    const [user, domain] = mailbox.email.split("@");
    const provider = mailbox.provider || "tinyhost";
    const baseOrigin = mailbox.baseOrigin || "https://tinyhost.shop";

    if (provider === "1secmail") {
      const listUrl = `https://www.1secmail.com/api/v1/?action=getMessages&login=${encodeURIComponent(user)}&domain=${encodeURIComponent(domain)}`;
      const res = await fetch(listUrl, { cache: "no-store" });
      const items = await res.json();
      if (!Array.isArray(items)) return [];
      const full = await Promise.all(items.slice(0, 5).map(async (m) => {
        const dUrl = `https://www.1secmail.com/api/v1/?action=readMessage&login=${encodeURIComponent(user)}&domain=${encodeURIComponent(domain)}&id=${m.id}`;
        const dr = await fetch(dUrl, { cache: "no-store" });
        const detail = await dr.json();
        return {
          id: String(m.id),
          subject: detail.subject || m.subject || "(Không tiêu đề)",
          sender: detail.from || m.from || "",
          date: detail.date || m.date || "",
          body: detail.textBody || detail.body || "",
          html_body: detail.htmlBody || ""
        };
      }));
      return full;
    }

    const url = `${baseOrigin}/api/email/${encodeURIComponent(domain)}/${encodeURIComponent(user)}/?page=1&limit=10&_t=${Date.now()}`;
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const emails = Array.isArray(data.emails) ? data.emails : [];

    return Promise.all(emails.map(async (em) => {
      if ((em.body && em.body.length > 10) || (em.html_body && em.html_body.length > 10)) {
        return { ...em, id: String(em.id) };
      }
      try {
        const detailRes = await fetch(`${baseOrigin}/api/email/${encodeURIComponent(domain)}/${encodeURIComponent(user)}/${encodeURIComponent(em.id)}`, { cache: "no-store" });
        if (detailRes.ok) {
          const detail = await detailRes.json();
          return { ...em, ...detail, id: String(em.id) };
        }
      } catch (_) {}
      return { ...em, id: String(em.id) };
    }));
  }

  return {
    MUSE_CLEAN_DOMAINS,
    parseInputUrl,
    fetchAvailableDomains,
    createMailbox,
    fetchMessages
  };
})();
