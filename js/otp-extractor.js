// Bộ bóc tách mã OTP thông minh (ưu tiên chuẩn Meta / Muse 6 số) + Chuông báo âm thanh iOS
window.OtpExtractor = (() => {
  let audioCtx = null;

  function stripHtml(html) {
    if (!html) return "";
    return html
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(dec))
      .replace(/\s+/g, " ")
      .trim();
  }

  function isLikelyNoiseNumber(code) {
    const n = Number(code);
    // Loại trừ các năm phổ biến nếu không đứng ngay cạnh từ khóa OTP
    if (code.length === 4 && n >= 1990 && n <= 2035) return true;
    return false;
  }

  function extractOtp(emailObj) {
    if (!emailObj) return { otp: null, verifyLink: null };
    const subject = String(emailObj.subject || "");
    const plainBody = String(emailObj.body || "");
    const strippedHtml = stripHtml(emailObj.html_body || "");
    const combined = `${subject}\n${plainBody}\n${strippedHtml}`;

    // 1. Ưu tiên cao nhất: Mẫu Meta / Muse tiếng Nhật, Anh, Việt trong tiêu đề
    const subjSix = subject.match(/(?<!\d)(\d{6})(?!\d)/);
    if (subjSix) {
      return { otp: subjSix[1], verifyLink: extractVerifyLink(emailObj) };
    }

    // 2. Mẫu có từ khóa xác thực đứng gần mã 4-8 số (chuẩn Muse: 認証コード / confirmation code / mã xác nhận)
    const keywordPatterns = [
      /(?:認証コード|確認コード|セキュリティコード|confirmation\s*code|verification\s*code|security\s*code|login\s*code|one[-\s]*time\s*code|mã\s*xác\s*nhận|mã\s*xác\s*minh|mã\s*otp|otp|code|passcode)[^\dA-Za-z]{0,45}(?<!\d)(\d{4,8})(?!\d)/i,
      /(?<!\d)(\d{6})(?!\d)[^\n]{0,35}(?:is your|là mã|認証コード|confirmation|verification)/i
    ];

    for (const regex of keywordPatterns) {
      const m = combined.match(regex);
      if (m && m[1]) {
        return { otp: m[1], verifyLink: extractVerifyLink(emailObj) };
      }
    }

    // 3. Quét mã 6 số độc lập trong nội dung thư
    const sixMatches = [...combined.matchAll(/(?<!\d)(\d{6})(?!\d)/g)].map((m) => m[1]);
    if (sixMatches.length > 0) {
      return { otp: sixMatches[0], verifyLink: extractVerifyLink(emailObj) };
    }

    // 4. Quét mã 4-8 số bất kỳ không phải năm
    const anyDigits = [...combined.matchAll(/(?<!\d)(\d{4,8})(?!\d)/g)].map((m) => m[1]);
    for (const candidate of anyDigits) {
      if (!isLikelyNoiseNumber(candidate)) {
        return { otp: candidate, verifyLink: extractVerifyLink(emailObj) };
      }
    }

    return { otp: null, verifyLink: extractVerifyLink(emailObj) };
  }

  function extractVerifyLink(emailObj) {
    const raw = `${emailObj.html_body || ""}\n${emailObj.body || ""}`;
    const urls = raw.match(/https?:\/\/[^\s"'<>]+/gi) || [];
    for (const u of urls) {
      if (/(verify|confirm|activate|token|auth|magic|validate)/i.test(u) && !/\.(png|jpg|jpeg|gif|svg|css)(\?|$)/i.test(u)) {
        return u.replace(/&amp;/g, "&");
      }
    }
    return null;
  }

  // Mở khóa AudioContext trên iOS sau thao tác chạm đầu tiên của người dùng
  function unlockAudio() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === "suspended") audioCtx.resume();
    } catch (_) {}
  }

  function playOtpChime() {
    try {
      unlockAudio();
      if (!audioCtx) return;
      const now = audioCtx.currentTime;
      const notes = [880, 1174.66, 1567.98]; // A5 -> D6 -> G6 trong trẻo rõ nét
      notes.forEach((freq, idx) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + idx * 0.11);
        gain.gain.setValueAtTime(0.001, now + idx * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.26, now + idx * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.28);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(now + idx * 0.11);
        osc.stop(now + idx * 0.11 + 0.3);
      });
    } catch (_) {}

    if (navigator.vibrate) {
      try { navigator.vibrate([120, 60, 160]); } catch (_) {}
    }
  }

  async function fireAlertNotification(otp, email, barkKey = "") {
    playOtpChime();

    // Thông báo cục bộ qua Service Worker / Notification API (nếu đã cấp quyền)
    if ("Notification" in window && Notification.permission === "granted") {
      try {
        const reg = await navigator.serviceWorker?.getRegistration();
        const title = `🔑 Mã OTP: ${otp}`;
        const options = {
          body: `Mail: ${email} — Chạm vào App để Copy ngay!`,
          icon: "./icons/icon.svg",
          tag: `otp-${otp}`
        };
        if (reg && reg.showNotification) {
          await reg.showNotification(title, options);
        } else {
          new Notification(title, options);
        }
      } catch (_) {}
    }

    // Nếu anh Duy nhập Bark Key (app Bark miễn phí trên iOS hỗ trợ autoCopy=1)
    const cleanBark = (barkKey || "").trim().replace(/^https?:\/\/api\.day\.app\//i, "").replace(/\/+$/, "");
    if (cleanBark) {
      try {
        const barkUrl = `https://api.day.app/${encodeURIComponent(cleanBark)}/${encodeURIComponent("🔑 OTP Muse: " + otp)}/${encodeURIComponent(email + " (Đã tự Copy)")}?copy=${encodeURIComponent(otp)}&autoCopy=1&sound=bell&level=timeSensitive`;
        fetch(barkUrl, { mode: "no-cors" }).catch(() => {});
      } catch (_) {}
    }
  }

  return {
    stripHtml,
    extractOtp,
    unlockAudio,
    playOtpChime,
    fireAlertNotification
  };
})();
