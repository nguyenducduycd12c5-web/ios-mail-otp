// Đồng bộ Đám mây 2 chiều (iPhone <-> Máy tính) qua GitHub Secret Gist + Mã hóa AES-256-GCM
window.CloudSync = (() => {
  const SYNC_CFG_KEY = "muse_ios_cloud_sync_v1";
  const TOMBSTONE_KEY = "muse_ios_deleted_map_v1";
  const GIST_FILENAME = "muse_vault_encrypted.json";

  let syncInFlight = false;
  let statusCallback = null;

  function onStatusChange(cb) {
    statusCallback = cb;
  }

  function emitStatus(state, message) {
    if (typeof statusCallback === "function") {
      statusCallback({ state, message, time: new Date().toLocaleTimeString("vi-VN", { hour12: false }) });
    }
  }

  // Mã khóa đồng bộ có dạng base64url của chuỗi "gistId:githubToken"
  function encodeSyncKey(gistId, token) {
    const raw = `${gistId.trim()}:${token.trim()}`;
    return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function decodeSyncKey(syncKey) {
    if (!syncKey) return null;
    const trimmed = syncKey.trim();
    // Hỗ trợ nhập trực tiếp "gistId:token" hoặc chuỗi mã hóa Base64URL
    if (trimmed.includes(":") && trimmed.length > 25) {
      const idx = trimmed.indexOf(":");
      const gistId = trimmed.slice(0, idx).trim();
      const token = trimmed.slice(idx + 1).trim();
      if (gistId && token) return { gistId, token, rawKey: encodeSyncKey(gistId, token) };
    }
    try {
      let b64 = trimmed.replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      const decoded = atob(b64);
      const idx = decoded.indexOf(":");
      if (idx < 5) return null;
      const gistId = decoded.slice(0, idx).trim();
      const token = decoded.slice(idx + 1).trim();
      if (!gistId || !token) return null;
      return { gistId, token, rawKey: trimmed };
    } catch (_) {
      return null;
    }
  }

  function getSyncConfig() {
    try {
      const raw = localStorage.getItem(SYNC_CFG_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return decodeSyncKey(parsed.syncKey);
    } catch (_) {
      return null;
    }
  }

  function saveSyncKey(syncKey) {
    const parsed = decodeSyncKey(syncKey);
    if (!parsed) throw new Error("Mã khóa đồng bộ không hợp lệ!");
    localStorage.setItem(SYNC_CFG_KEY, JSON.stringify({ syncKey: parsed.rawKey, savedAt: new Date().toISOString() }));
    return parsed;
  }

  function clearSyncKey() {
    localStorage.removeItem(SYNC_CFG_KEY);
    emitStatus("off", "Chưa bật đồng bộ");
  }

  function loadTombstones() {
    try {
      const raw = localStorage.getItem(TOMBSTONE_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (_) {
      return {};
    }
  }

  function saveTombstones(map) {
    // Chỉ giữ tối đa 500 bản ghi xóa gần nhất để bộ nhớ luôn nhẹ
    const entries = Object.entries(map)
      .sort((a, b) => String(b[1]).localeCompare(String(a[1])))
      .slice(0, 500);
    const trimmed = Object.fromEntries(entries);
    localStorage.setItem(TOMBSTONE_KEY, JSON.stringify(trimmed));
    return trimmed;
  }

  function recordDeletedEmail(email) {
    if (!email) return;
    const map = loadTombstones();
    map[email.trim().toLowerCase()] = new Date().toISOString();
    saveTombstones(map);
  }

  function recordClearAll(accounts) {
    const map = loadTombstones();
    const now = new Date().toISOString();
    (accounts || []).forEach((a) => {
      if (a && a.email) map[a.email.trim().toLowerCase()] = now;
    });
    saveTombstones(map);
  }

  // Mã hóa AES-256-GCM bằng Web Crypto API để dữ liệu trên Gist luôn được bọc kín
  async function deriveAesKey(secretSeed) {
    const enc = new TextEncoder();
    const hash = await crypto.subtle.digest("SHA-256", enc.encode(`muse-vault-v1:${secretSeed}`));
    return crypto.subtle.importKey("raw", hash, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  }

  async function encryptPayload(obj, secretSeed) {
    const key = await deriveAesKey(secretSeed);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(JSON.stringify(obj));
    const cipherBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
    const toB64 = (u8) => btoa(String.fromCharCode(...u8));
    return JSON.stringify({
      v: 1,
      alg: "AES-256-GCM",
      iv: toB64(iv),
      ct: toB64(new Uint8Array(cipherBuf)),
      updatedAt: new Date().toISOString()
    });
  }

  async function decryptPayload(rawText, secretSeed) {
    if (!rawText) return { accounts: [], tombstones: {} };
    const wrapper = JSON.parse(rawText);
    if (!wrapper || !wrapper.ct || !wrapper.iv) {
      // Tương thích trường hợp Gist mới khởi tạo rỗng
      return { accounts: Array.isArray(wrapper.accounts) ? wrapper.accounts : [], tombstones: wrapper.tombstones || {} };
    }
    const key = await deriveAesKey(secretSeed);
    const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64(wrapper.iv) },
      key,
      fromB64(wrapper.ct)
    );
    const decoded = JSON.parse(new TextDecoder().decode(plainBuf));
    return {
      accounts: Array.isArray(decoded.accounts) ? decoded.accounts : [],
      tombstones: decoded.tombstones || {}
    };
  }

  function mergeStates(localAccounts, localTombstones, remoteAccounts, remoteTombstones) {
    const mergedTombstones = { ...remoteTombstones };
    for (const [email, ts] of Object.entries(localTombstones)) {
      if (!mergedTombstones[email] || ts > mergedTombstones[email]) {
        mergedTombstones[email] = ts;
      }
    }

    const byEmail = new Map();
    const consider = (acc) => {
      if (!acc || !acc.email) return;
      const key = acc.email.trim().toLowerCase();
      const delTs = mergedTombstones[key];
      const accTs = acc.updatedAt || acc.createdAt || "";
      if (delTs && (!accTs || delTs >= accTs)) {
        return; // Đã bị bấm Xóa / Thất bại trên 1 trong 2 máy
      }
      const existing = byEmail.get(key);
      if (!existing) {
        byEmail.set(key, acc);
      } else {
        const exTs = existing.updatedAt || existing.createdAt || "";
        if (accTs > exTs) {
          byEmail.set(key, { ...existing, ...acc });
        } else {
          byEmail.set(key, { ...acc, ...existing, otp: existing.otp || acc.otp });
        }
      }
    };

    (remoteAccounts || []).forEach(consider);
    (localAccounts || []).forEach(consider);

    const mergedAccounts = [...byEmail.values()].sort((a, b) =>
      String(b.createdAt || "").localeCompare(String(a.createdAt || ""))
    );

    return { accounts: mergedAccounts, tombstones: mergedTombstones };
  }

  async function syncNow({ pushChanges = false } = {}) {
    const cfg = getSyncConfig();
    if (!cfg) {
      emitStatus("off", "Chưa bật đồng bộ");
      return null;
    }
    if (syncInFlight) return null;
    syncInFlight = true;
    emitStatus("syncing", "Đang đồng bộ...");

    const headers = {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${cfg.token}`
    };

    try {
      const getRes = await fetch(`https://api.github.com/gists/${encodeURIComponent(cfg.gistId)}?_t=${Date.now()}`, {
        method: "GET",
        headers,
        cache: "no-store"
      });
      if (!getRes.ok) throw new Error(`Lỗi kết nối kho đồng bộ (${getRes.status})`);
      const gist = await getRes.json();
      const fileObj = gist.files && gist.files[GIST_FILENAME];
      const remoteState = fileObj && fileObj.content
        ? await decryptPayload(fileObj.content, cfg.gistId)
        : { accounts: [], tombstones: {} };

      const localAccounts = window.AccountStorage.loadAccounts();
      const localTombstones = loadTombstones();

      const merged = mergeStates(
        localAccounts,
        localTombstones,
        remoteState.accounts,
        remoteState.tombstones
      );

      window.AccountStorage.replaceAccountsRaw(merged.accounts);
      saveTombstones(merged.tombstones);

      const changedVsRemote =
        pushChanges ||
        merged.accounts.length !== remoteState.accounts.length ||
        JSON.stringify(merged.accounts) !== JSON.stringify(remoteState.accounts) ||
        Object.keys(merged.tombstones).length !== Object.keys(remoteState.tombstones).length;

      if (changedVsRemote) {
        const encryptedContent = await encryptPayload(merged, cfg.gistId);
        const patchRes = await fetch(`https://api.github.com/gists/${encodeURIComponent(cfg.gistId)}`, {
          method: "PATCH",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            files: {
              [GIST_FILENAME]: { content: encryptedContent }
            }
          })
        });
        if (!patchRes.ok) throw new Error(`Không ghi được lên mây (${patchRes.status})`);
      }

      emitStatus("ok", `Đã đồng bộ (${merged.accounts.length} Acc)`);
      return merged.accounts;
    } catch (err) {
      emitStatus("error", err.message || "Lỗi mạng đồng bộ");
      return null;
    } finally {
      syncInFlight = false;
    }
  }

  return {
    encodeSyncKey,
    decodeSyncKey,
    getSyncConfig,
    saveSyncKey,
    clearSyncKey,
    recordDeletedEmail,
    recordClearAll,
    onStatusChange,
    syncNow
  };
})();
