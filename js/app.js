// Điều phối giao diện chính: Tạo Mail Hide 1 chạm, quét OTP tự động, lưu & xuất danh sách Acc Muse trên iPhone
(() => {
  const $ = (id) => document.getElementById(id);

  let activeMailbox = null;
  let pollTimer = null;
  let isPollingBusy = false;
  let seenEmailIds = new Set();
  let lastDetectedOtp = "";
  let currentMessages = [];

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

  // Giữ quyền Clipboard trên iOS Safari ngay cả khi chờ API tạo mail bất đồng bộ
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
    if (tabId === "tab-accounts") {
      renderAccountsList();
      pullCloudAndRefresh(false);
    }
  }

  async function pullCloudAndRefresh(noisy = false) {
    if (!window.CloudSync || !CloudSync.getSyncConfig()) return;
    const res = await CloudSync.syncNow({ pushChanges: false });
    if (res) {
      updateCounterBadges();
      if ($("tab-accounts").classList.contains("active")) renderAccountsList();
      if (noisy) showToast(`☁️ Đã đồng bộ (${res.length} Acc)!`);
    }
  }

  function refreshSyncUi() {
    const cfg = window.CloudSync?.getSyncConfig();
    const badge = $("headerSyncBadge");
    if (cfg) {
      $("syncSetupBox").style.display = "none";
      $("syncExtraActions").style.display = "flex";
      $("inputSyncKey").value = cfg.rawKey;
      badge.textContent = "☁️ Đã nối";
      badge.style.background = "rgba(16,185,129,0.18)";
      badge.style.color = "#6ee7b7";
      badge.style.borderColor = "rgba(16,185,129,0.4)";
    } else {
      $("syncSetupBox").style.display = "block";
      $("syncExtraActions").style.display = "none";
      badge.textContent = "☁️ Ghép máy";
      badge.style.background = "rgba(148,163,184,0.14)";
      badge.style.color = "#cbd5e1";
      badge.style.borderColor = "rgba(148,163,184,0.28)";
    }
  }

  async function refreshDomainOptions() {
    const rawUrl = $("inputMailUrl").value.trim() || "https://tinyhost.shop/";
    const sel = $("selectDomain");
    const prev = sel.value;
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
    $("valFullName").textContent = `${activeMailbox.lastName} ${activeMailbox.firstName}`;
    $("valDob").textContent = activeMailbox.dob;
    $("valPass").textContent = activeMailbox.password;
    $("linkOpenWebInbox").href = activeMailbox.inboxWebUrl;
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
    updateCounterBadges();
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
    currentMessages = [];
    $("activeMailBox").style.display = "none";
    $("otpBanner").style.display = "none";
    $("inboxList").innerHTML = "";
    $("pollDot").classList.add("dot-idle");
    $("pollStatusText").textContent = "Đã xóa mail thất bại. Bấm 'Tạo Mail Mới' để làm acc tiếp theo!";
    updateCounterBadges();
    showToast(`🗑️ Đã tự xóa bỏ mail thất bại: ${failedMail}`);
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
      activeMailbox = mb;
      seenEmailIds = new Set();
      lastDetectedOtp = "";
      currentMessages = [];
      $("otpBanner").style.display = "none";
      $("inboxList").innerHTML = "";

      resolveClip(mb.email);
      await clipTask;

      updateActiveMailboxUi();
      updateCounterBadges();
      startPolling();
      showToast(`✅ Đã tạo & Copy: ${mb.email}`);
    } catch (err) {
      resolveClip("");
      showToast(`⚠️ Lỗi tạo mail: ${err.message || err}`);
    } finally {
      btn.disabled = false;
      btn.textContent = "⚡ TẠO MAIL MỚI & TỰ COPY";
    }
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
            presentDetectedOtp(otp, verifyLink, msg);
            break;
          } else if (!otp && verifyLink) {
            presentDetectedOtp("LINK", verifyLink, msg);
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

  function presentDetectedOtp(otp, verifyLink, msg) {
    $("otpBanner").style.display = "block";
    $("otpBigValue").textContent = otp;
    $("otpMailSub").textContent = `${activeMailbox.email} • ${msg.subject || "Thư xác thực mới"}`;

    const linkBtn = $("btnVerifyLink");
    if (verifyLink) {
      linkBtn.href = verifyLink;
      linkBtn.style.display = "inline-flex";
    } else {
      linkBtn.style.display = "none";
    }

    const cfg = AccountStorage.loadSettings();
    if (otp !== "LINK") {
      if (AccountStorage.isAccountSaved(activeMailbox.email)) {
        AccountStorage.upsertAccount({
          ...activeMailbox,
          otp,
          note: $("inputNote").value.trim() || activeMailbox.note || "Muse"
        });
        updateCounterBadges();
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
      box.innerHTML = `<div style="font-size:13px; color:#64748b; text-align:center; padding:12px 0;">Chưa có thư nào. Hãy dán mail bên Muse và bấm gửi mã...</div>`;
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

  function updateCounterBadges() {
    const count = AccountStorage.loadAccounts().length;
    $("headerAccCount").textContent = `${count} Acc`;
    $("accTotalLabel").textContent = String(count);
  }

  function renderAccountsList() {
    updateCounterBadges();
    const query = ($("inputSearchAcc").value || "").trim().toLowerCase();
    const all = AccountStorage.loadAccounts();
    const list = query
      ? all.filter((a) => [a.email, a.otp, a.note, a.inviteCode, a.firstName, a.lastName].join(" ").toLowerCase().includes(query))
      : all;

    const container = $("accountsContainer");
    if (list.length === 0) {
      container.innerHTML = `<div style="text-align:center; color:#64748b; padding:20px 0; font-size:14px;">Chưa có tài khoản nào trong danh sách.</div>`;
      return;
    }

    const fmt = $("selectExportFormat").value;
    container.innerHTML = list.map((acc) => `
      <div class="acc-item" data-id="${escapeHtml(acc.id)}">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:8px;">
          <div class="acc-email">✅ ${escapeHtml(acc.email)}</div>
          ${acc.otp ? `<span class="tag-otp">OTP: ${escapeHtml(acc.otp)}</span>` : `<span class="tag-otp">Thành công</span>`}
        </div>
        <div class="acc-meta">
          <span>🔑 Pass: <strong>${escapeHtml(acc.password || "-")}</strong></span>
          ${acc.lastName || acc.firstName ? `<span>👤 ${escapeHtml(acc.lastName)} ${escapeHtml(acc.firstName)} (${escapeHtml(acc.dob)})</span>` : ""}
          <span>🏷️ ${escapeHtml(acc.inviteCode || acc.note || "Muse")}</span>
          <span>🕒 ${escapeHtml(AccountStorage.formatDateShort(acc.createdAt))}</span>
        </div>
        <div class="acc-actions">
          <button type="button" class="btn btn-success btn-sm act-copy-line">📋 Copy dòng</button>
          <button type="button" class="btn btn-secondary btn-sm act-copy-mail">📧 Copy Mail</button>
          <button type="button" class="btn btn-secondary btn-sm act-relisten">🔄 Lấy lại OTP</button>
          <button type="button" class="btn btn-secondary btn-sm act-edit-note">✏️ Ghi chú/Mã mời</button>
          <button type="button" class="btn btn-danger btn-sm act-delete">❌ Thất bại (Xóa)</button>
        </div>
      </div>
    `).join("");

    container.querySelectorAll(".acc-item").forEach((card) => {
      const acc = all.find((a) => a.id === card.dataset.id);
      if (!acc) return;

      card.querySelector(".act-copy-line").addEventListener("click", async () => {
        await copyTextSync(AccountStorage.formatAccountLine(acc, fmt));
        showToast("✅ Đã copy thông tin Acc!");
      });
      card.querySelector(".act-copy-mail").addEventListener("click", async () => {
        await copyTextSync(acc.email);
        showToast(`✅ Đã copy: ${acc.email}`);
      });
      card.querySelector(".act-relisten").addEventListener("click", async () => {
        const [u, d] = acc.email.split("@");
        activeMailbox = {
          ...acc,
          username: u,
          domain: d,
          provider: acc.provider || "tinyhost",
          baseOrigin: acc.baseOrigin || "https://tinyhost.shop",
          inboxWebUrl: acc.inboxWebUrl || `https://tinyhost.shop/${d}/${u}`
        };
        seenEmailIds = new Set();
        lastDetectedOtp = "";
        $("otpBanner").style.display = "none";
        updateActiveMailboxUi();
        switchTab("tab-create");
        startPolling();
        await copyTextSync(acc.email);
        showToast(`🔄 Đang canh mã OTP mới cho ${acc.email}`);
      });
      card.querySelector(".act-edit-note").addEventListener("click", () => {
        const val = prompt("Nhập Ghi chú hoặc Mã mời (Invite Code) Muse cho acc này:", acc.inviteCode || acc.note || "Muse");
        if (val !== null) {
          AccountStorage.upsertAccount({ email: acc.email, note: val.trim(), inviteCode: val.trim() });
          renderAccountsList();
          showToast("💾 Đã cập nhật ghi chú!");
        }
      });
      card.querySelector(".act-delete").addEventListener("click", () => {
        AccountStorage.deleteAccount(acc.id);
        renderAccountsList();
        if (activeMailbox && activeMailbox.email.toLowerCase() === acc.email.toLowerCase()) {
          syncTickButtonsState();
        }
        showToast(`🗑️ Đã xóa ${acc.email}!`);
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
        refreshSyncUi();
        pullCloudAndRefresh(true);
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
          updateCounterBadges();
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
      const name = `${activeMailbox.lastName} ${activeMailbox.firstName}`;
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

    // Khi anh Duy vuốt từ trang Muse quay lại App -> Quét OTP tức thì trong 0.1s!
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && activeMailbox) {
        pollOnce(false);
      }
    });
    window.addEventListener("focus", () => {
      if (activeMailbox) pollOnce(false);
    });

    // Sự kiện Tab Danh Sách Acc
    $("inputSearchAcc").addEventListener("input", renderAccountsList);
    $("selectExportFormat").addEventListener("change", (e) => {
      AccountStorage.saveSettings({ exportFormat: e.target.value });
      renderAccountsList();
    });

    $("btnCopyAllAcc").addEventListener("click", async () => {
      const list = AccountStorage.loadAccounts();
      if (!list.length) return showToast("⚠️ Danh sách đang trống!");
      const text = AccountStorage.buildExportText(list, $("selectExportFormat").value);
      await copyTextSync(text);
      showToast(`✅ Đã Copy toàn bộ ${list.length} Acc!`);
    });

    $("btnShareIosAcc").addEventListener("click", async () => {
      const list = AccountStorage.loadAccounts();
      if (!list.length) return showToast("⚠️ Danh sách đang trống!");
      try {
        await AccountStorage.shareOnIos(list, $("selectExportFormat").value);
      } catch (_) {}
    });

    $("btnExportTxt").addEventListener("click", () => {
      const list = AccountStorage.loadAccounts();
      if (!list.length) return showToast("⚠️ Danh sách đang trống!");
      const text = AccountStorage.buildExportText(list, $("selectExportFormat").value);
      AccountStorage.downloadFile(text, `acc_muse_${new Date().toISOString().slice(0, 10)}.txt`);
      showToast("📥 Đã xuất file .TXT!");
    });

    $("btnExportCsv").addEventListener("click", () => {
      const list = AccountStorage.loadAccounts();
      if (!list.length) return showToast("⚠️ Danh sách đang trống!");
      const csv = AccountStorage.buildCsvContent(list);
      AccountStorage.downloadFile(csv, `acc_muse_${new Date().toISOString().slice(0, 10)}.csv`, "text/csv;charset=utf-8");
      showToast("📊 Đã xuất file Excel .CSV!");
    });

    $("btnOpenImportModal").addEventListener("click", () => {
      openModal("➕ Nhập Danh Sách Mail / Acc Có Sẵn", `
        <p style="font-size:13px; color:#94a3b8; margin-top:0;">Dán danh sách mỗi dòng 1 acc (<code>email</code> hoặc <code>email|pass|otp|ghi_chú</code>) để lưu và lấy lại OTP Muse trên iPhone:</p>
        <textarea id="taImportRaw" rows="6" placeholder="kenji.sato12@bbmailku.com|Muse@123!"></textarea>
        <button type="button" id="btnConfirmImport" class="btn btn-success" style="width:100%; margin-top:10px;">📥 Nhập Vào Danh Sách</button>
      `);
      $("btnConfirmImport").addEventListener("click", () => {
        const added = AccountStorage.importRawLines($("taImportRaw").value);
        closeModal();
        renderAccountsList();
        showToast(`✅ Đã nhập thêm ${added} tài khoản!`);
      });
    });

    $("btnClearAllAcc").addEventListener("click", () => {
      if (!AccountStorage.loadAccounts().length) return;
      if (confirm("Anh chắc chắn muốn xóa toàn bộ danh sách Acc đã lưu trên máy này? (Nhớ Copy/Xuất file trước khi xóa)")) {
        AccountStorage.clearAllAccounts();
        renderAccountsList();
        showToast("🗑️ Đã xóa sạch danh sách.");
      }
    });

    // Sự kiện Tab Cài Đặt iOS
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

    $("inputBarkKey").addEventListener("change", (e) => {
      AccountStorage.saveSettings({ barkKey: e.target.value.trim() });
      showToast("💾 Đã lưu Bark Key!");
    });

    $("btnCloseModal").addEventListener("click", closeModal);
    $("modalBackdrop").addEventListener("click", (e) => {
      if (e.target === $("modalBackdrop")) closeModal();
    });

    // Sự kiện Đồng bộ Đám mây iPhone <-> Máy tính
    $("headerSyncBadge").addEventListener("click", () => {
      switchTab("tab-accounts");
      if (!CloudSync.getSyncConfig()) $("syncSetupBox").style.display = "block";
    });
    $("btnToggleSyncBox").addEventListener("click", () => {
      const box = $("syncSetupBox");
      box.style.display = box.style.display === "none" ? "block" : "none";
    });
    $("btnSyncNow").addEventListener("click", () => pullCloudAndRefresh(true));
    $("btnSaveSyncKey").addEventListener("click", async () => {
      try {
        CloudSync.saveSyncKey($("inputSyncKey").value);
        refreshSyncUi();
        await pullCloudAndRefresh(true);
      } catch (err) {
        showToast(`⚠️ ${err.message || err}`);
      }
    });
    $("btnCopySyncKey").addEventListener("click", async () => {
      const cfg = CloudSync.getSyncConfig();
      if (!cfg) return;
      await copyTextSync(cfg.rawKey);
      showToast("📋 Đã copy Mã Khóa Đồng Bộ!");
    });
    $("btnDisconnectSync").addEventListener("click", () => {
      if (confirm("Ngắt kết nối đồng bộ đám mây trên thiết bị này? (Dữ liệu đã lưu trên máy vẫn giữ nguyên)")) {
        CloudSync.clearSyncKey();
        $("inputSyncKey").value = "";
        refreshSyncUi();
      }
    });

    window.addEventListener("focus", () => pullCloudAndRefresh(false));
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") pullCloudAndRefresh(false);
    });
  }

  async function bootstrap() {
    const cfg = AccountStorage.loadSettings();
    $("inputMailUrl").value = cfg.mailWebUrl || "https://tinyhost.shop/";
    $("selectRegion").value = cfg.region || "jp";
    $("inputPassword").value = cfg.defaultPassword || "";
    $("inputNote").value = cfg.defaultNote || "Muse";
    $("selectExportFormat").value = cfg.exportFormat || "muse_full";
    $("inputBarkKey").value = cfg.barkKey || "";

    CloudSync.onStatusChange(({ state, message, time }) => {
      const line = $("syncStatusLine");
      if (!line) return;
      const icon = state === "ok" ? "🟢" : state === "syncing" ? "🔄" : state === "error" ? "🔴" : "⚪";
      line.textContent = `${icon} ${message}${state === "ok" ? ` • Lúc ${time}` : ""}`;
    });

    refreshSyncUi();
    checkUrlHashSync();
    window.addEventListener("hashchange", checkUrlHashSync);
    updateCounterBadges();
    initEvents();
    pullCloudAndRefresh(false);
    setInterval(() => {
      if (document.visibilityState === "visible" && $("tab-accounts").classList.contains("active")) {
        pullCloudAndRefresh(false);
      }
    }, 10000);
    await refreshDomainOptions();

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  document.addEventListener("DOMContentLoaded", bootstrap);
})();
