// Quản lý giao diện Tab 2 (Danh Sách Acc, Xuất/Copy file) & Đồng bộ Đám mây iPhone <-> Máy tính
window.AccountsUI = (() => {
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function updateCounterBadges() {
    const count = AccountStorage.loadAccounts().length;
    $("headerAccCount").textContent = `${count} Acc`;
    $("accTotalLabel").textContent = String(count);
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

  async function pullCloudAndRefresh(noisy = false, showToastFn = () => {}) {
    if (!window.CloudSync || !CloudSync.getSyncConfig()) return;
    const res = await CloudSync.syncNow({ pushChanges: false });
    if (res) {
      updateCounterBadges();
      if ($("tab-accounts").classList.contains("active")) renderList();
      if (noisy) showToastFn(`☁️ Đã đồng bộ (${res.length} Acc)!`);
    }
  }

  let helpers = {
    copyTextSync: async () => false,
    showToast: () => {},
    openModal: () => {},
    closeModal: () => {},
    switchTab: () => {},
    onRelistenAccount: async () => {},
    onAccountDeleted: () => {}
  };

  function renderList() {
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
        await helpers.copyTextSync(AccountStorage.formatAccountLine(acc, fmt));
        helpers.showToast("✅ Đã copy thông tin Acc!");
      });
      card.querySelector(".act-copy-mail").addEventListener("click", async () => {
        await helpers.copyTextSync(acc.email);
        helpers.showToast(`✅ Đã copy: ${acc.email}`);
      });
      card.querySelector(".act-relisten").addEventListener("click", () => helpers.onRelistenAccount(acc));
      card.querySelector(".act-edit-note").addEventListener("click", () => {
        const val = prompt("Nhập Ghi chú hoặc Mã mời (Invite Code) Muse cho acc này:", acc.inviteCode || acc.note || "Muse");
        if (val !== null) {
          AccountStorage.upsertAccount({ email: acc.email, note: val.trim(), inviteCode: val.trim() });
          renderList();
          helpers.showToast("💾 Đã cập nhật ghi chú!");
        }
      });
      card.querySelector(".act-delete").addEventListener("click", () => {
        AccountStorage.deleteAccount(acc.id);
        renderList();
        helpers.onAccountDeleted(acc.email);
        helpers.showToast(`🗑️ Đã xóa ${acc.email}!`);
      });
    });
  }

  function bindEvents(injectedHelpers) {
    helpers = { ...helpers, ...injectedHelpers };

    $("inputSearchAcc").addEventListener("input", renderList);
    $("selectExportFormat").addEventListener("change", (e) => {
      AccountStorage.saveSettings({ exportFormat: e.target.value });
      renderList();
    });

    $("btnCopyAllAcc").addEventListener("click", async () => {
      const list = AccountStorage.loadAccounts();
      if (!list.length) return helpers.showToast("⚠️ Danh sách đang trống!");
      const text = AccountStorage.buildExportText(list, $("selectExportFormat").value);
      await helpers.copyTextSync(text);
      helpers.showToast(`✅ Đã Copy toàn bộ ${list.length} Acc!`);
    });

    $("btnShareIosAcc").addEventListener("click", async () => {
      const list = AccountStorage.loadAccounts();
      if (!list.length) return helpers.showToast("⚠️ Danh sách đang trống!");
      try {
        await AccountStorage.shareOnIos(list, $("selectExportFormat").value);
      } catch (_) {}
    });

    $("btnExportTxt").addEventListener("click", () => {
      const list = AccountStorage.loadAccounts();
      if (!list.length) return helpers.showToast("⚠️ Danh sách đang trống!");
      const text = AccountStorage.buildExportText(list, $("selectExportFormat").value);
      AccountStorage.downloadFile(text, `acc_muse_${new Date().toISOString().slice(0, 10)}.txt`);
      helpers.showToast("📥 Đã xuất file .TXT!");
    });

    $("btnExportCsv").addEventListener("click", () => {
      const list = AccountStorage.loadAccounts();
      if (!list.length) return helpers.showToast("⚠️ Danh sách đang trống!");
      const csv = AccountStorage.buildCsvContent(list);
      AccountStorage.downloadFile(csv, `acc_muse_${new Date().toISOString().slice(0, 10)}.csv`, "text/csv;charset=utf-8");
      helpers.showToast("📊 Đã xuất file Excel .CSV!");
    });

    $("btnOpenImportModal").addEventListener("click", () => {
      helpers.openModal("➕ Nhập Danh Sách Mail / Acc Có Sẵn", `
        <p style="font-size:13px; color:#94a3b8; margin-top:0;">Dán danh sách mỗi dòng 1 acc (<code>email</code> hoặc <code>email|pass|otp|ghi_chú</code>) để lưu và lấy lại OTP Muse trên iPhone:</p>
        <textarea id="taImportRaw" rows="6" placeholder="kenji.sato12@bbmailku.com|Muse@123!"></textarea>
        <button type="button" id="btnConfirmImport" class="btn btn-success" style="width:100%; margin-top:10px;">📥 Nhập Vào Danh Sách</button>
      `);
      $("btnConfirmImport").addEventListener("click", () => {
        const added = AccountStorage.importRawLines($("taImportRaw").value);
        helpers.closeModal();
        renderList();
        helpers.showToast(`✅ Đã nhập thêm ${added} tài khoản!`);
      });
    });

    $("btnClearAllAcc").addEventListener("click", () => {
      if (!AccountStorage.loadAccounts().length) return;
      if (confirm("Anh chắc chắn muốn xóa toàn bộ danh sách Acc đã lưu? (Nhớ Copy/Xuất file trước khi xóa)")) {
        AccountStorage.clearAllAccounts();
        renderList();
        helpers.showToast("🗑️ Đã xóa sạch danh sách.");
      }
    });

    $("headerSyncBadge").addEventListener("click", () => {
      helpers.switchTab("tab-accounts");
      if (!CloudSync.getSyncConfig()) $("syncSetupBox").style.display = "block";
    });
    $("btnToggleSyncBox").addEventListener("click", () => {
      const box = $("syncSetupBox");
      box.style.display = box.style.display === "none" ? "block" : "none";
    });
    $("btnSyncNow").addEventListener("click", () => pullCloudAndRefresh(true, helpers.showToast));
    $("btnSaveSyncKey").addEventListener("click", async () => {
      try {
        CloudSync.saveSyncKey($("inputSyncKey").value);
        refreshSyncUi();
        await pullCloudAndRefresh(true, helpers.showToast);
      } catch (err) {
        helpers.showToast(`⚠️ ${err.message || err}`);
      }
    });
    $("btnCopySyncKey").addEventListener("click", async () => {
      const cfg = CloudSync.getSyncConfig();
      if (!cfg) return;
      await helpers.copyTextSync(cfg.rawKey);
      helpers.showToast("📋 Đã copy Mã Khóa Đồng Bộ!");
    });
    $("btnDisconnectSync").addEventListener("click", () => {
      if (confirm("Ngắt kết nối đồng bộ đám mây trên thiết bị này? (Dữ liệu đã lưu trên máy vẫn giữ nguyên)")) {
        CloudSync.clearSyncKey();
        $("inputSyncKey").value = "";
        refreshSyncUi();
      }
    });
  }

  return {
    updateCounterBadges,
    refreshSyncUi,
    pullCloudAndRefresh,
    renderList,
    bindEvents
  };
})();
