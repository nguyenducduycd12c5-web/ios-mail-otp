// Quản lý lưu trữ bền vững Danh sách Tài khoản đã tạo & Xuất file / Copy hàng loạt trên iOS
window.AccountStorage = (() => {
  const ACC_KEY = "muse_ios_accounts_v1";
  const CFG_KEY = "muse_ios_settings_v1";
  const SESSION_KEY = "muse_ios_active_session_v1";

  const DEFAULT_SETTINGS = {
    mailWebUrl: "https://tinyhost.shop/",
    selectedDomain: "auto",
    region: "jp",
    defaultPassword: "",
    defaultNote: "Muse",
    autoSaveOnOtp: true,
    exportFormat: "muse_full",
    barkKey: ""
  };

  function loadSettings() {
    try {
      const raw = localStorage.getItem(CFG_KEY);
      return raw ? { ...DEFAULT_SETTINGS, ...JSON.parse(raw) } : { ...DEFAULT_SETTINGS };
    } catch (_) {
      return { ...DEFAULT_SETTINGS };
    }
  }

  function saveSettings(partial) {
    const merged = { ...loadSettings(), ...partial };
    localStorage.setItem(CFG_KEY, JSON.stringify(merged));
    return merged;
  }

  function saveActiveSession(sessionObj) {
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify({ ...sessionObj, savedAt: Date.now() }));
    } catch (_) {}
  }

  function loadActiveSession() {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function clearActiveSession() {
    try {
      localStorage.removeItem(SESSION_KEY);
    } catch (_) {}
  }

  function loadAccounts() {
    try {
      const raw = localStorage.getItem(ACC_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (_) {
      return [];
    }
  }

  function replaceAccountsRaw(list) {
    localStorage.setItem(ACC_KEY, JSON.stringify(Array.isArray(list) ? list : []));
    return list;
  }

  function saveAccounts(list, triggerCloud = true) {
    localStorage.setItem(ACC_KEY, JSON.stringify(list));
    if (triggerCloud && window.CloudSync) {
      window.CloudSync.syncNow({ pushChanges: true }).catch(() => {});
    }
    return list;
  }

  function upsertAccount(accData) {
    if (!accData || !accData.email) return loadAccounts();
    const list = loadAccounts();
    const emailLower = accData.email.trim().toLowerCase();
    const idx = list.findIndex((item) => item.email.toLowerCase() === emailLower);
    const nowIso = new Date().toISOString();

    if (idx >= 0) {
      list[idx] = {
        ...list[idx],
        ...Object.fromEntries(Object.entries(accData).filter(([_, v]) => v !== undefined && v !== "")),
        updatedAt: nowIso
      };
    } else {
      list.unshift({
        id: `acc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        email: accData.email.trim(),
        password: accData.password || "",
        otp: accData.otp || "",
        firstName: accData.firstName || "",
        lastName: accData.lastName || "",
        dob: accData.dob || "",
        note: accData.note || "Muse",
        inviteCode: accData.inviteCode || "",
        provider: accData.provider || "tinyhost",
        baseOrigin: accData.baseOrigin || "https://tinyhost.shop",
        inboxWebUrl: accData.inboxWebUrl || `https://tinyhost.shop/${accData.email.trim()}`,
        createdAt: nowIso,
        updatedAt: nowIso
      });
    }
    return saveAccounts(list);
  }

  function isAccountSaved(email) {
    if (!email) return false;
    const lower = email.trim().toLowerCase();
    return loadAccounts().some((a) => a.email.toLowerCase() === lower);
  }

  function deleteAccountByEmail(email) {
    if (!email) return loadAccounts();
    const lower = email.trim().toLowerCase();
    window.CloudSync?.recordDeletedEmail(lower);
    const filtered = loadAccounts().filter((a) => a.email.toLowerCase() !== lower);
    return saveAccounts(filtered);
  }

  function deleteAccount(id) {
    const all = loadAccounts();
    const target = all.find((a) => a.id === id);
    if (target?.email) window.CloudSync?.recordDeletedEmail(target.email);
    const filtered = all.filter((a) => a.id !== id);
    return saveAccounts(filtered);
  }

  function clearAllAccounts() {
    window.CloudSync?.recordClearAll(loadAccounts());
    return saveAccounts([]);
  }

  function formatDateShort(iso) {
    if (!iso) return "";
    try {
      const d = new Date(iso);
      const pad = (n) => String(n).padStart(2, "0");
      return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch (_) {
      return iso;
    }
  }

  function formatAccountLine(acc, format = "muse_full") {
    const fullName = [acc.lastName, acc.firstName].filter(Boolean).join(" ");
    switch (format) {
      case "email_only":
        return acc.email;
      case "email_pass":
        return `${acc.email}|${acc.password || ""}`;
      case "email_pass_otp":
        return `${acc.email}|${acc.password || ""}|${acc.otp || ""}`;
      case "muse_full":
      default:
        return [
          acc.email,
          acc.password || "",
          acc.otp || "",
          fullName,
          acc.dob || "",
          acc.inviteCode || acc.note || "Muse",
          acc.inboxWebUrl || ""
        ].join("|");
    }
  }

  function buildExportText(accounts, format = "muse_full") {
    return accounts.map((a) => formatAccountLine(a, format)).join("\n");
  }

  function buildCsvContent(accounts) {
    const headers = ["Email", "Password", "OTP", "LastName", "FirstName", "DOB", "Note_InviteCode", "InboxURL", "CreatedAt"];
    const esc = (val) => `"${String(val ?? "").replace(/"/g, '""')}"`;
    const rows = accounts.map((a) => [
      a.email,
      a.password,
      a.otp,
      a.lastName,
      a.firstName,
      a.dob,
      a.inviteCode || a.note,
      a.inboxWebUrl,
      formatDateShort(a.createdAt)
    ].map(esc).join(","));
    // Thêm UTF-8 BOM để mở Excel trên iPhone/Windows không lỗi font tiếng Việt
    return "\uFEFF" + [headers.join(","), ...rows].join("\r\n");
  }

  function downloadFile(content, filename, mimeType = "text/plain;charset=utf-8") {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 600);
  }

  async function shareOnIos(accounts, format = "muse_full") {
    const text = buildExportText(accounts, format);
    const stamp = new Date().toISOString().slice(0, 10);
    const filename = `acc_muse_${stamp}.txt`;
    const file = new File([text], filename, { type: "text/plain" });

    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        title: `Danh sách ${accounts.length} Acc Muse`,
        text,
        files: [file]
      });
      return true;
    }
    if (navigator.share) {
      await navigator.share({
        title: `Danh sách ${accounts.length} Acc Muse`,
        text
      });
      return true;
    }
    downloadFile(text, filename);
    return false;
  }

  function importRawLines(rawText) {
    const lines = String(rawText || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    let added = 0;
    for (const line of lines) {
      const emailMatch = line.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
      if (!emailMatch) continue;
      const email = emailMatch[0].toLowerCase();
      const parts = line.split("|").map((p) => p.trim());
      const password = parts.length >= 2 && !parts[1].includes("@") ? parts[1] : "";
      const otp = parts.length >= 3 && /^\d{4,8}$/.test(parts[2]) ? parts[2] : "";
      const note = parts.length >= 4 ? parts.slice(3).join(" | ") : "Muse (Nhập)";
      upsertAccount({ email, password, otp, note });
      added++;
    }
    return added;
  }

  return {
    loadSettings,
    saveSettings,
    saveActiveSession,
    loadActiveSession,
    clearActiveSession,
    loadAccounts,
    replaceAccountsRaw,
    isAccountSaved,
    upsertAccount,
    deleteAccountByEmail,
    deleteAccount,
    clearAllAccounts,
    formatDateShort,
    formatAccountLine,
    buildExportText,
    buildCsvContent,
    downloadFile,
    shareOnIos,
    importRawLines
  };
})();
