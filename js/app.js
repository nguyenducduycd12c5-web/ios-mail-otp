// Điều phối Tab 1 (Tạo Mail mới, Nhập Mail khác bắt OTP, Giữ trạng thái khi thoát App trên iOS) & Khởi tạo
(() => {
  const $ = (id) => document.getElementById(id);

  let activeMailbox = null;
  let pollTimer = null;
  let isPollingBusy = false;
  let seenEmailIds = new Set();
  let lastDetectedOtp = "";
  let lastVerifyLink = "";
  let lastOtpSubject = "";
  let currentMessages = [];

  function persistWorkingState() {
    if (!activeMailbox) {
      AccountStorage.clearActiveSession();
      return;
    }
    AccountStorage.saveActiveSession({
      mailbox: activeMailbox,
      lastOtp: lastDetectedOtp,
      verifyLink: lastVerifyLink,
      otpSubject: lastOtpSubject,
      messages: currentMessages.slice(0, 10)
    });
  }

  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.remove("show"), 2300);
  }

  async function copyTextSync(text) {
    if (!text) return false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(String(text));
        return true;
      }
    } catch (_) {}
    const ta = document.createElement("textarea");
    ta.value = String(text);
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, ta.value.length);
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_) {}
    document.body.removeChild(ta);
    return ok;
  }

  function copyPromiseIosSafe(textPromise) {
    if (navigator.clipboard && window.ClipboardItem && navigator.clipboard.write) {
      const item = new ClipboardItem({
        "text/plain": textPromise.then((txt) => new Blob([String(txt || "")], { type: "text/plain" }))
      });
      return navigator.clipboard.write([item]).then(() => true).catch(async () => {
        const txt = await textPromise;
        return copyTextSync(txt);
      });
    }
    return textPromise.then((txt) => copyTextSync(txt));
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function switchTab(tabId) {
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === tabId));
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabId));
    AccountStorage.saveSettings({ lastTab: tabId });
    if (tabId === "tab-accounts") {
      AccountsUI.renderList();
      AccountsUI.pullCloudAndRefresh(false, showToast);
    }
  }

  async function refreshDomainOptions() {
    const rawUrl = $("inputMailUrl").value.trim() || "https://tinyhost.shop/";
    const sel = $("selectDomain");
    const prev = sel.value || AccountStorage.loadSettings().selectedDomain || "auto";
    sel.innerHTML = `<option value="auto">⚡ Tự chọn tên miền sạch Live (Chuẩn Muse)</option>`;
    const domains = await MailProviders.fetchAvailableDomains(rawUrl, true);
    domains.forEach((d) => {
      const opt = document.createElement("option");
      opt.value = d;
      opt.textContent = MailProviders.MUSE_CLEAN_DOMAINS.includes(d) ? `⭐ ${d}` : d;
      sel.appendChild(opt);
    });
    if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  }

  function syncTickButtonsState() {
    const saved = activeMailbox && AccountStorage.isAccountSaved(activeMailbox.email);
    ["btnTickSuccess", "btnBannerTickSuccess"].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.classList.toggle("saved", Boolean(saved));
      el.textContent = saved ? "✅ Đã Lưu Thành Công" : "✅ Thành Công (Lưu)";
    });
  }

  function updateActiveMailboxUi() {
    if (!activeMailbox) return;
    $("activeMailBox").style.display = "block";
    $("activeEmailText").textContent = activeMailbox.email;
    $("valFullName").textContent = [activeMailbox.lastName, activeMailbox.firstName].filter(Boolean).join(" ") || "---";
    $("valDob").textContent = activeMailbox.dob || "---";
    $("valPass").textContent = activeMailbox.password || "---";
    $("linkOpenWebInbox").href = activeMailbox.inboxWebUrl || `https://tinyhost.shop/${activeMailbox.email}`;
    syncTickButtonsState();
  }

  function markCurrentSuccess() {
    if (!activeMailbox) return;
    AccountStorage.upsertAccount({
      ...activeMailbox,
      otp: lastDetectedOtp && lastDetectedOtp !== "LINK" ? lastDetectedOtp : (activeMailbox.otp || ""),
      note: $("inputNote").value.trim() || activeMailbox.note || "Muse",
      regStatus: "success"
    });
    AccountsUI.updateCounterBadges();
    syncTickButtonsState();
    showToast(`✅ Đã thêm ${activeMailbox.email} vào Danh sách!`);
  }

  function markCurrentFailed() {
    if (!activeMailbox) return;
    const failedMail = activeMailbox.email;
    AccountStorage.deleteAccountByEmail(failedMail);
    stopPolling();
    activeMailbox = null;
    lastDetectedOtp = "";
    lastVerifyLink = "";
    lastOtpSubject = "";
    currentMessages = [];
    AccountStorage.clearActiveSession();
    $("activeMailBox").style.display = "none";
    $("otpBanner").style.display = "none";
    $("inboxList").innerHTML = "";
    $("pollDot").classList.add("dot-idle");
    $("pollStatusText").textContent = "Đã xóa mail thất bại. Bấm 'Tạo Mail Mới' để làm acc tiếp theo!";
    AccountsUI.updateCounterBadges();
    showToast(`🗑️ Đã tự xóa bỏ mail thất bại: ${failedMail}`);
  }

  function activateMailboxAndWatch(mb) {
    activeMailbox = mb;
    seenEmailIds = new Set();
    lastDetectedOtp = "";
    lastVerifyLink = "";
    lastOtpSubject = "";
    currentMessages = [];
    persistWorkingState();
    $("otpBanner").style.display = "none";
    $("inboxList").innerHTML = "";
    updateActiveMailboxUi();
    AccountsUI.updateCounterBadges();
    startPolling();
  }

  async function handleCreateMail() {
    OtpExtractor.unlockAudio();
    const btn = $("btnCreateMail");
    btn.disabled = true;
    btn.textContent = "⏳ Đang kiểm tra tên miền MX sạch...";

    const rawUrl = $("inputMailUrl").value.trim() || "https://tinyhost.shop/";
    const selectedDomain = $("selectDomain").value;
    const region = $("selectRegion").value;
    const customPassword = $("inputPassword").value.trim();
    const note = $("inputNote").value.trim() || "Muse";

    AccountStorage.saveSettings({ mailWebUrl: rawUrl, selectedDomain, region, defaultPassword: customPassword, defaultNote: note });

    let resolveClip;
    const clipPromise = new Promise((res) => { resolveClip = res; });
    const clipTask = copyPromiseIosSafe(clipPromise);

    try {
      const mb = await MailProviders.createMailbox({ rawUrl, selectedDomain, region, customPassword });
      mb.note = note;
      resolveClip(mb.email);
      await clipTask;
      activateMailboxAndWatch(mb);
      showToast(`✅ Đã tạo & Copy: ${mb.email}`);
    } catch (err) {
      resolveClip("");
      showToast(`⚠️ Lỗi tạo mail: ${err.message || err}`);
    } finally {
      btn.disabled = false;
      btn.textContent = "⚡ TẠO MAIL MỚI & TỰ COPY";
    }
  }

  // Nhập mail bất kỳ có sẵn (ngoài mail tool tự tạo) để tự động canh lấy OTP
  async function handleWatchCustomMail() {
    OtpExtractor.unlockAudio();
    const rawCustom = ($("inputCustomMail").value || "").trim();
    if (!rawCustom) {
      return showToast("⚠️ Anh hãy dán hoặc nhập địa chỉ mail cần lấy OTP!");
    }

    const parsed = MailProviders.parseInputUrl(rawCustom);
    let email = "";
    let provider = parsed.provider || "tinyhost";
    let baseOrigin = parsed.baseOrigin || "https://tinyhost.shop";

    if (parsed.fixedUser && parsed.fixedDomain) {
      email = `${parsed.fixedUser}@${parsed.fixedDomain}`;
    } else {
      const match = rawCustom.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
      if (!match) {
        return showToast("⚠️ Định dạng email chưa đúng (vd: ten@domain.com)!");
      }
      email = match[0].toLowerCase();
    }

    const [user, domain] = email.split("@");
    if (domain.includes("1secmail.")) {
      provider = "1secmail";
      baseOrigin = "https://www.1secmail.com";
    } else {
      const baseSetting = MailProviders.parseInputUrl($("inputMailUrl").value.trim());
      if (baseSetting.provider === "tinyhost") baseOrigin = baseSetting.baseOrigin;
    }

    // Nếu mail này đã có sẵn trong Danh sách Acc thì lấy lại mật khẩu/hồ sơ cũ của nó
    const existing = AccountStorage.loadAccounts().find((a) => a.email.toLowerCase() === email.toLowerCase());
    const region = $("selectRegion").value;
    const customPassword = $("inputPassword").value.trim();
    const fallbackProfile = await MailProviders.createMailbox({ rawUrl: email, region, customPassword });

    const mb = {
      ...fallbackProfile,
      ...(existing || {}),
      email,
      username: user,
      domain,
      provider,
      baseOrigin,
      password: existing?.password || customPassword || fallbackProfile.password,
      note: existing?.note || $("inputNote").value.trim() || "Muse",
      inboxWebUrl: provider === "1secmail"
        ? `https://www.1secmail.com/?login=${user}&domain=${domain}`
        : `${baseOrigin}/${domain}/${user}`
    };

    AccountStorage.saveSettings({ lastCustomMail: rawCustom });
    activateMailboxAndWatch(mb);
    await copyTextSync(email);
    showToast(`📡 Đang tự động canh OTP cho: ${email}`);
  }

  function startPolling() {
    stopPolling();
    $("pollDot").classList.remove("dot-idle");
    $("pollStatusText").textContent = `Đang tự động canh OTP cho ${activeMailbox?.email || ""}...`;
    pollOnce(true);
    pollTimer = setInterval(() => pollOnce(false), 2000);
  }

  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  async function pollOnce(isFirstLoad = false) {
    if (!activeMailbox || isPollingBusy) return;
    isPollingBusy = true;
    try {
      const msgs = await MailProviders.fetchMessages(activeMailbox);
      currentMessages = msgs;
      persistWorkingState();
      renderInboxMessages(msgs);
      const nowTime = new Date().toLocaleTimeString("vi-VN", { hour12: false });
      $("pollStatusText").textContent = `Đang canh OTP (${nowTime}) • ${msgs.length} thư`;

      for (const msg of msgs) {
        const isNew = !seenEmailIds.has(msg.id);
        seenEmailIds.add(msg.id);
        const { otp, verifyLink } = OtpExtractor.extractOtp(msg);

        if ((otp || verifyLink) && (isNew || (isFirstLoad && !lastDetectedOtp))) {
          if (otp && otp !== lastDetectedOtp) {
            lastDetectedOtp = otp;
            presentDetectedOtp(otp, verifyLink, msg, false);
            break;
          } else if (!otp && verifyLink) {
            presentDetectedOtp("LINK", verifyLink, msg, false);
            break;
          }
        }
      }
    } catch (_) {
      $("pollStatusText").textContent = "Đang thử kết nối lại hộp thư...";
    } finally {
      isPollingBusy = false;
    }
  }

  function presentDetectedOtp(otp, verifyLink, msg, silentRestore = false) {
    lastVerifyLink = verifyLink || "";
    lastOtpSubject = msg?.subject || "Thư xác thực mới";
    persistWorkingState();
    $("otpBanner").style.display = "block";
    $("otpBigValue").textContent = otp;
    $("otpMailSub").textContent = `${activeMailbox.email} • ${lastOtpSubject}`;

    const linkBtn = $("btnVerifyLink");
    if (verifyLink) {
      linkBtn.href = verifyLink;
      linkBtn.style.display = "inline-flex";
    } else {
      linkBtn.style.display = "none";
    }

    if (silentRestore) {
      syncTickButtonsState();
      return;
    }

    const cfg = AccountStorage.loadSettings();
    if (otp !== "LINK") {
      if (AccountStorage.isAccountSaved(activeMailbox.email)) {
        AccountStorage.upsertAccount({
          ...activeMailbox,
          otp,
          note: $("inputNote").value.trim() || activeMailbox.note || "Muse"
        });
        AccountsUI.updateCounterBadges();
      }
      syncTickButtonsState();
      OtpExtractor.fireAlertNotification(otp, activeMailbox.email, cfg.barkKey);
      showToast(`🔔 Đã bắt được OTP: ${otp} — Chạm để Copy!`);
    } else {
      OtpExtractor.playOtpChime();
      showToast("🔗 Đã nhận được Link xác thực!");
    }
  }

  function renderInboxMessages(msgs) {
    const box = $("inboxList");
    if (!msgs || msgs.length === 0) {
      box.innerHTML = `<div style="font-size:13px; color:#64748b; text-align:center; padding:12px 0;">Chưa có thư nào. Hãy gửi mã xác thực tới email trên...</div>`;
      return;
    }
    box.innerHTML = msgs.map((m, idx) => {
      const { otp } = OtpExtractor.extractOtp(m);
      return `
        <div class="msg-item" data-msg-idx="${idx}" style="cursor:pointer;">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <strong style="font-size:13px; color:#f1f5f9;">${escapeHtml(m.subject || "(Không tiêu đề)")}</strong>
            ${otp ? `<span class="tag-otp">OTP: ${escapeHtml(otp)}</span>` : ""}
          </div>
          <div style="font-size:11px; color:#94a3b8; margin-top:4px;">
            Từ: ${escapeHtml(m.sender || "Hệ thống")} • Chạm để xem toàn văn
          </div>
        </div>
      `;
    }).join("");

    box.querySelectorAll(".msg-item").forEach((el) => {
      el.addEventListener("click", () => {
        const m = currentMessages[Number(el.dataset.msgIdx)];
        if (!m) return;
        const cleanText = m.body || OtpExtractor.stripHtml(m.html_body || "");
        openModal(m.subject || "Nội dung Email", `
          <div style="font-size:12px; color:#94a3b8; margin-bottom:10px;">Từ: ${escapeHtml(m.sender)}<br/>Tới: ${escapeHtml(activeMailbox?.email)}</div>
          <div style="background:#0b1120; padding:12px; border-radius:12px; font-size:14px; line-height:1.55; white-space:pre-wrap; word-break:break-word;">${escapeHtml(cleanText)}</div>
        `);
      });
    });
  }

  function openModal(title, htmlContent) {
    $("modalTitle").textContent = title;
    $("modalBody").innerHTML = htmlContent;
    $("modalBackdrop").classList.add("open");
  }

  function closeModal() {
    $("modalBackdrop").classList.remove("open");
  }

  function checkUrlHashSync() {
    const h = window.location.hash || "";
    if (!h) return;
    if (h.startsWith("#sync_key=")) {
      try {
        const key = decodeURIComponent(h.slice("#sync_key=".length)).trim();
        CloudSync.saveSyncKey(key);
        AccountsUI.refreshSyncUi();
        AccountsUI.pullCloudAndRefresh(true, showToast);
        showToast("☁️ Đã ghép nối Đồng bộ iPhone <-> Máy tính!");
      } catch (err) {
        showToast(`⚠️ ${err.message || err}`);
      }
      history.replaceState(null, "", window.location.pathname + window.location.search);
      return;
    }
    if (h.startsWith("#sync_acc=")) {
      try {
        const payload = JSON.parse(decodeURIComponent(h.slice("#sync_acc=".length)));
        if (payload && payload.email) {
          AccountStorage.upsertAccount(payload);
          AccountsUI.updateCounterBadges();
          showToast(`✅ Đã đồng bộ Acc từ Scriptable: ${payload.email}`);
        }
      } catch (_) {}
      history.replaceState(null, "", window.location.pathname + window.location.search);
    }
  }

  function initEvents() {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    $("btnCreateMail").addEventListener("click", handleCreateMail);
    $("btnWatchCustomMail").addEventListener("click", handleWatchCustomMail);
    $("inputCustomMail").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleWatchCustomMail();
      }
    });
    $("inputCustomMail").addEventListener("input", (e) => {
      AccountStorage.saveSettings({ lastCustomMail: e.target.value.trim() });
    });

    $("btnReloadDomains").addEventListener("click", async () => {
      await refreshDomainOptions();
      showToast("✅ Đã làm mới danh sách tên miền sạch!");
    });
    $("inputMailUrl").addEventListener("change", refreshDomainOptions);

    $("btnCopyActiveMail").addEventListener("click", async () => {
      if (!activeMailbox) return;
      await copyTextSync(activeMailbox.email);
      showToast(`✅ Đã copy Mail: ${activeMailbox.email}`);
    });
    $("chipFullName").addEventListener("click", async () => {
      if (!activeMailbox) return;
      const name = [activeMailbox.lastName, activeMailbox.firstName].filter(Boolean).join(" ");
      await copyTextSync(name);
      showToast(`✅ Đã copy Họ Tên: ${name}`);
    });
    $("chipDob").addEventListener("click", async () => {
      if (!activeMailbox) return;
      await copyTextSync(activeMailbox.dob);
      showToast(`✅ Đã copy Ngày sinh: ${activeMailbox.dob}`);
    });
    $("chipPass").addEventListener("click", async () => {
      if (!activeMailbox) return;
      await copyTextSync(activeMailbox.password);
      showToast(`✅ Đã copy Mật khẩu!`);
    });

    const copyOtpHandler = async () => {
      if (!lastDetectedOtp || lastDetectedOtp === "LINK") return;
      await copyTextSync(lastDetectedOtp);
      showToast(`✅ Đã copy OTP: ${lastDetectedOtp}`);
    };
    $("otpBanner").addEventListener("click", copyOtpHandler);
    $("btnCopyOtpNow").addEventListener("click", (e) => {
      e.stopPropagation();
      copyOtpHandler();
    });

    $("btnTickSuccess").addEventListener("click", markCurrentSuccess);
    $("btnTickFail").addEventListener("click", markCurrentFailed);
    $("btnBannerTickSuccess").addEventListener("click", (e) => {
      e.stopPropagation();
      markCurrentSuccess();
    });
    $("btnBannerTickFail").addEventListener("click", (e) => {
      e.stopPropagation();
      markCurrentFailed();
    });

    $("btnRunBgScriptable").addEventListener("click", () => {
      if (!activeMailbox) return;
      ScriptableBridge.launchBackgroundWatcher(activeMailbox.email, activeMailbox.password);
    });

    $("btnCheckNow").addEventListener("click", () => {
      pollOnce(false);
      showToast("🔍 Đang quét hộp thư ngay...");
    });

    $("inputMailUrl").addEventListener("input", (e) => AccountStorage.saveSettings({ mailWebUrl: e.target.value.trim() }));
    $("selectDomain").addEventListener("change", (e) => AccountStorage.saveSettings({ selectedDomain: e.target.value }));
    $("selectRegion").addEventListener("change", (e) => AccountStorage.saveSettings({ region: e.target.value }));
    $("inputPassword").addEventListener("input", (e) => AccountStorage.saveSettings({ defaultPassword: e.target.value.trim() }));
    $("inputNote").addEventListener("input", (e) => {
      const val = e.target.value.trim();
      AccountStorage.saveSettings({ defaultNote: val });
      if (activeMailbox) {
        activeMailbox.note = val;
        persistWorkingState();
      }
    });

    window.addEventListener("pagehide", persistWorkingState);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") {
        if (activeMailbox) pollOnce(false);
        AccountsUI.pullCloudAndRefresh(false, showToast);
      }
    });
    window.addEventListener("focus", () => {
      if (activeMailbox) pollOnce(false);
      AccountsUI.pullCloudAndRefresh(false, showToast);
    });

    $("btnEnableWebNotif").addEventListener("click", async () => {
      OtpExtractor.unlockAudio();
      OtpExtractor.playOtpChime();
      if (!("Notification" in window)) {
        return showToast("ℹ️ Hãy bấm Chia sẻ -> Thêm vào MH chính trên Safari để bật đủ thông báo iOS!");
      }
      const perm = await Notification.requestPermission();
      showToast(perm === "granted" ? "🔔 Đã bật quyền Chuông & Thông báo!" : "⚠️ Hãy cấp quyền Thông báo trong Cài đặt iPhone.");
    });

    $("btnDownloadScriptable").addEventListener("click", () => {
      ScriptableBridge.downloadScriptableFile();
      showToast("📥 Đã tải MuseMail_AutoOTP.js — Chọn Mở bằng Scriptable!");
    });

    $("inputBarkKey").addEventListener("input", (e) => {
      AccountStorage.saveSettings({ barkKey: e.target.value.trim() });
    });

    $("btnCloseModal").addEventListener("click", closeModal);
    $("modalBackdrop").addEventListener("click", (e) => {
      if (e.target === $("modalBackdrop")) closeModal();
    });

    AccountsUI.bindEvents({
      copyTextSync,
      showToast,
      openModal,
      closeModal,
      switchTab,
      onRelistenAccount: async (acc) => {
        const [u, d] = acc.email.split("@");
        activateMailboxAndWatch({
          ...acc,
          username: u,
          domain: d,
          provider: acc.provider || "tinyhost",
          baseOrigin: acc.baseOrigin || "https://tinyhost.shop",
          inboxWebUrl: acc.inboxWebUrl || `https://tinyhost.shop/${d}/${u}`
        });
        switchTab("tab-create");
        await copyTextSync(acc.email);
        showToast(`🔄 Đang canh mã OTP mới cho ${acc.email}`);
      },
      onAccountDeleted: (deletedEmail) => {
        if (activeMailbox && activeMailbox.email.toLowerCase() === deletedEmail.toLowerCase()) {
          syncTickButtonsState();
        }
      }
    });
  }

  async function bootstrap() {
    const cfg = AccountStorage.loadSettings();
    $("inputMailUrl").value = cfg.mailWebUrl || "https://tinyhost.shop/";
    $("selectRegion").value = cfg.region || "jp";
    $("inputPassword").value = cfg.defaultPassword || "";
    $("inputNote").value = cfg.defaultNote || "Muse";
    $("inputCustomMail").value = cfg.lastCustomMail || "";
    $("selectExportFormat").value = cfg.exportFormat || "muse_full";
    $("inputBarkKey").value = cfg.barkKey || "";

    CloudSync.onStatusChange(({ state, message, time }) => {
      const line = $("syncStatusLine");
      if (!line) return;
      const icon = state === "ok" ? "🟢" : state === "syncing" ? "🔄" : state === "error" ? "🔴" : "⚪";
      line.textContent = `${icon} ${message}${state === "ok" ? ` • Lúc ${time}` : ""}`;
    });

    AccountsUI.refreshSyncUi();
    checkUrlHashSync();
    window.addEventListener("hashchange", checkUrlHashSync);
    AccountsUI.updateCounterBadges();
    initEvents();

    // Khôi phục nguyên vẹn phiên Mail & OTP đang làm dở khi thoát ra ngoài trên iPhone rồi vào lại
    const savedSession = AccountStorage.loadActiveSession();
    if (savedSession && savedSession.mailbox && savedSession.mailbox.email) {
      activeMailbox = savedSession.mailbox;
      currentMessages = Array.isArray(savedSession.messages) ? savedSession.messages : [];
      currentMessages.forEach((m) => { if (m && m.id) seenEmailIds.add(String(m.id)); });
      updateActiveMailboxUi();
      renderInboxMessages(currentMessages);
      if (savedSession.lastOtp) {
        lastDetectedOtp = savedSession.lastOtp;
        presentDetectedOtp(savedSession.lastOtp, savedSession.verifyLink, { subject: savedSession.otpSubject }, true);
      }
      startPolling();
    }

    if (cfg.lastTab && $(cfg.lastTab)) {
      switchTab(cfg.lastTab);
    }

    AccountsUI.pullCloudAndRefresh(false, showToast);
    setInterval(() => {
      if (document.visibilityState === "visible" && $("tab-accounts").classList.contains("active")) {
        AccountsUI.pullCloudAndRefresh(false, showToast);
      }
    }, 10000);
    await refreshDomainOptions();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  document.addEventListener("DOMContentLoaded", bootstrap);
})();
