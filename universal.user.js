// ==UserScript==
// @name         Universal Marker
// @namespace    https://github.com/Vidrimers/Universal-marker
// @version      2026.12.21
// @description  Universal nickname highlighting + profile messages. Works on any site. / Универсальная подсветка ников + надписи на профилях.
// @author       Vidrimers
// @license      CC BY-NC-ND 4.0
// @homepageURL  https://github.com/Vidrimers/Universal-marker
// @supportURL   https://github.com/Vidrimers/Universal-marker/issues
// @match        *://*/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_addStyle
// @grant        GM_listValues
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @run-at       document-end
// @updateURL    https://raw.githubusercontent.com/Vidrimers/Universal-marker/refs/heads/master/universal.user.js
// @downloadURL  https://raw.githubusercontent.com/Vidrimers/Universal-marker/refs/heads/master/universal.user.js
// ==/UserScript==

(function () {
  "use strict";

  // Страницы капчи Cloudflare — скрипт не запускаем (без FAB, панели и подсветки)
  function isCloudflareChallenge() {
    try {
      if (/\/cdn-cgi\/challenge/i.test(location.href)) return true;
      const title = document.title || "";
      if (
        /^just a moment/i.test(title) ||
        /attention required/i.test(title) ||
        /verify you are human/i.test(title) ||
        /^please wait/i.test(title)
      )
        return true;
      if (
        document.querySelector(
          "#challenge-form, #challenge-stage, #cf-challenge-running, #challenge-error-text, [id^=cf-challenge]",
        )
      )
        return true;
    } catch (e) {}
    return false;
  }
  if (isCloudflareChallenge()) return;

  // ========== КОНСТАНТЫ ==========
  const DOMAIN = location.hostname.replace(/^www\./, "");
  const STORAGE_KEY = `vm_${DOMAIN}`;
  const MARKER_ATTR = "data-vm-marked";
  const STEAM_PROXY = "http://89.124.70.156:3000/api/steam/names";
  const STEAM_NICK_CACHE_KEY = "vm_steam_nick_cache";
  const STEAM_NICK_CACHE_TTL = 24 * 60 * 60 * 1000; // сутки
  const LANG_PREF_KEY = "lang_pref"; // глобальный язык интерфейса (без vm_ — в экспорт не попадает)

  // ========== ХРАНИЛИЩЕ ==========
  function loadData() {
    const raw = GM_getValue(STORAGE_KEY, null);
    const def = {
      nicknames: {},
      profileMessages: {},
      settings: {
        nickColor: "#ff4444",
        nickBold: true,
        centerColor: "#ff4444",
        centerBg: "rgba(10,10,10,0.92)",
        centerSize: "42px",
        centerBorder: "#ff4444",
        showForever: true,
        autoHideSeconds: 5,
        dvdMode: false,
        dvdSpeed: 120,
        fabOpacity: 100,
        userIdPatterns: ["[?&]u=(\\d+)", "/profile/(\\d+)", "/member/(\\d+)"],
        profileUrlTemplate: "",
        nickSort: "date-desc",
        profSort: "date-desc",
        winPos: null,
        fabPos: null,
        uiOpen: false,
        lang: GM_getValue(LANG_PREF_KEY, "en"),
      }
    };
    if (!raw) return def;
    const parsed = JSON.parse(raw);
    // Дозаполняем недостающие структуры дефолтами (для старых сохранений)
    if (!parsed.nicknames) parsed.nicknames = {};
    if (!parsed.profileMessages) parsed.profileMessages = {};
    if (!parsed.settings) parsed.settings = {};
    // Миграция ников: строка → объект, createdAt по порядку вставки
    let ni = 0;
    for (const [k, v] of Object.entries(parsed.nicknames)) {
      if (typeof v === "string") {
        parsed.nicknames[k] = { label: v, color: null, note: "", createdAt: ni };
      } else if (v.createdAt === undefined) {
        parsed.nicknames[k] = { ...v, createdAt: ni };
      }
      ni++;
    }
    // Миграция профилей: строка → {msg, nick, createdAt}
    let pi = 0;
    for (const [k, v] of Object.entries(parsed.profileMessages)) {
      if (typeof v === "string") {
        parsed.profileMessages[k] = { msg: v, nick: "", createdAt: pi };
      } else if (v.msg === undefined) {
        parsed.profileMessages[k] = { msg: String(v), nick: "", createdAt: pi };
      } else if (v.createdAt === undefined) {
        parsed.profileMessages[k] = { ...v, createdAt: pi };
      }
      pi++;
    }
    for (const [k, v] of Object.entries(def.settings)) {
      if (parsed.settings[k] === undefined) parsed.settings[k] = v;
    }
    return parsed;
  }

  // Получить объект профиля: {msg, nick, createdAt}
  function getProfData(id) {
    const v = DATA.profileMessages[id];
    if (v === undefined) return null;
    return typeof v === "string"
      ? { msg: v, nick: "", createdAt: 0 }
      : v;
  }

  // Получить объект ника (с fallback для старых данных)
  function getNickData(nick) {
    const v = Object.entries(DATA.nicknames).find(([k]) => k === nick)?.[1];
    if (v === undefined) return null;
    return typeof v === "string" ? { label: v, color: null, note: "" } : v;
  }

  function saveData(data) {
    GM_setValue(STORAGE_KEY, JSON.stringify(data));
  }

  let DATA = loadData();

  // ========== ОПРЕДЕЛЕНИЕ ID ПРОФИЛЯ ==========
  // Берём ПОСЛЕДНЮЮ capture-группу — это позволяет паттернам типа
  // /seller/([^/]+)/(\d+) правильно извлекать числовой ID из конца URL

  function getUserIdFromUrl() {
    const url = location.href;
    const patterns = DATA.settings.userIdPatterns || ["[?&]u=(\\d+)"];
    for (const pat of patterns) {
      try {
        const re = new RegExp(pat);
        const m = url.match(re);
        if (m && m.length >= 2) {
          // Берём последнюю непустую группу
          for (let i = m.length - 1; i >= 1; i--) {
            if (m[i]) return m[i];
          }
        }
      } catch (e) {}
    }
    return null;
  }

  // ========== ЦЕНТРИРОВАННАЯ НАДПИСЬ ==========

  // Активное сообщение профиля — чтобы правки в настройках применялись сразу
  let centerMsg = null;

  function showCenterMessage(text) {
    if (centerMsg) centerMsg.overlay.remove();
    const s = DATA.settings;
    const overlay = document.createElement("div");
    overlay.style.cssText =
      "position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;";
    const msg = document.createElement("div");
    msg.textContent = text;
    msg.style.cssText = `
            position: fixed; left: 50%; top: 50%;
            transform: translate(-50%, -50%);
            font-weight: 800;
            text-align: center;
            text-transform: uppercase;
            padding: 24px 48px;
            border-radius: 16px;
            box-shadow: 0 0 60px rgba(0,0,0,0.5);
            animation: vm-pulse 2s ease-in-out infinite;
            color: ${s.centerColor};
            font-size: ${s.centerSize};
            background: ${s.centerBg};
            border: 3px solid ${s.centerBorder};
        `;
    overlay.appendChild(msg);
    document.body.appendChild(overlay);
    centerMsg = { overlay, msg, hideTimer: 0, dvd: null };
    // DVD: сообщение летает по окну и отскакивает от краёв (только при «показывать всегда»)
    if (s.showForever && s.dvdMode) startDvdMotion(centerMsg, Number(s.dvdSpeed) || 120);
    if (!s.showForever) {
      centerMsg.hideTimer = setTimeout(
        () => centerMsg && centerMsg.overlay.remove(),
        (Number(s.autoHideSeconds) || 5) * 1000,
      );
    }
  }

  // Живое применение настроек к уже показанному сообщению (без перезагрузки)
  function applyCenterMsgLive() {
    if (!centerMsg) return;
    const s = DATA.settings;
    const st = centerMsg;
    const m = st.msg;
    m.style.color = s.centerColor;
    m.style.fontSize = s.centerSize;
    m.style.background = s.centerBg;
    m.style.border = "3px solid " + s.centerBorder;

    // Таймер показа
    if (st.hideTimer) {
      clearTimeout(st.hideTimer);
      st.hideTimer = 0;
    }
    if (!s.showForever) {
      st.hideTimer = setTimeout(
        () => {
          if (centerMsg === st) {
            st.overlay.remove();
            centerMsg = null;
          }
        },
        (Number(s.autoHideSeconds) || 5) * 1000,
      );
    }

    // DVD: включить / выключить / сменить скорость на лету
    const wantDvd = !!(s.showForever && s.dvdMode);
    if (wantDvd && !st.dvd) {
      startDvdMotion(st, Number(s.dvdSpeed) || 120);
    } else if (!wantDvd && st.dvd) {
      stopDvdMotion(st);
    } else if (wantDvd && st.dvd) {
      st.dvd.speed = Number(s.dvdSpeed) || 120;
    }
  }

  function startDvdMotion(st, speed) {
    const msg = st.msg;
    const w = msg.offsetWidth;
    const h = msg.offsetHeight;
    let x = (window.innerWidth - w) / 2;
    let y = (window.innerHeight - h) / 2;
    msg.style.transform = "none";
    msg.style.left = x + "px";
    msg.style.top = y + "px";
    // Стартовый угол 15–75°, направление в случайную сторону
    const angle = ((15 + Math.random() * 60) * Math.PI) / 180;
    let vx = speed * Math.cos(angle) * (Math.random() < 0.5 ? -1 : 1);
    let vy = speed * Math.sin(angle) * (Math.random() < 0.5 ? -1 : 1);
    let last = performance.now();
    const dvd = {
      speed,
      raf: 0,
      frame: (now) => {
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        // Нормализуем скорость: при смене ползунка меняем длину вектора
        const cur = Math.hypot(vx, vy) || 1;
        vx = (vx / cur) * dvd.speed;
        vy = (vy / cur) * dvd.speed;
        x += vx * dt;
        y += vy * dt;
        const maxX = window.innerWidth - w;
        const maxY = window.innerHeight - h;
        if (x <= 0) {
          x = 0;
          vx = Math.abs(vx);
        } else if (x >= maxX) {
          x = maxX;
          vx = -Math.abs(vx);
        }
        if (y <= 0) {
          y = 0;
          vy = Math.abs(vy);
        } else if (y >= maxY) {
          y = maxY;
          vy = -Math.abs(vy);
        }
        msg.style.left = x + "px";
        msg.style.top = y + "px";
        dvd.raf = requestAnimationFrame(dvd.frame);
      },
    };
    st.dvd = dvd;
    dvd.raf = requestAnimationFrame(dvd.frame);
  }

  function stopDvdMotion(st) {
    if (!st.dvd) return;
    cancelAnimationFrame(st.dvd.raf);
    st.dvd = null;
    // Возвращаем по центру
    st.msg.style.transform = "translate(-50%, -50%)";
    st.msg.style.left = "50%";
    st.msg.style.top = "50%";
  }

  // ========== ПОДСВЕТКА НИКОВ ==========

  const SKIP_TAGS = new Set([
    "TEXTAREA",
    "INPUT",
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "SVG",
  ]);

  function buildPattern() {
    const keys = Object.keys(DATA.nicknames);
    if (!keys.length) return null;
    const escaped = keys.map(
      (k) =>
        `(?<![\\p{L}\\p{N}_])${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_])`,
    );
    return new RegExp(escaped.join("|"), "gu");
  }

  let pattern = buildPattern();

  // Флаг на время перерисовки страницы — observer не должен наложить метки дважды
  let rehighlighting = false;

  // Живая перерисовка подсветки: снять наши метки, поставить заново по DATA.
  // Вызывается после добавления/правки/удаления ника — F5 не нужен.
  function rehighlightPage() {
    rehighlighting = true;
    try {
      const spans = document.querySelectorAll(`[${MARKER_ATTR}]`);
      spans.forEach((span) => {
        // Не трогаем наш UI (Shadow host) и якорь FAB
        if (uiHost && (span === uiHost || span.contains(uiHost))) return;
        if (span.classList && span.classList.contains("vm-fab-anchor")) return;
        let text = "";
        for (const n of span.childNodes) {
          if (n.nodeType === 3) text += n.textContent;
          else if (n.nodeType === 1 && !n.classList.contains("vm-nick-tag"))
            text += n.textContent;
        }
        const parent = span.parentNode;
        if (!parent) return;
        if (text) parent.replaceChild(document.createTextNode(text), span);
        else parent.removeChild(span);
      });
      pattern = buildPattern();
      processNode(document.body);
    } finally {
      rehighlighting = false;
    }
  }

  // Центральное сообщение профиля — появляется/обновляется/гаснет без перезагрузки
  function syncCenterMsg() {
    if (centerMsg && !document.body.contains(centerMsg.overlay))
      centerMsg = null; // уже автоскрылось
    const userId = getEffectiveUserId();
    const prof = userId ? getProfData(userId) : null;
    const text = prof && prof.msg ? prof.msg : "";
    if (text) {
      if (!centerMsg) showCenterMessage(text);
      else centerMsg.msg.textContent = text;
    } else if (centerMsg) {
      centerMsg.overlay.remove();
      if (centerMsg.hideTimer) clearTimeout(centerMsg.hideTimer);
      centerMsg = null;
    }
  }

  // ── Мониторинг переименований Steam ──
  // Берём все ники у которых есть steamId64, запрашиваем актуальные имена через прокси,
  // обновляем базу если кто-то переименовался, перестраиваем паттерн.
  function syncSteamNicks(onDone) {
    if (!location.hostname.includes("steamcommunity.com")) {
      if (onDone) onDone();
      return;
    }

    // Собираем ники у которых есть steamId64
    const toSync = []; // [{nick, steamId64, data}]
    for (const [nick, v] of Object.entries(DATA.nicknames)) {
      const d = typeof v === "string" ? { label: v, color: null, note: "", steamId64: null } : v;
      if (d.steamId64) toSync.push({ nick, steamId64: d.steamId64, data: d });
    }

    if (!toSync.length) { if (onDone) onDone(); return; }

    // Проверяем кеш
    const now = Date.now();
    let cache = {};
    try { cache = JSON.parse(GM_getValue(STEAM_NICK_CACHE_KEY, "{}")); } catch (e) {}

    const ids = toSync.map(e => e.steamId64);
    const needFetch = ids.filter(id => !cache[id] || (now - cache[id].ts) > STEAM_NICK_CACHE_TTL);

    function applyUpdates(freshNames) {
      let changed = false;
      for (const entry of toSync) {
        const actualName = freshNames[entry.steamId64] || (cache[entry.steamId64] && cache[entry.steamId64].name);
        if (!actualName) continue;
        if (actualName !== entry.nick) {
          // Ник изменился — переносим запись
          const d = { ...entry.data, steamId64: entry.steamId64 };
          delete DATA.nicknames[entry.nick];
          DATA.nicknames[actualName] = d;
          changed = true;
          console.log(`[Marker] Ник обновлён: ${entry.nick} → ${actualName}`);
        }
      }
      if (changed) {
        saveData(DATA);
        pattern = buildPattern();
      }
      if (onDone) onDone();
    }

    if (!needFetch.length) {
      // Всё в кеше
      const names = {};
      for (const id of ids) if (cache[id]) names[id] = cache[id].name;
      applyUpdates(names);
      return;
    }

    // Запрашиваем свежие данные
    GM_xmlhttpRequest({
      method: "GET",
      url: STEAM_PROXY + "?ids=" + needFetch.join(","),
      timeout: 8000,
      onload(resp) {
        const names = {};
        try {
          const arr = JSON.parse(resp.responseText);
          for (const item of arr) {
            if (item.name) {
              names[item.steamid] = item.name;
              cache[item.steamid] = { name: item.name, ts: now };
            }
          }
          GM_setValue(STEAM_NICK_CACHE_KEY, JSON.stringify(cache));
        } catch (e) {}
        // Добавляем из кеша то что не запрашивали
        for (const id of ids) if (cache[id] && !names[id]) names[id] = cache[id].name;
        applyUpdates(names);
      },
      onerror() { if (onDone) onDone(); },
      ontimeout() { if (onDone) onDone(); },
    });
  }

  function getLabelFor(nick) {
    const d = getNickData(nick);
    return d ? d.label : "";
  }

  function getColorFor(nick) {
    const d = getNickData(nick);
    return d && d.color ? d.color : DATA.settings.nickColor;
  }

  function processNode(node) {
    if (!pattern) return;
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.hasAttribute(MARKER_ATTR) || SKIP_TAGS.has(node.tagName)) return;
      node.childNodes.forEach((ch) => processNode(ch));
      return;
    }
    if (node.nodeType !== Node.TEXT_NODE) return;

    const text = node.textContent;
    if (!text.trim()) return;

    const hasMatch = Object.keys(DATA.nicknames).some((k) =>
      text.includes(k),
    );
    if (!hasMatch) return;

    const parent = node.parentElement;
    if (
      !parent ||
      parent.hasAttribute(MARKER_ATTR) ||
      SKIP_TAGS.has(parent.tagName)
    )
      return;

    const parts = [];
    let lastIdx = 0;
    pattern.lastIndex = 0;
    let m;
    while ((m = pattern.exec(text)) !== null) {
      if (m.index > lastIdx)
        parts.push({ t: "text", c: text.slice(lastIdx, m.index) });
      parts.push({ t: "nick", c: m[0], label: getLabelFor(m[0]) });
      lastIdx = m.index + m[0].length;
    }
    if (lastIdx < text.length)
      parts.push({ t: "text", c: text.slice(lastIdx) });
    if (parts.length <= 1 && parts[0]?.t === "text") return;

    const span = document.createElement("span");
    span.setAttribute(MARKER_ATTR, "1");
    for (const p of parts) {
      if (p.t === "text") {
        span.appendChild(document.createTextNode(p.c));
      } else {
        span.appendChild(document.createTextNode(p.c));
        const tag = document.createElement("span");
        tag.textContent = ` (${p.label})`;
        tag.className = "vm-nick-tag";
        tag.style.color = getColorFor(p.c);
        if (DATA.settings.nickBold) tag.style.fontWeight = "bold";
        span.appendChild(tag);
      }
    }
    parent.replaceChild(span, node);
  }

  // ========== УТИЛИТЫ ==========

  function escapeHtml(s) {
    if (!s) return "";
    return String(s).replace(
      /[&<>"]/g,
      (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[m],
    );
  }

  // ========== I18N ==========
  const I18N = {
    en: {
      "head.refresh": "Refresh",
      "head.report": "Bug report",
      "upd.update": "Update",
      "upd.install": "⬆️ Install",
      "upd.available": "🆕 Update available: v{a} → v{b}",
      "upd.check": "🔍 Check for updates",
      "upd.checking": "⏳ Checking...",
      "reload.title": "Reload the page to apply the changes",
      "reload.btn": "Reload",
      "tab.nicks": "👤 Nicks",
      "tab.profiles": "💀 Profiles",
      "tab.settings": "⚙️ Settings",
      "search.nicks": "Search by nick or label...",
      "search.profiles": "Search by ID or text...",
      "list.found": "Found: {a} of {b}",
      "list.total": "Total: {n}",
      "list.notFound": "Nothing found",
      "list.empty": "Empty",
      "ph.nick": "Nick",
      "ph.label": "Label",
      "ph.userId": "User ID",
      "ph.msgText": "Message text",
      "ph.id": "ID",
      "ph.text": "Text",
      "nick.colorTitle": "Label color (keep the default or pick your own)",
      "presets.btn": "▾ Quick labels",
      "presets.empty": "No saved labels",
      "bulk.toggle": "Bulk add",
      "bulk.labelPh": "Label for all nicks (required)",
      "bulk.nicksPh": "Nicks — one per line:&#10;Minor748&#10;ElSwanko&#10;suarog3&#10;...",
      "bulk.addBtn": "➕ Add all",
      "bulk.addedPart": "added {n}",
      "bulk.updatedPart": "⚠️ updated {n}",
      "title.color": "Label color",
      "title.colorShort": "Color",
      "pick.icon": "Aim and pick text from the page",
      "pick.iconBulk": "Aim and pick nicks from the page",
      "pick.bannerSingle": "Picking a nick: LMB — confirm, Esc — exit",
      "pick.bannerBulk": "Picking nicks: LMB — add line, Esc — exit",
      "prof.rememberSite": "🌐 Remember site",
      "prof.rememberSiteSaved": "✓ Site profile pattern saved",
      "prof.rememberSiteAuto": "✓ Detected automatically",
      "prof.rememberTitle": "Site pattern (profile ID)",
      "prof.rememberUrl": "Test URL",
      "prof.rememberUrl2": "Second URL (optional)",
      "prof.rememberIdPh": "ID (optional with two URLs)",
      "prof.rememberGen": "⚙ Generate",
      "prof.rememberPattern": "Pattern — regex, capture group = ID",
      "prof.rememberOk": "✓ ID: {id}",
      "prof.rememberOk2": "✓ ID (second URL): {id}",
      "prof.rememberNone": "ID not found in this URL",
      "prof.rememberErr": "⚠ Invalid regex",
      "prof.rememberHelp": "Checked against the page URL; the capture group is the user ID. With two URLs you can leave ID empty — the differing segment is detected automatically. Examples: /member/(\\d+), [?&]u=(\\d+)",
      "prof.rememberSave": "Save",
      "prof.existsTitle": "Profile already exists",
      "prof.existsCurrent": "Already saved",
      "prof.existsNew": "Will be written",
      "prof.existsId": "ID",
      "prof.existsNick": "Nick",
      "prof.existsMsg": "Text",
      "prof.existsCancel": "Cancel",
      "prof.existsEdit": "Edit",
      "prof.existsOverwrite": "Overwrite",
      "label.title": "Nick has a label",
      "label.current": "Current text",
      "label.suggest": "Nick label",
      "label.keep": "Keep",
      "label.replace": "Replace",
      "toast.patternSaved": "✓ Pattern saved",
      "toast.patternExists": "Such pattern already exists",
      "toast.patternInvalid": "⚠ Invalid regex",
      "toast.patternNoId": "ID not found in URL",
      "toast.needTemplate": "Save the site pattern first (Remember site)",
      "sort.newFirst": "Newest first",
      "sort.oldFirst": "Oldest first",
      "sort.nameAsc": "Name A→Z",
      "sort.nameDesc": "Name Z→A",
      "sort.idAsc": "ID ↑",
      "sort.idDesc": "ID ↓",
      "choose.title": "Choose a profile",
      "choose.forNick": "Several profiles are linked to \"{nick}\"",
      "choose.openProfile": "Open profile",
      "link.tip": "Linked to a profile in the “Profiles” tab",
      "steam.auto": "⚡ Steam page — data detected automatically",
      "steam.profilePh": "Profile label",
      "steam.addProfile": "➕ Profile",
      "steam.nickPh": "Label for the nick",
      "steam.addNick": "➕ Nick",
      "steam.currentNick": "Current nick: {nick}",
      "set.lang": "Language",
      "set.nickColor": "Nick label color",
      "set.centerColor": "Message color (center)",
      "set.border": "Border color",
      "set.fontSize": "Font size (center)",
      "set.showForever": "Profile message: show always",
      "set.autoHide": "Hide message after (seconds)",
      "set.dvdMode": "Animation: flying message (DVD)",
      "set.dvdSpeed": "Flight speed",
      "set.fabOpacity": "FAB opacity",
      "set.patterns": "URL patterns for ID (one per line)",
      "set.version": "Script version:",
      "set.publicNote": "GitHub updates are not available in this build — the script updates automatically via your userscript manager",
      "set.exportImport": "Export / Import",
      "set.export": "📥 Export",
      "set.import": "📤 Import",
      "note.title": "Note",
      "note.add": "Add a note",
      "note.ph": "Note about the nick...",
      "note.del": "Delete note",
      "edit.unsaved": "Save changes?",
      "edit.save": "Save",
      "edit.discard": "Don't save",
      "help.title": "How to use",
      "help.nicksP": '<p><strong style="color:#a3b1ff;">👤 Nicks</strong> — nickname highlighting on the page. Add a nick and a label, and your text will appear next to every mention.</p>',
      "help.nicksExP": '<p class="vm-code">Example: <strong>beex</strong> → <strong>scammer</strong><br>Result: beex <span style="color:#ff4444;font-weight:bold;">(scammer)</span></p>',
      "help.profilesP": '<p style="margin-top:12px;"><strong style="color:#a3b1ff;">💀 Profiles</strong> — big center message when opening a profile. Set an ID and the text.</p>',
      "help.profilesExP": '<p class="vm-code">Example: ID <strong>1179730</strong> → <strong>SCAMMER</strong><br>Opening /seller/beex/1179730 shows the message</p>',
      "help.patternsP": '<p style="margin-top:12px;"><strong style="color:#a3b1ff;">⚙️ URL patterns</strong> — regex to extract the ID.<br>If the pattern has several groups — the last one is used.<br>For plati.market: <code style="background:rgba(0,0,0,0.4);padding:2px 6px;border-radius:4px;">/seller/[^/]+/(\\d+)</code></p>',
      "help.exportP": '<p style="margin-top:12px;"><strong style="color:#a3b1ff;">📥📤 Export/Import</strong> — backup of all sites in one file.</p>',
      "help.storageP": '<p style="margin-top:8px;color:#666;font-size:11px;">Data is stored in Tampermonkey (GM_storage), it survives cookie clears.</p>',
      "donate": "Support the project",
      "ui.help": "Help",
      "ui.license": "License",
      "ui.ok": "OK",
      "lic.title": "License",
      "lic.free": "✅ Use for free",
      "lic.share": "✅ Share with attribution",
      "lic.commercial": "❌ Commercial use",
      "lic.derivatives": "❌ Modifications and derivatives",
      "lic.commercialNote": "For commercial use, contact the author to obtain a license.",
      "lic.full": "Full text",
      "toast.needProfileLabel": "Enter a profile label",
      "toast.profileUpdated": "Profile updated",
      "toast.profileAdded": "Profile added",
      "toast.profileAddedOk": "✓ Profile added",
      "toast.nickUnavailable": "Nick unavailable",
      "toast.needNickLabel": "Enter a label for the nick",
      "toast.labelUpdated": '⚠️ Label "{nick}" updated',
      "toast.nickAddedNamed": '✓ Nick "{nick}" added',
      "toast.nickAdded": "✓ Nick added",
      "toast.fillBoth": "Fill in both fields",
      "toast.saved": "✓ Changed",
      "toast.noteSaved": "✓ Note saved",
      "toast.noteDeleted": "✓ Note deleted",
      "toast.deleted": "Deleted",
      "toast.needBulkLabel": "Enter a label for the nicks",
      "toast.bulkEmpty": "Nick list is empty",
      "toast.bulkMax": "Max {n} nicks at once",
      "toast.settingsSaved": "✓ Settings saved",
      "toast.exportFile": "💾 Save the file ({n} sites)...",
      "toast.exportFile.one": "💾 Save the file ({n} site)...",
      "toast.imported": "✓ Imported {n} sites! Reload the page.",
      "toast.imported.one": "✓ Imported {n} site! Reload the page.",
      "toast.errorPrefix": "Error: ",
      "toast.upToDate": "✓ No updates, version is current",
      "bug.title": "[Bug] <short problem description>",
      "bug.version": "**Script version:** ",
      "bug.browser": "**Browser:** ",
      "bug.steps": "**Steps to reproduce:**",
      "bug.expected": "**Expected behavior:**",
      "bug.actual": "**Actual behavior:**",
      "bug.extra": "**Additional:**"
    },
    ru: {
      "head.refresh": "Обновить",
      "head.report": "Багрепорт",
      "upd.update": "Обновить",
      "upd.install": "⬆️ Установить",
      "upd.available": "🆕 Доступно обновление: v{a} → v{b}",
      "upd.check": "🔍 Проверить обновления",
      "upd.checking": "⏳ Проверяем...",
      "reload.title": "Перезагрузите страницу для применения изменений",
      "reload.btn": "Перезагрузить",
      "tab.nicks": "👤 Ники",
      "tab.profiles": "💀 Профили",
      "tab.settings": "⚙️ Настройки",
      "search.nicks": "Поиск по нику или метке...",
      "search.profiles": "Поиск по ID или тексту...",
      "list.found": "Найдено: {a} из {b}",
      "list.total": "Всего: {n}",
      "list.notFound": "Ничего не найдено",
      "list.empty": "Пусто",
      "ph.nick": "Ник",
      "ph.label": "Метка",
      "ph.userId": "ID пользователя",
      "ph.msgText": "Текст надписи",
      "ph.id": "ID",
      "ph.text": "Текст",
      "nick.colorTitle": "Цвет метки (оставь дефолтный или выбери свой)",
      "presets.btn": "▾ Быстрые метки",
      "presets.empty": "Нет сохранённых меток",
      "bulk.toggle": "Массовое добавление",
      "bulk.labelPh": "Метка для всех ников (обязательно)",
      "bulk.nicksPh": "Ники — по одному на строку:&#10;Minor748&#10;ElSwanko&#10;suarog3&#10;...",
      "bulk.addBtn": "➕ Добавить всех",
      "bulk.addedPart": "добавлено {n}",
      "bulk.updatedPart": "⚠️ обновлено {n}",
      "title.color": "Цвет метки",
      "title.colorShort": "Цвет",
      "pick.icon": "Подобрать текст со страницы",
      "pick.iconBulk": "Подобрать ники со страницы",
      "pick.bannerSingle": "Выбор ника: ЛКМ — подтвердить, Esc — выход",
      "pick.bannerBulk": "Выбор ников: ЛКМ — добавить, Esc — выход",
      "prof.rememberSite": "🌐 Запомнить сайт",
      "prof.rememberSiteSaved": "✓ Паттерн профилей сайта сохранен",
      "prof.rememberSiteAuto": "✓ Определяется автоматически",
      "prof.rememberTitle": "Паттерн сайта (ID профиля)",
      "prof.rememberUrl": "URL для проверки",
      "prof.rememberUrl2": "Второй URL (необязательно)",
      "prof.rememberIdPh": "ID (необязателен при двух URL)",
      "prof.rememberGen": "⚙ Сгенерировать",
      "prof.rememberPattern": "Паттерн — regex, группа захвата = ID",
      "prof.rememberOk": "✓ ID: {id}",
      "prof.rememberOk2": "✓ ID (второй URL): {id}",
      "prof.rememberNone": "ID в этом URL не найден",
      "prof.rememberErr": "⚠ Неверный regex",
      "prof.rememberHelp": "Проверяется по URL страницы; группа захвата — это ID пользователя. При двух URL можно не вводить ID — различающийся сегмент определится сам. Примеры: /member/(\\d+), [?&]u=(\\d+)",
      "prof.rememberSave": "Сохранить",
      "prof.existsTitle": "Профиль уже есть",
      "prof.existsCurrent": "Уже сохранено",
      "prof.existsNew": "Будет записано",
      "prof.existsId": "ID",
      "prof.existsNick": "Ник",
      "prof.existsMsg": "Текст",
      "prof.existsCancel": "Отмена",
      "prof.existsEdit": "Редактировать",
      "prof.existsOverwrite": "Перезаписать",
      "label.title": "У ника есть метка",
      "label.current": "Сейчас в тексте",
      "label.suggest": "Метка ника",
      "label.keep": "Оставить",
      "label.replace": "Заменить",
      "toast.patternSaved": "✓ Паттерн сохранён",
      "toast.patternExists": "Такой паттерн уже есть",
      "toast.patternInvalid": "⚠ Неверный regex",
      "toast.patternNoId": "ID не найден в URL",
      "toast.needTemplate": "Сначала сохраните паттерн сайта (Запомнить сайт)",
      "sort.newFirst": "Сначала новые",
      "sort.oldFirst": "Сначала старые",
      "sort.nameAsc": "Имя А→Я",
      "sort.nameDesc": "Имя Я→А",
      "sort.idAsc": "ID ↑",
      "sort.idDesc": "ID ↓",
      "choose.title": "Выберите профиль",
      "choose.forNick": "К нику «{nick}» привязано несколько профилей",
      "choose.openProfile": "Открыть профиль",
      "link.tip": "Связан с профилем во вкладке «Профили»",
      "steam.auto": "⚡ Страница Steam — данные определены автоматически",
      "steam.profilePh": "Метка для профиля",
      "steam.addProfile": "➕ Профиль",
      "steam.nickPh": "Метка для ника",
      "steam.addNick": "➕ Ник",
      "steam.currentNick": "Текущий ник: {nick}",
      "set.lang": "Язык",
      "set.nickColor": "Цвет метки ника",
      "set.centerColor": "Цвет надписи (центр)",
      "set.border": "Цвет рамки",
      "set.fontSize": "Размер шрифта (центр)",
      "set.showForever": "Сообщение профиля: показывать всегда",
      "set.autoHide": "Скрывать сообщение через (сек)",
      "set.dvdMode": "Анимация: летающее сообщение (DVD)",
      "set.dvdSpeed": "Скорость полёта",
      "set.fabOpacity": "Прозрачность кнопки FAB",
      "set.patterns": "Паттерны URL для ID (по одному на строку)",
      "set.version": "Версия скрипта:",
      "set.publicNote": "Обновления с GitHub в этой сборке недоступны — скрипт обновляется автоматически через менеджер пользовательских скриптов",
      "set.exportImport": "Экспорт / Импорт",
      "set.export": "📥 Экспорт",
      "set.import": "📤 Импорт",
      "note.title": "Заметка",
      "note.add": "Добавить заметку",
      "note.ph": "Заметка о нике...",
      "note.del": "Удалить заметку",
      "edit.unsaved": "Сохранить изменения?",
      "edit.save": "Сохранить",
      "edit.discard": "Не сохранять",
      "help.title": "Как пользоваться",
      "help.nicksP": '<p><strong style="color:#a3b1ff;">👤 Ники</strong> — подсветка ников на странице. Добавь ник и метку, и рядом с каждым упоминанием появится твой текст.</p>',
      "help.nicksExP": '<p class="vm-code">Пример: <strong>beex</strong> → <strong>scammer</strong><br>Результат: beex <span style="color:#ff4444;font-weight:bold;">(scammer)</span></p>',
      "help.profilesP": '<p style="margin-top:12px;"><strong style="color:#a3b1ff;">💀 Профили</strong> — большая надпись по центру при заходе на профиль. Укажи ID и текст.</p>',
      "help.profilesExP": '<p class="vm-code">Пример: ID <strong>1179730</strong> → <strong>ЕБЛАН</strong><br>При открытии /seller/beex/1179730 появится надпись</p>',
      "help.patternsP": '<p style="margin-top:12px;"><strong style="color:#a3b1ff;">⚙️ Паттерны URL</strong> — regex для извлечения ID.<br>Если в паттерне несколько групп — берётся последняя.<br>Для plati.market: <code style="background:rgba(0,0,0,0.4);padding:2px 6px;border-radius:4px;">/seller/[^/]+/(\\d+)</code></p>',
      "help.exportP": '<p style="margin-top:12px;"><strong style="color:#a3b1ff;">📥📤 Экспорт/Импорт</strong> — бэкап всех сайтов одним файлом.</p>',
      "help.storageP": '<p style="margin-top:8px;color:#666;font-size:11px;">Данные в Tampermonkey (GM_storage), не пропадут при очистке кук.</p>',
      "donate": "Поддержать проект",
      "ui.help": "Помощь",
      "ui.license": "Лицензия",
      "ui.ok": "ОК",
      "lic.title": "Лицензия",
      "lic.free": "✅ Использовать бесплатно",
      "lic.share": "✅ Делиться с указанием автора",
      "lic.commercial": "❌ Коммерческое использование",
      "lic.derivatives": "❌ Переделки и производные",
      "lic.commercialNote": "Для коммерческого использования свяжитесь с автором для получения лицензии.",
      "lic.full": "Полный текст",
      "toast.needProfileLabel": "Укажи метку для профиля",
      "toast.profileUpdated": "Профиль обновлён",
      "toast.profileAdded": "Профиль добавлен",
      "toast.profileAddedOk": "✓ Профиль добавлен",
      "toast.nickUnavailable": "Ник недоступен",
      "toast.needNickLabel": "Укажи метку для ника",
      "toast.labelUpdated": '⚠️ Метка "{nick}" обновлена',
      "toast.nickAddedNamed": '✓ Ник "{nick}" добавлен',
      "toast.nickAdded": "✓ Ник добавлен",
      "toast.fillBoth": "Заполните оба поля",
      "toast.saved": "✓ Изменено",
      "toast.noteSaved": "✓ Заметка сохранена",
      "toast.noteDeleted": "✓ Заметка удалена",
      "toast.deleted": "Удалено",
      "toast.needBulkLabel": "Укажите метку для ников",
      "toast.bulkEmpty": "Список ников пуст",
      "toast.bulkMax": "Максимум {n} ников за раз",
      "toast.settingsSaved": "✓ Настройки сохранены",
      "toast.exportFile": "💾 Сохраните файл ({n} сайтов)...",
      "toast.exportFile.one": "💾 Сохраните файл ({n} сайт)...",
      "toast.exportFile.few": "💾 Сохраните файл ({n} сайта)...",
      "toast.imported": "✓ Импортировано {n} сайтов! Обновите страницу.",
      "toast.imported.one": "✓ Импортировано {n} сайт! Обновите страницу.",
      "toast.imported.few": "✓ Импортировано {n} сайта! Обновите страницу.",
      "toast.errorPrefix": "Ошибка: ",
      "toast.upToDate": "✓ Обновлений нет, версия актуальна",
      "bug.title": "[BUG] <краткое описание проблемы>",
      "bug.version": "**Версия скрипта:** ",
      "bug.browser": "**Браузер:** ",
      "bug.steps": "**Шаги воспроизведения:**",
      "bug.expected": "**Ожидаемое поведение:**",
      "bug.actual": "**Фактическое поведение:**",
      "bug.extra": "**Дополнительно:**"
    }
  };

  function uiLang() {
    const l = (DATA.settings && DATA.settings.lang) || GM_getValue(LANG_PREF_KEY, "en");
    return l === "ru" ? "ru" : "en";
  }

  // Смена языка действует на все сайты сразу (данные хранятся раздельно по vm_<домен>)
  function applyLangToAllSites(lang) {
    for (const key of GM_listValues()) {
      if (!key.startsWith("vm_") || key === STORAGE_KEY) continue;
      let parsed;
      try {
        parsed = JSON.parse(GM_getValue(key, "null"));
      } catch (e) {
        continue;
      }
      if (!parsed || typeof parsed !== "object" || !parsed.settings) continue;
      parsed.settings.lang = lang;
      GM_setValue(key, JSON.stringify(parsed));
    }
  }

  function pluralCat(lang, n) {
    if (lang === "ru") {
      if (n % 10 === 1 && n % 100 !== 11) return "one";
      if (n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14)) return "few";
      return "many";
    }
    return n === 1 ? "one" : "other";
  }

  function t(key, params) {
    const lang = uiLang();
    let s = I18N[lang] && I18N[lang][key] != null ? I18N[lang][key] : I18N.en[key] != null ? I18N.en[key] : key;
    const n = params && (params.count != null ? params.count : params.n);
    if (n != null) {
      const alt = I18N[lang] && I18N[lang][key + "." + pluralCat(lang, n)];
      if (alt != null) s = alt;
      s = s.split("{n}").join(String(n));
    }
    if (params) {
      for (const k in params) s = s.split("{" + k + "}").join(String(params[k]));
    }
    return s;
  }

  // ========== UI REBUILD (смена языка пересобирает панель) ==========
  let uiHost = null;
  let uiFabObserver = null;
  let uiResizeHandler = null;
  let uiPickCleanup = null;
  let uiSelectCleanup = null;
  let uiActiveTab = "nicks"; // активная вкладка переживает пересборку UI

  function rebuildUI() {
    if (uiFabObserver) { uiFabObserver.disconnect(); uiFabObserver = null; }
    if (uiResizeHandler) { window.removeEventListener("resize", uiResizeHandler); uiResizeHandler = null; }
    if (uiPickCleanup) { uiPickCleanup(); uiPickCleanup = null; }
    if (uiSelectCleanup) { uiSelectCleanup(); uiSelectCleanup = null; }
    if (uiHost) { uiHost.remove(); uiHost = null; }
    const staleAnchor = document.querySelector(".vm-fab-anchor");
    if (staleAnchor) staleAnchor.remove();
    createUI();
  }

  // ========== SHADOW DOM UI ==========
  // Вся модалка живёт внутри Shadow DOM — CSS сайта не может туда пролезть

  function createUI() {
    // Контейнер для Shadow DOM — вешаем на <html>, чтобы SPA-страницы
    // не удаляли наш хост при замене body.
    const host = document.createElement("div");
    host.setAttribute(MARKER_ATTR, "1");
    host.style.cssText =
      "all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;";
    document.documentElement.appendChild(host);
    uiHost = host;

    const shadow = host.attachShadow({ mode: "open" });

    // Все стили внутри Shadow DOM — изолированы полностью
    const style = document.createElement("style");
    style.textContent = `
            *, *::before, *::after { box-sizing: border-box; }

            /* ===== Toast ===== */
            .vm-toast {
                position: fixed;
                bottom: 80px;
                left: 50%;
                transform: translateX(-50%) translateY(20px);
                background: linear-gradient(135deg, #1e1e2e, #2a2a3e);
                color: #fff;
                border: 1px solid rgba(255,255,255,0.1);
                border-radius: 12px;
                padding: 12px 24px;
                font: 600 14px/1.4 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
                z-index: 2147483647;
                box-shadow: 0 8px 32px rgba(0,0,0,0.4);
                opacity: 0;
                transition: opacity 0.3s, transform 0.3s;
                backdrop-filter: blur(10px);
                max-width: 340px;
                text-align: center;
                pointer-events: none;
            }
            .vm-toast.show {
                opacity: 1;
                transform: translateX(-50%) translateY(0);
            }
            .vm-toast.error { border-color: #ff4444; }

            /* ===== FAB Button ===== */
            .vm-fab {
                position: fixed;
                bottom: 24px;
                left: 24px;
                width: 30px;
                height: 20px;
                border-radius: 12px;
                background: linear-gradient(135deg, rgba(255,65,108,0.2), rgba(255,75,43,0.5));
                border: none;
                color: white;
                font-size: 14px;
                cursor: pointer;
                z-index: 2147483646;
                overscroll-behavior: contain;
                box-shadow: 0 4px 24px rgba(255,65,108,0.4);
                transition: transform 0.25s cubic-bezier(.4,2,.6,1), box-shadow 0.3s;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 0;
                animation: vm-fab-pulse 3s ease-in-out infinite;
                pointer-events: auto;
            }
            .vm-fab:hover {
                transform: scale(1.12) rotate(-5deg);
                box-shadow: 0 8px 32px rgba(255,65,108,0.6), 0 0 0 6px rgba(255,65,108,0.15);
            }
            .vm-fab:active { transform: scale(0.95); }

            @keyframes vm-fab-pulse {
                0%, 100% { box-shadow: 0 4px 24px rgba(255,65,108,0.4), 0 0 0 0 rgba(255,65,108,0); }
                50% { box-shadow: 0 4px 24px rgba(255,65,108,0.4), 0 0 0 8px rgba(255,65,108,0.08); }
            }

            /* ===== Overlay ===== (визуальный, не блокирующий) */
            .vm-overlay {
                display: none; /* оверлей полностью отключён — модалка не блокирует сайт */
            }

            /* ===== Modal ===== */
            .vm-modal {
                position: fixed;
                left: 0;
                top: 0;
                transform: scale(0.95);
                pointer-events: auto;
                width: 460px;
                max-height: 75vh;
                display: flex;
                flex-direction: column;
                overflow: hidden;
                overscroll-behavior: contain;
                background: linear-gradient(160deg, #1a1a2e, #16213e);
                border: 1px solid rgba(255,255,255,0.08);
                border-radius: 20px;
                padding: 0 10px 15px;
                z-index: 2147483645;
                color: #e0e0e0;
                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
                font-size: 14px;
                line-height: 1.4;
                box-shadow: 0 24px 80px rgba(0,0,0,0.6);
                opacity: 0;
                transition: opacity 0.3s, transform 0.3s;
                display: none;
            }
            .vm-modal.open {
                display: flex;
                opacity: 1;
                transform: scale(1);
            }

            /* ===== Header (шапка-тайтлбар: drag + липкая) ===== */
            .vm-header {
                position: relative;
                flex-shrink: 0;
                padding: 5px 0px 0px;
                cursor: move;
                user-select: none;
            }
            .vm-modal h2 {
                margin: 0 0 20px;
                font-size: 15px;
                font-weight: 700;
                color: #fff;
                display: flex;
                flex-direction: row;
                align-items: center;
                gap: 3px;
                cursor: move;
                user-select: none;
            }
            .vm-domain {
                font-size: 12px;
                background: rgba(102,126,234,0.2);
                color: #a3b1ff;
                padding: 3px 5px;
                border-radius: 20px;
                font-weight: 500;
            }
            .vm-ver {
                font-size: 11px;
                background: rgba(255,255,255,0.06);
                color: #888;
                padding: 3px 10px;
                border-radius: 20px;
                font-weight: 500;
            }

            /* ===== Tabs ===== */
            .vm-tabs {
                display: flex;
                flex-direction: row;
                gap: 4px;
                margin-bottom: 20px;
                background: rgba(0,0,0,0.3);
                border-radius: 10px;
                padding: 4px;
                flex-shrink: 0;
            }
            .vm-tab {
                flex: 1;
                padding: 5px;
                border: none;
                background: transparent;
                color: #888;
                font-size: 13px;
                font-weight: 600;
                cursor: pointer;
                border-radius: 8px;
                transition: all 0.2s;
            }
            .vm-tab.active {
                background: rgba(102,126,234,0.2);
                color: #a3b1ff;
            }
            .vm-tab:hover:not(.active) { color: #ccc; }

            /* ===== Tab Content ===== */
            .vm-tab-content { display: none; }
            .vm-tab-content.active {
                display: flex;
                flex-direction: column;
            }

            /* ===== Тело модалки — единственный скролл ===== */
            .vm-modal-body {
                flex: 1;
                min-height: 0;
                overflow-y: auto;
                overscroll-behavior: contain;
                /* Отступы гарантируют зазор при любом типе скроллбара
                   (scrollbar-gutter игнорируется для оверлейных полос) */
                padding: 0 8px;
                scrollbar-gutter: stable both-edges;
                scrollbar-width: thin;
                scrollbar-color: rgba(102,126,234,0.35) transparent;
            }
            .vm-modal-body::-webkit-scrollbar { width: 6px; }
            .vm-modal-body::-webkit-scrollbar-track { background: transparent; }
            .vm-modal-body::-webkit-scrollbar-thumb {
                background: rgba(102,126,234,0.35);
                border-radius: 3px;
            }
            .vm-modal-body::-webkit-scrollbar-thumb:hover {
                background: rgba(102,126,234,0.6);
            }
            /* ===== Футер — закреплён внизу, не скроллится ===== */
            .vm-modal-footer {
                flex-shrink: 0;
                margin-top: 10px;
                padding-top: 10px;
                border-top: 1px solid rgba(255,255,255,0.06);
                text-align: center;
            }
            /* ===== Плашка «перезагрузите страницу» — слой поверх панели ===== */
            .vm-reload-banner {
                position: absolute;
                inset: 0;
                z-index: 30;
                display: flex;
                flex-direction: column;
                align-items: center;
                justify-content: center;
                gap: 14px;
                padding: 20px;
                background: rgba(22, 33, 62, 0.78);
                backdrop-filter: blur(3px);
                border-radius: 20px;
                text-align: center;
            }
            .vm-reload-title {
                font-size: 14px;
                font-weight: 700;
                color: #fff;
            }
            .vm-reload-btn {
                padding: 8px 20px;
                border: 1px solid rgba(46,204,113,0.5);
                border-radius: 8px;
                background: rgba(46,204,113,0.2);
                color: #2ecc71;
                font-size: 13px;
                font-weight: 600;
                font-family: inherit;
                cursor: pointer;
                transition: all 0.2s;
            }
            .vm-reload-btn:hover {
                background: rgba(46,204,113,0.35);
                color: #fff;
            }

            /* ===== Inputs & Buttons ===== */
            .vm-input {
                width: 100%;
                padding: 10px 14px;
                background: rgba(0,0,0,0.4);
                border: 1px solid rgba(255,255,255,0.08);
                border-radius: 8px;
                color: #fff;
                font-size: 13px;
                outline: none;
                transition: border-color 0.2s;
                font-family: inherit;
            }
            .vm-input:focus { border-color: rgba(102,126,234,0.5); }
            .vm-input::placeholder { color: #555; }
            select.vm-input { padding: 6px 10px; width: auto; cursor: pointer; }
            select.vm-input option { background: #16213e; color: #fff; }

            .vm-btn {
                padding: 10px 18px;
                border: none;
                border-radius: 8px;
                font-size: 13px;
                font-weight: 600;
                cursor: pointer;
                transition: all 0.2s;
                font-family: inherit;
                white-space: nowrap;
            }
            .vm-btn-primary { background: linear-gradient(135deg, #667eea, #764ba2); color: white; }
            .vm-btn-primary:hover { opacity: 0.85; transform: translateY(-1px); }
            .vm-btn-calm {
                background: rgba(102,126,234,0.18);
                color: #a3b1ff;
                border: 1px solid rgba(102,126,234,0.35);
            }
            .vm-btn-warning { background: #f39c12; color: white; }
            .vm-btn-danger { background: #e74c3c; color: white; }
            .vm-btn-report { background: #f312da;; color: white; }
            .vm-btn-ghost {
                background: rgba(255,255,255,0.05);
                color: #aaa;
                border: 1px solid rgba(255,255,255,0.1);
            }
            .vm-btn-ghost:hover { background: rgba(255,255,255,0.1); color: #fff; }
            .vm-btn-saved {
                background: rgba(125,206,160,0.15) !important;
                color: #7dcea0 !important;
                border-color: rgba(125,206,160,0.4) !important;
            }
            .vm-bulk-section>.vm-btn { padding: 5px; }

            /* ===== List Items ===== */
            .vm-list {
                max-height: 200px;
                overflow-y: auto;
                overscroll-behavior: contain;
                scrollbar-width: thin;
                scrollbar-color: rgba(102,126,234,0.3) transparent;
                margin-bottom: 12px;
                padding: 4px 10px;
                background: rgba(0,0,0,0.2);
                border-radius: 10px;
            }
            .vm-list::-webkit-scrollbar { width: 6px; }
            .vm-list::-webkit-scrollbar-track { background: transparent; }
            .vm-list::-webkit-scrollbar-thumb {
                background: rgba(102,126,234,0.3);
                border-radius: 3px;
            }
            .vm-list-item {
                display: flex;
                flex-direction: row;
                align-items: center;
                justify-content: space-between;
                padding: 8px 12px;
                border-radius: 8px;
                margin-bottom: 4px;
                background: rgba(255,255,255,0.03);
                transition: background 0.2s;
            }
            .vm-list-item:hover { background: rgba(255,255,255,0.06); }
            .vm-list-item-text {
                font-size: 13px;
                word-break: break-all;
                flex: 1;
            }
            .vm-list-item-text strong { color: #a3b1ff; }
            .vm-arrow { color: #555; margin: 0 6px; }

            .vm-delete-btn, .vm-edit-btn {
                border: none;
                width: 28px;
                height: 28px;
                border-radius: 6px;
                cursor: pointer;
                font-size: 14px;
                transition: all 0.2s;
                flex-shrink: 0;
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 0;
            }
            .vm-delete-btn { background: rgba(231,76,60,0.15); color: #e74c3c; }
            .vm-delete-btn:hover { background: rgba(231,76,60,0.3); }
            .vm-edit-btn { background: rgba(102,126,234,0.15); color: #667eea; }
            .vm-edit-btn:hover { background: rgba(102,126,234,0.3); }
            .vm-item-actions { display: flex; flex-direction: row; gap: 4px; flex-shrink: 0; }

            .vm-edit-row {
                display: flex;
                flex-direction: row;
                flex-wrap: wrap;
                gap: 6px;
                padding: 8px 12px;
                border-radius: 8px;
                margin-bottom: 4px;
                background: rgba(102,126,234,0.08);
                border: 1px solid rgba(102,126,234,0.2);
            }
            .vm-edit-row .vm-input { flex: 1; padding: 6px 10px; font-size: 12px; }
            .vm-edit-row .vm-btn { padding: 6px 10px; font-size: 12px; }
            /* Вторая строка редактора профиля: текст + кнопки */
            .vm-edit-row-2 {
                display: flex;
                flex-direction: row;
                gap: 6px;
                width: 100%;
                align-items: center;
            }

            /* ===== Add Row ===== */
            .vm-add-row {
                display: flex;
                flex-direction: row;
                gap: 8px;
                margin-top: 8px;
                position: relative;
            }
            .vm-add-row .vm-input { flex: 1; }
            /* Колонка ID+ник: оба поля одной ширины, как слот ID в строке */
            .vm-add-col {
                display: flex;
                flex-direction: column;
                gap: 6px;
                flex: 1;
                min-width: 0;
            }
            .vm-add-col .vm-input-wrap {
                flex: 1;
                display: flex;
            }
            /* Многострочный текст профиля — во всю высоту строки, сверху вниз.
               Без height:100% — иначе flex не растягивает и высота садится */
            .vm-textarea-fill {
                align-self: stretch;
                min-height: 0;
                resize: none;
                line-height: 1.4;
                scrollbar-width: thin;
                scrollbar-color: rgba(102,126,234,0.35) transparent;
            }
            .vm-textarea-fill::-webkit-scrollbar { width: 6px; }
            .vm-textarea-fill::-webkit-scrollbar-track { background: transparent; }
            .vm-textarea-fill::-webkit-scrollbar-thumb {
                background: rgba(102,126,234,0.35);
                border-radius: 3px;
            }

            /* ===== Settings ===== */
            .vm-setting-row {
                display: flex;
                flex-direction: row;
                align-items: center;
                justify-content: space-between;
                padding: 10px 0;
                border-bottom: 1px solid rgba(255,255,255,0.05);
            }
            .vm-setting-label { font-size: 13px; color: #aaa; flex: 1; }
            .vm-color-input {
                width: 40px; height: 30px;
                border: none; border-radius: 6px;
                cursor: pointer; background: none;
                flex-shrink: 0;
            }

            /* ===== Close btn ===== */
            .vm-head-actions {
                position: absolute;
                top: 5px;
                right: 10px;
                display: flex;
                align-items: center;
                gap: 10px;
                z-index: 1;
            }
            .vm-head-btn {
                background: none;
                border: none;
                color: #666;
                font-size: 16px;
                cursor: pointer;
                transition: color 0.2s;
                line-height: 1;
                padding: 0;
            }
            .vm-head-btn:hover { color: #fff; }
            .vm-close {
                background: none;
                border: none;
                color: #666;
                font-size: 24px;
                cursor: pointer;
                transition: color 0.2s;
                line-height: 1;
                padding: 0;
            }
            .vm-close:hover { color: #fff; }

            /* ===== Footer buttons ===== */
            .vm-footer {
                display: flex;
                flex-direction: row;
                gap: 8px;
                margin-top: 20px;
                flex-wrap: wrap;
            }
            .vm-footer .vm-btn { flex: 1; min-width: 120px; text-align: center; padding: 3px 5px;}

            .vm-donate-link {
                color: #888;
                font-size: 12px;
                text-decoration: none;
                transition: color 0.2s;
            }
            .vm-donate-link:hover {
                color: #ccc;
                text-decoration: underline;
            }

            /* ===== Help ===== */
            .vm-help { font-size: 13px; line-height: 1.7; color: #ccc; }
            .vm-help h3 { color: #fff; margin: 0 0 12px; font-size: 15px; }
            .vm-help p { margin: 0 0 8px; }
            .vm-help ul { padding-left: 18px; margin: 6px 0; }
            .vm-help li { margin-bottom: 4px; }
            .vm-help .vm-code {
                background: rgba(0,0,0,0.3);
                padding: 8px 12px;
                border-radius: 8px;
                font-family: monospace;
                font-size: 12px;
            }
            /* ===== Bulk Add ===== */
            .vm-bulk-toggle {
                margin-top: 10px;
                font-size: 12px;
                color: #667eea;
                background: none;
                border: none;
                cursor: pointer;
                padding: 4px 0;
                text-decoration: underline;
                text-decoration-style: dotted;
                font-family: inherit;
                text-align: center;
            }
            .vm-bulk-toggle:hover { color: #a3b1ff; }
            .vm-bulk-section {
                display: none;
                flex-direction: column;
                gap: 8px;
                margin-top: 10px;
                padding: 14px;
                background: rgba(102,126,234,0.06);
                border: 1px solid rgba(102,126,234,0.2);
                border-radius: 10px;
            }
            .vm-bulk-section.open { display: flex; }
            .vm-bulk-section textarea.vm-input {
                resize: vertical;
                min-height: 100px;
                font-family: monospace;
                font-size: 12px;
                line-height: 1.6;
            }
            
            .vm-bulk-counter {
                font-size: 11px;
                color: #666;
                text-align: right;
                margin-top: -4px;
            }
            .vm-bulk-counter.warn { color: #f39c12; }
            .vm-bulk-counter.limit { color: #e74c3c; }
            .vm-bulk-row {
                display: flex;
                flex-direction: row;
                gap: 8px;
                align-items: center;
            }
            .vm-bulk-row .vm-input { flex: 1; }

            /* ===== Nick color swatch in list ===== */
            .vm-nick-color-dot {
                display: inline-block;
                width: 10px;
                height: 10px;
                border-radius: 50%;
                margin-right: 6px;
                flex-shrink: 0;
                border: 1px solid rgba(255,255,255,0.15);
                vertical-align: middle;
            }
            /* ===== Note dot ===== */
            .vm-note-dot {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 16px;
                height: 16px;
                border-radius: 50%;
                background: rgba(102,126,234,0.25);
                color: #a3b1ff;
                font-size: 10px;
                cursor: pointer;
                margin-left: 6px;
                flex-shrink: 0;
                border: 1px solid rgba(102,126,234,0.3);
                transition: background 0.2s;
                line-height: 1;
            }
            .vm-note-dot:hover { background: rgba(102,126,234,0.45); }
            /* ===== Note panel (inline under list item) ===== */
            .vm-note-panel {
                display: none;
                padding: 8px 12px;
                background: rgba(102,126,234,0.06);
                border-left: 2px solid rgba(102,126,234,0.3);
                border-radius: 0 0 8px 8px;
                margin-top: -4px;
                margin-bottom: 4px;
            }
            .vm-note-panel.open { display: flex; gap: 6px; align-items: flex-start; }
            .vm-note-panel textarea {
                flex: 1;
                min-height: 56px;
                resize: none;
                font-family: inherit;
                font-size: 12px;
                line-height: 1.5;
                padding: 6px 8px;
                background: rgba(0,0,0,0.35);
                border: 1px solid rgba(255,255,255,0.08);
                border-radius: 6px;
                color: #ddd;
                outline: none;
            }
            .vm-note-panel textarea:focus { border-color: rgba(102,126,234,0.5); }
            /* Кнопки редактора заметки: сохранить / удалить — столбиком */
            .vm-note-actions {
                display: flex;
                flex-direction: column;
                gap: 6px;
                flex-shrink: 0;
            }
            .vm-note-actions .vm-btn {
                padding: 5px 10px;
                font-size: 12px;
                border-radius: 6px;
            }

            /* Кнопки действий — появляются при наведении на строку */
            .vm-edit-btn,
            .vm-delete-btn,
            .vm-note-add {
                opacity: 0;
                pointer-events: none;
                transition: opacity 0.15s;
            }
            .vm-list-item:hover .vm-edit-btn,
            .vm-list-item:hover .vm-delete-btn,
            .vm-list-item:hover .vm-note-add {
                opacity: 1;
                pointer-events: auto;
            }

            /* Просмотр заметки — плавно выезжает под строкой */
            .vm-note-view {
                display: grid;
                grid-template-rows: 0fr;
                transition: grid-template-rows 0.25s ease;
            }
            .vm-note-view.open {
                grid-template-rows: 1fr;
            }
            .vm-note-view-inner {
                overflow: hidden;
                min-height: 0;
            }
            .vm-note-view-text {
                padding: 8px 12px;
                background: rgba(102,126,234,0.06);
                border-left: 2px solid rgba(102,126,234,0.3);
                border-radius: 0 0 8px 8px;
                font-size: 12px;
                line-height: 1.5;
                color: #cfd6ff;
                white-space: pre-wrap;
                word-break: break-word;
            }
            .vm-note-save {
                padding: 5px 10px;
                font-size: 12px;
                flex-shrink: 0;
            }
            /* ===== Add row with color picker ===== */
            .vm-add-row-color {
                display: flex;
                flex-direction: row;
                gap: 8px;
                margin-top: 8px;
                align-items: center;
                position: relative;
            }
            .vm-add-row-color .vm-input { flex: 1; }
            .vm-color-pick {
                width: 36px;
                height: 38px;
                border: 1px solid rgba(255,255,255,0.1);
                border-radius: 8px;
                cursor: pointer;
                background: none;
                flex-shrink: 0;
                padding: 2px;
            }
            /* ===== Nick picker (мишень) ===== */
            .vm-input-wrap {
                position: relative;
                display: flex;
                flex: 1;
                min-width: 0;
            }
            .vm-input-wrap .vm-input { width: 100%; padding-right: 32px; }
            .vm-pick-btn {
                position: absolute;
                right: 6px;
                top: 50%;
                transform: translateY(-50%);
                background: none;
                border: none;
                color: #a3b1ff;
                font-size: 15px;
                line-height: 1;
                cursor: pointer;
                opacity: 0.45;
                padding: 2px 4px;
                transition: opacity 0.15s;
            }
            .vm-pick-btn:hover { opacity: 1; }
            .vm-pick-btn.active {
                opacity: 1;
                color: #fff;
                text-shadow: 0 0 8px rgba(102,126,234,0.9);
            }
            .vm-textarea-wrap {
                position: relative;
                width: 100%;
            }
            .vm-textarea-wrap .vm-pick-btn {
                top: 10px;
                transform: none;
            }
            .vm-list-wrap { position: relative; }

            /* ===== Сортировка списков ===== */
            .vm-sort-row {
                display: flex;
                justify-content: flex-end;
                margin-bottom: 8px;
            }
            .vm-sort-select {
                width: auto !important;
                flex: unset;
                padding: 4px 8px !important;
                font-size: 11px;
                background: rgba(0,0,0,0.3) !important;
                cursor: pointer;
            }
            .vm-sort-select option { background: #1a1a2e; color: #e0e0e0; }

            /* Выпадашка языка (своя — нативный select не красится при наведении) */
            .vm-select {
                position: relative;
                flex: unset;
            }
            .vm-select-btn {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                width: 130px;
                padding: 9px 12px;
                background: rgba(0,0,0,0.4);
                border: 1px solid rgba(255,255,255,0.08);
                border-radius: 8px;
                color: #fff;
                font-size: 13px;
                font-family: inherit;
                cursor: pointer;
            }
            .vm-select-caret {
                opacity: 0.5;
                font-size: 10px;
            }
            .vm-select-list {
                position: absolute;
                right: 0;
                top: calc(100% + 4px);
                z-index: 20;
                min-width: 100%;
                background: #1a1a2e;
                border: 1px solid rgba(255,255,255,0.12);
                border-radius: 8px;
                padding: 4px;
                box-shadow: 0 10px 30px rgba(0,0,0,0.45);
                display: flex;
                flex-direction: column;
                gap: 2px;
            }
            .vm-select-list[hidden] { display: none; }
            .vm-select-item {
                background: none;
                border: none;
                color: #888;
                text-align: left;
                padding: 7px 10px;
                border-radius: 6px;
                cursor: pointer;
                font-size: 13px;
                font-family: inherit;
                transition: background 0.15s, color 0.15s;
            }
            .vm-select-item:hover {
                background: rgba(102,126,234,0.35);
                color: #fff;
            }
            .vm-select-item.selected {
                background: rgba(102,126,234,0.22);
                color: #a3b1ff;
            }

            /* ===== Ссылка на профиль в списке ===== */
            .vm-profile-link {
                color: #a3b1ff;
                cursor: pointer;
                text-decoration: none;
            }
            .vm-profile-link:hover {
                text-decoration: underline;
                color: #c3ccff;
            }
            /* Иконка связи ника с профилем */
            .vm-link-mark {
                font-size: 10px;
                opacity: 0.55;
                margin-left: 4px;
                vertical-align: middle;
            }
            /* Всплывающее описание иконки связи */
            .vm-link-tip {
                position: fixed;
                z-index: 2147483646;
                pointer-events: none;
                display: none;
                max-width: 320px;
                padding: 6px 10px;
                background: rgba(22, 33, 62, 0.97);
                border: 1px solid rgba(102,126,234,0.4);
                border-radius: 8px;
                color: #cfd6ff;
                font-size: 11px;
                line-height: 1.4;
                white-space: nowrap;
                box-shadow: 0 6px 20px rgba(0,0,0,0.4);
            }
            .vm-pick-banner {
                position: absolute;
                inset: 0;
                display: flex;
                align-items: center;
                justify-content: center;
                text-align: center;
                padding: 10px 14px;
                background: rgba(22, 33, 62, 0.88);
                border: 1px dashed rgba(102,126,234,0.45);
                border-radius: 10px;
                color: #a3b1ff;
                font-size: 12px;
                font-weight: 600;
                z-index: 5;
                pointer-events: none;
            }
            .vm-pick-banner[hidden] { display: none; }
            .vm-pick-preview {
                position: fixed;
                z-index: 2147483646;
                pointer-events: none;
                max-width: 320px;
                padding: 5px 10px;
                background: rgba(22, 33, 62, 0.95);
                border: 1px solid rgba(102,126,234,0.55);
                border-radius: 8px;
                color: #fff;
                font-size: 12px;
                font-weight: 600;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                display: none;
                box-shadow: 0 4px 16px rgba(0,0,0,0.4);
            }
            /* ===== Preset labels dropdown ===== */
            .vm-presets-wrap {
                position: relative;
                margin-top: 6px;
            }
            .vm-presets-btn {
                font-size: 11px;
                color: #667eea;
                background: none;
                border: none;
                cursor: pointer;
                padding: 2px 0;
                font-family: inherit;
                text-decoration: underline;
                text-decoration-style: dotted;
            }
            .vm-presets-btn:hover { color: #a3b1ff; }
            .vm-presets-list {
                display: none;
                position: absolute;
                left: 0;
                bottom: 22px;
                z-index: 10;
                background: #1e1e2e;
                border: 1px solid rgba(102,126,234,0.3);
                border-radius: 8px;
                padding: 4px;
                min-width: 180px;
                box-shadow: 0 8px 24px rgba(0,0,0,0.5);
            }
            .vm-presets-list.open { display: block; }
            .vm-preset-item {
                display: flex;
                align-items: center;
                gap: 8px;
                padding: 6px 10px;
                border-radius: 6px;
                cursor: pointer;
                font-size: 12px;
                color: #ddd;
                transition: background 0.15s;
            }
            .vm-preset-item:hover { background: rgba(102,126,234,0.15); }

            /* ===== Update banner ===== */
            .vm-update-banner {
                /* слой поверх всей шапки: перекрывает заголовок и кнопки */
                position: absolute;
                inset: 0;
                z-index: 5;
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                padding: 10px 14px;
                background: #162a20;
                border: 1px solid rgba(46,204,113,0.35);
                border-radius: 10px;
                font-size: 12px;
                color: #2ecc71;
                animation: vm-update-glow 2s ease-in-out infinite;
            }
            @keyframes vm-update-glow {
                0%, 100% { border-color: rgba(46,204,113,0.35); }
                50% { border-color: rgba(46,204,113,0.7); }
            }
            .vm-update-banner span { flex: 1; }
            .vm-update-btn {
                padding: 4px 12px;
                border: 1px solid rgba(46,204,113,0.5);
                border-radius: 6px;
                background: rgba(46,204,113,0.15);
                color: #2ecc71;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
                font-family: inherit;
                white-space: nowrap;
                transition: background 0.2s;
            }
            .vm-update-btn:hover { background: rgba(46,204,113,0.3); }

            /* ===== Search ===== */
            .vm-search-wrap {
                position: relative;
                margin-bottom: 8px;
            }
            .vm-search-wrap::before {
                content: "🔍";
                position: absolute;
                left: 10px;
                top: 50%;
                transform: translateY(-50%);
                font-size: 12px;
                pointer-events: none;
            }
            .vm-search {
                width: 100%;
                padding: 8px 32px 8px 32px;
                background: rgba(0,0,0,0.4);
                border: 1px solid rgba(255,255,255,0.08);
                border-radius: 8px;
                color: #fff;
                font-size: 12px;
                outline: none;
                transition: border-color 0.2s;
                font-family: inherit;
            }
            .vm-search:focus { border-color: rgba(102,126,234,0.5); }
            .vm-search::placeholder { color: #555; }
            .vm-search-clear {
                position: absolute;
                right: 8px;
                top: 50%;
                transform: translateY(-50%);
                background: none;
                border: none;
                color: #555;
                font-size: 14px;
                cursor: pointer;
                padding: 0;
                line-height: 1;
                display: none;
            }
            .vm-search-clear.visible { display: block; }
            .vm-search-clear:hover { color: #fff; }
            .vm-search-count {
                font-size: 11px;
                color: #555;
                text-align: right;
                margin-top: -4px;
                margin-bottom: 4px;
                min-height: 14px;
            }

        `;
    shadow.appendChild(style);

    // ===== Изоляция скролла: над UI колесо/палец не крутят сайт =====
    // Внутренняя прокрутка (модалка, списки) при этом продолжает работать.
    function findUiScroller(el, dy) {
      while (el) {
        if (el.nodeType === Node.ELEMENT_NODE) {
          const cs = getComputedStyle(el);
          if (
            (cs.overflowY === "auto" || cs.overflowY === "scroll") &&
            el.scrollHeight > el.clientHeight + 1
          ) {
            // dy === null — touch, направление неизвестно
            if (dy === null) return true;
            const atTop = el.scrollTop <= 0;
            const atBottom =
              el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
            if ((dy < 0 && !atTop) || (dy > 0 && !atBottom)) return true;
          }
        }
        el = el.parentElement;
      }
      return false;
    }
    function blockSiteScroll(e) {
      const dy = e.type === "wheel" ? e.deltaY : null;
      if (e.type === "wheel" && dy === 0) return;
      if (findUiScroller(e.target, dy)) return;
      e.preventDefault();
      e.stopPropagation();
    }
    shadow.addEventListener("wheel", blockSiteScroll, { passive: false });
    shadow.addEventListener("touchmove", blockSiteScroll, { passive: false });

    // ===== FAB =====
    const fab = document.createElement("button");
    fab.className = "vm-fab";
    fab.textContent = "💀";
    fab.title = "Universal Marker";
    fab.style.opacity = String((DATA.settings.fabOpacity || 100) / 100);
    shadow.appendChild(fab);

    // Якорь FAB в DOM страницы: для магнитной стыковки с FAB другого скрипта.
    // Свой FAB в Shadow DOM другому скрипту не виден — зеркалим позицию сюда.
    const oldAnchor = document.querySelector(".vm-fab-anchor");
    if (oldAnchor) oldAnchor.remove();
    const fabAnchor = document.createElement("div");
    fabAnchor.className = "vm-fab-anchor";
    fabAnchor.setAttribute("aria-hidden", "true");
    fabAnchor.style.cssText =
      "position:fixed;left:0;top:0;width:0;height:0;pointer-events:none;opacity:0;z-index:-1;";
    document.documentElement.appendChild(fabAnchor);
    function syncFabAnchor() {
      const r = fab.getBoundingClientRect();
      fabAnchor.style.left = r.left + "px";
      fabAnchor.style.top = r.top + "px";
      fabAnchor.style.width = r.width + "px";
      fabAnchor.style.height = r.height + "px";
    }
    // Магнитная стыковка: вертикаль и горизонталь. Чужой FAB виден через его
    // якорь в DOM страницы; притягиваем только к нему. Отстыковка — увести в сторону.
    function snapFabToOther(p) {
      const other = document.querySelector(".dh-fab-anchor");
      if (!other) return p;
      const o = other.getBoundingClientRect();
      if (o.width < 4 || o.height < 4) return p;
      const w = fab.offsetWidth || 30;
      const h = fab.offsetHeight || 24;
      const gap = 8;
      const radius = 36;
      const cands = [
        { x: o.right + gap, y: o.top + (o.height - h) / 2 },           // справа
        { x: o.left - gap - w, y: o.top + (o.height - h) / 2 },        // слева
        { x: o.left + (o.width - w) / 2, y: o.bottom + gap },          // снизу
        { x: o.left + (o.width - w) / 2, y: o.top - gap - h },         // сверху
      ];
      let best = null;
      let bestD = Infinity;
      for (const c of cands) {
        const cc = clampFabPos(c.x, c.y);
        const d = (cc.x - p.x) * (cc.x - p.x) + (cc.y - p.y) * (cc.y - p.y);
        if (d < bestD) { bestD = d; best = cc; }
      }
      if (best && bestD <= radius * radius) return best;
      return p;
    }

    // ===== Overlay =====
    const overlay = document.createElement("div");
    overlay.className = "vm-overlay";
    shadow.appendChild(overlay);

    // ===== Modal =====
    const modal = document.createElement("div");
    modal.className = "vm-modal";
    modal.innerHTML = `
            <div class="vm-header">
                <div id="vmUpdateBanner" class="vm-update-banner" style="display:none;">
                    <span id="vmUpdateText"></span>
                    <button id="vmUpdateBtn" class="vm-update-btn">${t("upd.update")}</button>
                </div>
                <div class="vm-head-actions">
                    <button class="vm-head-btn" id="vmRefresh" title="${t("head.refresh")}">🔄</button>
                    <button class="vm-head-btn" id="vmReport" title="${t("head.report")}">🐛</button>
                    <button class="vm-close">&times;</button>
                </div>
                <h2>💀 Universal Marker <span class="vm-domain">${escapeHtml(DOMAIN)}</span><span class="vm-ver" id="vmHeaderVersion"></span></h2>
            </div>

            <div class="vm-tabs">
                <button class="vm-tab active" data-tab="nicks">${t("tab.nicks")}</button>
                <button class="vm-tab" data-tab="profiles">${t("tab.profiles")}</button>
                <button class="vm-tab" data-tab="settings">${t("tab.settings")}</button>
            </div>

            <div class="vm-modal-body">
            <div class="vm-tab-content active" data-tab="nicks">
                <div class="vm-search-wrap">
                    <input class="vm-search" id="vmNickSearch" placeholder="${t("search.nicks")}">
                    <button class="vm-search-clear" id="vmNickSearchClear">✕</button>
                </div>
                <div class="vm-search-count" id="vmNickSearchCount"></div>
                <div class="vm-sort-row">
                    <select class="vm-input vm-sort-select" id="vmNickSort">
                        <option value="date-desc">${t("sort.newFirst")}</option>
                        <option value="date-asc">${t("sort.oldFirst")}</option>
                        <option value="name-asc">${t("sort.nameAsc")}</option>
                        <option value="name-desc">${t("sort.nameDesc")}</option>
                    </select>
                </div>
                <div class="vm-list-wrap">
                    <div class="vm-list" id="vmNickList"></div>
                    <div class="vm-pick-banner" id="vmPickBanner" hidden></div>
                </div>
                <div class="vm-add-row-color">
                    <div class="vm-input-wrap">
                        <input class="vm-input" id="vmNewNick" placeholder="${t("ph.nick")}">
                        <button type="button" class="vm-pick-btn" id="vmPickSingle" title="${t("pick.icon")}">⌖</button>
                    </div>
                    <input class="vm-input" id="vmNewLabel" placeholder="${t("ph.label")}">
                    <input type="color" class="vm-color-pick" id="vmNewNickColor" title="${t("nick.colorTitle")}">
                    <button class="vm-btn vm-btn-primary" id="vmAddNick">+</button>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;margin-top:6px;">
                    <div class="vm-presets-wrap">
                        <button class="vm-presets-btn" id="vmPresetsBtn">${t("presets.btn")}</button>
                        <div class="vm-presets-list" id="vmPresetsList"></div>
                    </div>
                    <button class="vm-bulk-toggle" id="vmBulkToggle">▼ ${t("bulk.toggle")}</button>
                </div>
                <div class="vm-bulk-section" id="vmBulkSection">
                    <div class="vm-bulk-row">
                        <input class="vm-input" id="vmBulkLabel" placeholder="${t("bulk.labelPh")}">
                        <input type="color" class="vm-color-pick" id="vmBulkColor" title="${t("title.color")}">
                    </div>
                    <div class="vm-textarea-wrap">
                        <textarea class="vm-input" id="vmBulkNicks" placeholder="${t("bulk.nicksPh")}" rows="6"></textarea>
                        <button type="button" class="vm-pick-btn" id="vmPickBulk" title="${t("pick.iconBulk")}">⌖</button>
                    </div>
                    <div class="vm-bulk-counter" id="vmBulkCounter">0 / 100</div>
                    <button class="vm-btn vm-btn-primary" id="vmBulkAdd">${t("bulk.addBtn")}</button>
                </div>
            </div>

            <div class="vm-tab-content" data-tab="profiles">
                <div class="vm-search-wrap">
                    <input class="vm-search" id="vmProfSearch" placeholder="${t("search.profiles")}">
                    <button class="vm-search-clear" id="vmProfSearchClear">✕</button>
                </div>
                <div class="vm-search-count" id="vmProfSearchCount"></div>
                <div class="vm-sort-row">
                    <select class="vm-input vm-sort-select" id="vmProfSort">
                        <option value="date-desc">${t("sort.newFirst")}</option>
                        <option value="date-asc">${t("sort.oldFirst")}</option>
                        <option value="name-asc">${t("sort.nameAsc")}</option>
                        <option value="name-desc">${t("sort.nameDesc")}</option>
                        <option value="id-asc">${t("sort.idAsc")}</option>
                        <option value="id-desc">${t("sort.idDesc")}</option>
                    </select>
                </div>
                <div class="vm-list-wrap">
                    <div class="vm-list" id="vmProfileList"></div>
                </div>
                <div class="vm-add-row">
                    <div class="vm-add-col">
                        <input class="vm-input" id="vmNewProfId" placeholder="${t("ph.userId")}">
                        <div class="vm-input-wrap">
                            <input class="vm-input" id="vmNewProfNick" placeholder="${t("ph.nick")}">
                            <button type="button" class="vm-pick-btn" id="vmPickProfNick" title="${t("pick.icon")}">⌖</button>
                        </div>
                    </div>
                    <textarea class="vm-input vm-textarea-fill" id="vmNewProfText" placeholder="${t("ph.msgText")}"></textarea>
                    <button class="vm-btn vm-btn-primary" id="vmAddProf">+</button>
                </div>
                <button class="vm-btn vm-btn-ghost" id="vmRememberSite" style="margin-top:6px;width:100%;">${t("prof.rememberSite")}</button>
                <div class="vm-presets-wrap" style="margin-top:6px;">
                    <button class="vm-presets-btn" id="vmProfPresetsBtn">${t("presets.btn")}</button>
                    <div class="vm-presets-list" id="vmProfPresetsList"></div>
                </div>
                <div id="vmSteamQuickAdd" style="display:none;margin-top:8px;">
                    <div style="padding:10px 12px;background:rgba(23,111,158,0.12);border:1px solid rgba(23,111,158,0.3);border-radius:10px;">
                        <div style="font-size:12px;color:#5dade2;margin-bottom:8px;">${t("steam.auto")}</div>
                        <div style="font-size:11px;color:#666;margin-bottom:8px;" id="vmSteamDetectedId"></div>
                        <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px;">
                            <input class="vm-input" id="vmSteamQuickText" placeholder="${t("steam.profilePh")}" style="flex:1;">
                            <button class="vm-btn vm-btn-primary" id="vmSteamQuickBtn">${t("steam.addProfile")}</button>
                        </div>
                        <div style="border-top:1px solid rgba(23,111,158,0.2);padding-top:8px;">
                            <div style="font-size:11px;color:#666;margin-bottom:6px;" id="vmSteamNickInfo"></div>
                            <div id="vmSteamNickRow" style="display:none;flex-direction:row;gap:8px;align-items:center;">
                                <input class="vm-input" id="vmSteamNickLabel" placeholder="${t("steam.nickPh")}" style="flex:1;">
                                <input type="color" class="vm-color-pick" id="vmSteamNickColor" title="${t("title.color")}" style="width:36px;height:32px;flex-shrink:0;">
                                <button class="vm-btn vm-btn-primary" id="vmSteamNickBtn">${t("steam.addNick")}</button>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <div class="vm-tab-content" data-tab="settings">
                <div class="vm-setting-row">
                    <span class="vm-setting-label">${t("set.lang")}</span>
                    <div class="vm-select" id="vmLang">
                        <button type="button" class="vm-select-btn" id="vmLangBtn">
                            <span id="vmLangLabel"></span>
                            <span class="vm-select-caret">▾</span>
                        </button>
                        <div class="vm-select-list" id="vmLangList" hidden>
                            <button type="button" class="vm-select-item" data-lang="en">English</button>
                            <button type="button" class="vm-select-item" data-lang="ru">Русский</button>
                        </div>
                    </div>
                </div>
                <div class="vm-setting-row">
                    <span class="vm-setting-label">${t("set.nickColor")}</span>
                    <input type="color" class="vm-color-input" id="vmNickColor" value="${DATA.settings.nickColor}">
                </div>
                <div class="vm-setting-row">
                    <span class="vm-setting-label">${t("set.centerColor")}</span>
                    <input type="color" class="vm-color-input" id="vmCenterColor" value="${DATA.settings.centerColor}">
                </div>
                <div class="vm-setting-row">
                    <span class="vm-setting-label">${t("set.border")}</span>
                    <input type="color" class="vm-color-input" id="vmCenterBorder" value="${DATA.settings.centerBorder}">
                </div>
                <div class="vm-setting-row">
                    <span class="vm-setting-label">${t("set.fontSize")}</span>
                    <input class="vm-input" id="vmCenterSize" value="${DATA.settings.centerSize}" style="width:80px;flex:unset;">
                </div>
                <div class="vm-setting-row">
                    <span class="vm-setting-label">${t("set.showForever")}</span>
                    <input type="checkbox" id="vmShowForever" ${DATA.settings.showForever ? "checked" : ""}>
                </div>
                <div class="vm-setting-row">
                    <span class="vm-setting-label">${t("set.autoHide")}</span>
                    <input class="vm-input" type="number" id="vmAutoHideSec" min="1" max="600" value="${DATA.settings.autoHideSeconds}" style="width:80px;flex:unset;" ${DATA.settings.showForever ? "disabled" : ""}>
                </div>
                <div class="vm-setting-row">
                    <span class="vm-setting-label">${t("set.dvdMode")}</span>
                    <input type="checkbox" id="vmDvdMode" ${DATA.settings.dvdMode ? "checked" : ""} ${DATA.settings.showForever ? "" : "disabled"}>
                </div>
                <div class="vm-setting-row">
                    <span class="vm-setting-label">${t("set.dvdSpeed")}</span>
                    <input type="range" id="vmDvdSpeed" min="40" max="600" value="${DATA.settings.dvdSpeed}" style="width:120px;flex:unset;" ${DATA.settings.showForever && DATA.settings.dvdMode ? "" : "disabled"}>
                </div>
                <div class="vm-setting-row">
                    <span class="vm-setting-label">${t("set.fabOpacity")}</span>
                    <input type="range" id="vmFabOpacity" min="15" max="100" value="${DATA.settings.fabOpacity}" style="width:120px;flex:unset;">
                </div>
                <div class="vm-setting-row" style="border-bottom:none;">
                    <span class="vm-setting-label">${t("set.patterns")}</span>
                </div>
                <textarea class="vm-input vm-textarea-fill" id="vmPatterns" rows="3" style="height:130px;margin-top:6px;">${(DATA.settings.userIdPatterns || []).join("\n")}</textarea>
                <div class="vm-setting-row" style="border-bottom:none;margin-top:14px;">
                    <span class="vm-setting-label">${t("set.version")} <strong style="color:#a3b1ff;" id="vmCurrentVersion"></strong></span>
                    <button class="vm-btn vm-btn-ghost" id="vmCheckUpdate" style="font-size:11px;padding:4px 10px;">${t("upd.check")}</button>
                </div>
                <div class="vm-setting-row" style="border-bottom:none;margin-top:14px;">
                    <span class="vm-setting-label">${t("set.exportImport")}</span>
                    <div style="display:flex;gap:6px;">
                        <button class="vm-btn vm-btn-calm" id="vmExportAll">${t("set.export")}</button>
                        <button class="vm-btn vm-btn-warning" id="vmImportAll">${t("set.import")}</button>
                    </div>
                </div>
            </div>
            </div>

            <div class="vm-modal-footer">
                <a class="vm-donate-link" href="https://vidrimers.online/donate" target="_blank" rel="noopener">${t("donate")}</a>
                <span style="opacity:0.4;margin:0 6px">·</span>
                <a class="vm-donate-link" id="vmHelpLink" href="#" style="cursor:pointer">${t("ui.help")}</a>
                <span style="opacity:0.4;margin:0 6px">·</span>
                <a class="vm-donate-link" id="vmLicenseLink" href="#" style="cursor:pointer">${t("ui.license")}</a>
            </div>
        `;
    shadow.appendChild(modal);

    // ========== DRAG: перетаскивание окна за заголовок ==========
    function clampWinPos(x, y) {
      const w = modal.offsetWidth || 520;
      const h = modal.offsetHeight || 300;
      const maxX = Math.max(8, window.innerWidth - w - 8);
      const maxY = Math.max(8, window.innerHeight - h - 8);
      return {
        x: Math.min(Math.max(8, x), maxX),
        y: Math.min(Math.max(8, y), maxY),
      };
    }

    function applyWinPos() {
      const saved = DATA.settings.winPos;
      let pos;
      if (saved && saved.xPct != null) {
        // проценты от размера окна браузера — переживает другой монитор
        pos = clampWinPos(
          Math.round((saved.xPct / 100) * window.innerWidth),
          Math.round((saved.yPct / 100) * window.innerHeight)
        );
      } else {
        pos = clampWinPos(window.innerWidth - 520 - 120, Math.round(window.innerHeight * 0.12));
      }
      modal.style.left = pos.x + "px";
      modal.style.top = pos.y + "px";
    }

    function saveWinPos() {
      const x = parseInt(modal.style.left, 10) || 0;
      const y = parseInt(modal.style.top, 10) || 0;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      DATA.settings.winPos = { xPct: (x / w) * 100, yPct: (y / h) * 100 };
      saveData(DATA);
    }

    function initDrag() {
      // тянем за шапку-тайтлбар; крестик — только клик
      const bar = modal.querySelector(".vm-header");
      if (!bar) return;
      let dragging = false;
      let startX = 0;
      let startY = 0;
      let origX = 0;
      let origY = 0;

      const onMove = (e) => {
        if (!dragging) return;
        e.preventDefault();
        const p = clampWinPos(origX + (e.clientX - startX), origY + (e.clientY - startY));
        modal.style.left = p.x + "px";
        modal.style.top = p.y + "px";
      };

      const onUp = () => {
        if (!dragging) return;
        dragging = false;
        saveWinPos();
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };

      bar.addEventListener("pointerdown", (e) => {
        // не тащить по кнопкам внутри заголовка
        if (e.target.closest(".vm-head-btn, .vm-close")) return;
        dragging = true;
        startX = e.clientX;
        startY = e.clientY;
        origX = parseInt(modal.style.left, 10) || modal.offsetLeft || 0;
        origY = parseInt(modal.style.top, 10) || modal.offsetTop || 0;
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    }

    applyWinPos();
    initDrag();
    // при resize окна браузера — поджимаем позиции, чтобы элементы не остались за краем
    uiResizeHandler = () => {
      if (modal.classList.contains("open")) applyWinPos();
      applyFabPos();
    };
    window.addEventListener("resize", uiResizeHandler);

    // ========== DRAG: перетаскивание FAB ==========
    let fabDragged = false; // клик после перетаскивания не открывает панель

    function clampFabPos(x, y) {
      const w = fab.offsetWidth || 30;
      const h = fab.offsetHeight || 24;
      const maxX = Math.max(8, window.innerWidth - w - 8);
      const maxY = Math.max(8, window.innerHeight - h - 8);
      return {
        x: Math.min(Math.max(8, x), maxX),
        y: Math.min(Math.max(8, y), maxY),
      };
    }

    function applyFabPos() {
      const saved = DATA.settings.fabPos;
      if (!saved || saved.xPct == null) {
        // дефолт — левый нижний угол (как в CSS)
        fab.style.left = "24px";
        fab.style.top = "auto";
        fab.style.bottom = "24px";
        syncFabAnchor();
        return;
      }
      const x = Math.round((saved.xPct / 100) * window.innerWidth);
      const y = Math.round((saved.yPct / 100) * window.innerHeight);
      const p = clampFabPos(x, y);
      fab.style.left = p.x + "px";
      fab.style.top = p.y + "px";
      fab.style.bottom = "auto";
      syncFabAnchor();
    }

    function saveFabPos() {
      const x = parseInt(fab.style.left, 10) || 0;
      const y = parseInt(fab.style.top, 10) || 0;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      DATA.settings.fabPos = { xPct: (x / w) * 100, yPct: (y / h) * 100 };
      saveData(DATA);
    }

    function initFabDrag() {
      let dragging = false;
      let moved = false;
      let startX = 0;
      let startY = 0;
      let origX = 0;
      let origY = 0;

      const onMove = (e) => {
        if (!dragging) return;
        e.preventDefault();
        const dx = e.clientX - startX;
        const dy = e.clientY - startY;
        if (Math.abs(dx) > 3 || Math.abs(dy) > 3) moved = true;
        let p = clampFabPos(origX + dx, origY + dy);
        p = snapFabToOther(p);
        fab.style.left = p.x + "px";
        fab.style.top = p.y + "px";
        fab.style.bottom = "auto";
        syncFabAnchor();
      };

      const onUp = () => {
        if (!dragging) return;
        dragging = false;
        if (moved) {
          saveFabPos();
          syncFabAnchor();
          fabDragged = true;
          // страховка: если click после перетаскивания не пришёл — сбрасываем флаг
          setTimeout(() => { fabDragged = false; }, 500);
        }
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };

      fab.addEventListener("pointerdown", (e) => {
        dragging = true;
        moved = false;
        startX = e.clientX;
        startY = e.clientY;
        origX = parseInt(fab.style.left, 10) || fab.offsetLeft || 24;
        origY =
          fab.style.top !== "auto" && fab.style.top
            ? parseInt(fab.style.top, 10) || 24
            : window.innerHeight - (fab.offsetHeight || 24) - 24;
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });
    }

    applyFabPos();
    initFabDrag();

    // ========== FAB: восстановление на YouTube и других SPA ==========
    // YouTube пересоздаёт DOM при навигации и может удалять наш host-элемент
    uiFabObserver = new MutationObserver(() => {
      if (!document.documentElement.contains(host)) {
        document.documentElement.appendChild(host);
      }
      if (!document.documentElement.contains(fabAnchor)) {
        document.documentElement.appendChild(fabAnchor);
      }
    });
    uiFabObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });

    // ========== TOAST (внутри Shadow DOM) ==========
    function showToast(msg, isError = false) {
      const old = shadow.querySelector(".vm-toast");
      if (old) old.remove();
      const el = document.createElement("div");
      el.className = "vm-toast" + (isError ? " error" : "");
      el.textContent = msg;
      shadow.appendChild(el);
      requestAnimationFrame(() => el.classList.add("show"));
      setTimeout(() => {
        el.classList.remove("show");
        setTimeout(() => el.remove(), 300);
      }, 3000);
    }

    // ========== EVENTS ==========
    fab.onclick = () => {
      // после перетаскивания клик не трогает панель
      if (fabDragged) { fabDragged = false; return; }
      // тумблер: открыть / закрыть
      if (modal.classList.contains("open")) closeModal();
      else openModal();
    };
    modal.querySelector(".vm-close").onclick = () => closeModal();
    // overlay.onclick убран — модалка закрывается только крестиком

    // Search — nicks
    const nickSearch = modal.querySelector("#vmNickSearch");
    const nickSearchClear = modal.querySelector("#vmNickSearchClear");
    // Сортировка списков
    const nickSortSel = modal.querySelector("#vmNickSort");
    const profSortSel = modal.querySelector("#vmProfSort");
    nickSortSel.value = DATA.settings.nickSort || "date-desc";
    profSortSel.value = DATA.settings.profSort || "date-desc";
    nickSortSel.onchange = () => {
      DATA.settings.nickSort = nickSortSel.value;
      saveData(DATA);
      renderLists();
    };
    profSortSel.onchange = () => {
      DATA.settings.profSort = profSortSel.value;
      saveData(DATA);
      renderLists();
    };
    nickSearch.oninput = () => {
      nickSearchClear.classList.toggle("visible", nickSearch.value.length > 0);
      renderLists();
    };
    nickSearchClear.onclick = () => {
      nickSearch.value = "";
      nickSearchClear.classList.remove("visible");
      renderLists();
      nickSearch.focus();
    };

    // Search — profiles
    const profSearch = modal.querySelector("#vmProfSearch");
    const profSearchClear = modal.querySelector("#vmProfSearchClear");
    profSearch.oninput = () => {
      profSearchClear.classList.toggle("visible", profSearch.value.length > 0);
      renderLists();
    };
    profSearchClear.onclick = () => {
      profSearch.value = "";
      profSearchClear.classList.remove("visible");
      renderLists();
      profSearch.focus();
    };

    function openModal() {
      overlay.classList.add("open");
      modal.classList.add("open");
      DATA.settings.uiOpen = true;
      saveData(DATA);
      renderLists();
      checkForUpdates();
    }
    function closeModal() {
      if (typeof stopPick === "function") stopPick(true);
      overlay.classList.remove("open");
      modal.classList.remove("open");
      DATA.settings.uiOpen = false;
      saveData(DATA);
    }

    // ========== STEAM QUICK ADD ==========
    (function initSteamQuickAdd() {
      // Работаем только на steamcommunity.com
      if (!location.hostname.includes("steamcommunity.com")) return;

      // g_rgProfileData — данные профиля который открыт (не твои)
      let profileData = null;
      try { profileData = unsafeWindow.g_rgProfileData || null; } catch (e) {}
      if (!profileData || !profileData.steamid) return;

      const steamId64 = profileData.steamid;
      const currentNick = profileData.personaname || null;
      const profileUrl = `https://steamcommunity.com/profiles/${steamId64}/`;

      const quickBlock = modal.querySelector("#vmSteamQuickAdd");
      const idLabel = modal.querySelector("#vmSteamDetectedId");
      const quickText = modal.querySelector("#vmSteamQuickText");
      const quickBtn = modal.querySelector("#vmSteamQuickBtn");
      const nickInfo = modal.querySelector("#vmSteamNickInfo");
      const nickRow = modal.querySelector("#vmSteamNickRow");
      const nickLabel = modal.querySelector("#vmSteamNickLabel");
      const nickColor = modal.querySelector("#vmSteamNickColor");
      const nickBtn = modal.querySelector("#vmSteamNickBtn");

      if (!quickBlock) return;

      idLabel.textContent = `SteamID64: ${steamId64}`;
      quickBlock.style.display = "block";

      if (currentNick && nickInfo && nickRow && nickColor) {
        nickInfo.textContent = t("steam.currentNick", { nick: currentNick });
        nickInfo.style.color = "#a3b1ff";
        nickColor.value = DATA.settings.nickColor;
        nickRow.style.display = "flex";
      }

      function switchTab(tabName) {
        modal.querySelectorAll(".vm-tab").forEach((el) => el.classList.remove("active"));
        modal.querySelectorAll(".vm-tab-content").forEach((el) => el.classList.remove("active"));
        modal.querySelector(`.vm-tab[data-tab='${tabName}']`).classList.add("active");
        modal.querySelector(`.vm-tab-content[data-tab='${tabName}']`).classList.add("active");
        uiActiveTab = tabName;
      }

      // ── Добавить профиль ──
      quickBtn.onclick = () => {
        const text = quickText.value.trim();
        if (!text) return showToast(t("toast.needProfileLabel"), true);
        const exists = !!DATA.profileMessages[steamId64];
        const prev = getProfData(steamId64);
        DATA.profileMessages[steamId64] = {
          msg: text,
          nick: prev && prev.nick ? prev.nick : currentNick || "",
          createdAt:
            prev && prev.createdAt !== undefined ? prev.createdAt : Date.now(),
        };
        saveData(DATA);
        quickText.value = "";
        renderLists();
        syncCenterMsg();
        switchTab("profiles");
        showToast(exists ? t("toast.profileUpdated") : t("toast.profileAdded"));
      };

      // ── Добавить ник (с steamId64 для мониторинга + заметка со ссылкой) ──
      if (nickBtn) {
        nickBtn.onclick = () => {
          if (!currentNick) return showToast(t("toast.nickUnavailable"), true);
          const label = nickLabel.value.trim();
          if (!label) return showToast(t("toast.needNickLabel"), true);
          const color = nickColor.value;
          const exists = Object.keys(DATA.nicknames).some(
            (k) => k === currentNick
          );
          const oldNote = exists ? ((getNickData(currentNick) || {}).note || "") : "";
          // Если в заметке ещё нет ссылки — добавляем
          const note = oldNote.includes(profileUrl)
            ? oldNote
            : (oldNote ? oldNote + "\n" + profileUrl : profileUrl);
          const prevNick = getNickData(currentNick);
          DATA.nicknames[currentNick] = {
            label,
            color,
            note,
            steamId64,
            createdAt:
              prevNick && prevNick.createdAt !== undefined
                ? prevNick.createdAt
                : Date.now(),
          };
          saveData(DATA);
          pattern = buildPattern();
          nickLabel.value = "";
          renderLists();
          switchTab("nicks");
          showToast(exists ? t("toast.labelUpdated", { nick: currentNick }) : t("toast.nickAddedNamed", { nick: currentNick }));
        };
      }
    })();

    // ========== ПРОВЕРКА ОБНОВЛЕНИЙ ==========
    const CURRENT_VERSION = (typeof GM_info !== "undefined" && GM_info.script && GM_info.script.version) || "2026.12.21"; // берётся из @version шапки
    const UPDATE_URL =
      "https://raw.githubusercontent.com/Vidrimers/Universal-marker/refs/heads/master/universal.user.js";
    const INSTALL_URL =
      "https://raw.githubusercontent.com/Vidrimers/Universal-marker/refs/heads/master/universal.user.js";
    const UPDATE_CHECK_KEY = "vm_update_last_check";
    const UPDATE_CHECK_INTERVAL = 24 * 60 * 60 * 1000; // раз в сутки

    function parseVersion(str) {
      // "6.5.1" → [6, 5, 1]
      return str.trim().split(".").map(Number);
    }

    function isNewer(remote, current) {
      const r = parseVersion(remote);
      const c = parseVersion(current);
      for (let i = 0; i < Math.max(r.length, c.length); i++) {
        const rv = r[i] || 0,
          cv = c[i] || 0;
        if (rv > cv) return true;
        if (rv < cv) return false;
      }
      return false;
    }

    function showUpdateBanner(remoteVersion) {
      try {
        const banner = modal.querySelector("#vmUpdateBanner");
        const text = modal.querySelector("#vmUpdateText");
        const btn = modal.querySelector("#vmUpdateBtn");
        if (!banner || !text || !btn) return; // защита от null
        text.textContent = t("upd.available", { a: CURRENT_VERSION, b: remoteVersion });
        banner.style.display = "flex";
        btn.onclick = () => {
          showReloadBanner();
          window.open(INSTALL_URL, "_blank");
        };
      } catch (e) {
        console.warn("[Marker] Ошибка показа баннера:", e);
      }
    }

    // Плашка «перезагрузите страницу» — слой поверх панели скрипта,
    // перекрывает управление; сайт и FAB не трогает
    let reloadBannerEl = null;
    function showReloadBanner() {
      if (reloadBannerEl) return;
      const banner = document.createElement("div");
      banner.className = "vm-reload-banner";
      banner.innerHTML = `
        <div class="vm-reload-title">${t("reload.title")}</div>
        <button class="vm-reload-btn" data-reload="yes">${t("reload.btn")}</button>
      `;
      modal.appendChild(banner);
      reloadBannerEl = banner;
      banner.querySelector('[data-reload="yes"]').addEventListener("click", () => {
        location.reload();
      });
    }

    // Вставляем текущую версию в настройки и шапку
    const verEl = modal.querySelector("#vmCurrentVersion");
    if (verEl) verEl.textContent = CURRENT_VERSION;
    const headVerEl = modal.querySelector("#vmHeaderVersion");
    if (headVerEl) headVerEl.textContent = "v" + CURRENT_VERSION;

    // Кнопка принудительной проверки
    modal.querySelector("#vmCheckUpdate").onclick = () => {
      const btn = modal.querySelector("#vmCheckUpdate");
      btn.textContent = t("upd.checking");
      btn.disabled = true;
      // Сбрасываем кеш чтобы force сработал чисто
      GM_setValue(UPDATE_CHECK_KEY, 0);
      checkForUpdates(true);
      setTimeout(() => {
        btn.textContent = t("upd.check");
        btn.disabled = false;
        // Если плашка не появилась — значит обновлений нет
        const banner = modal.querySelector("#vmUpdateBanner");
        if (banner && banner.style.display === "none") {
          showToast(t("toast.upToDate"));
        }
      }, 3000);
    };

    function checkForUpdates(force = false) {
      const lastCheck = GM_getValue(UPDATE_CHECK_KEY, 0);
      const now = Date.now();
      if (!force && now - lastCheck < UPDATE_CHECK_INTERVAL) return;
      GM_xmlhttpRequest({
        method: "GET",
        url: UPDATE_URL + "?_=" + now, // cache bust
        timeout: 8000,
        onload(resp) {
          if (resp.status !== 200) return;
          const match = resp.responseText.match(/\/\/ @version\s+([^\s]+)/);
          if (!match) return;
          const remoteVersion = match[1];
          GM_setValue(UPDATE_CHECK_KEY, now);
          if (isNewer(remoteVersion, CURRENT_VERSION)) {
            showUpdateBanner(remoteVersion);
          }
        },
        onerror() {}, // тихо, не мешаем работе
        ontimeout() {},
      });
    }

    // Tabs
    modal.querySelectorAll(".vm-tab").forEach((tab) => {
      tab.onclick = () => {
        modal
          .querySelectorAll(".vm-tab")
          .forEach((el) => el.classList.remove("active"));
        modal
          .querySelectorAll(".vm-tab-content")
          .forEach((c) => c.classList.remove("active"));
        tab.classList.add("active");
        modal
          .querySelector(`.vm-tab-content[data-tab="${tab.dataset.tab}"]`)
          .classList.add("active");
        uiActiveTab = tab.dataset.tab;
      };
    });
    // Восстанавливаем вкладку после пересборки UI (например, смены языка)
    const savedTab = modal.querySelector(`.vm-tab[data-tab="${uiActiveTab}"]`);
    if (savedTab && !savedTab.classList.contains("active")) savedTab.click();

    // Render lists
    function renderLists() {
      const nickList = modal.querySelector("#vmNickList");
      const profList = modal.querySelector("#vmProfileList");
      const nickQ = (modal.querySelector("#vmNickSearch").value || "")
        .trim()
        .toLowerCase();
      const profQ = (modal.querySelector("#vmProfSearch").value || "")
        .trim()
        .toLowerCase();

      const allNicks = Object.entries(DATA.nicknames);
      const filteredNicks = nickQ
        ? allNicks.filter(([nick, nd]) => {
            const lbl = typeof nd === "string" ? nd : nd.label || "";
            const note = typeof nd === "object" ? nd.note || "" : "";
            return (
              nick.toLowerCase().includes(nickQ) ||
              lbl.toLowerCase().includes(nickQ) ||
              note.toLowerCase().includes(nickQ)
            );
          })
        : allNicks;
      // Сортировка ников
      const nickSort = DATA.settings.nickSort || "date-desc";
      filteredNicks.sort((a, b) => {
        if (nickSort === "name-asc") return a[0].toLowerCase().localeCompare(b[0].toLowerCase());
        if (nickSort === "name-desc") return b[0].toLowerCase().localeCompare(a[0].toLowerCase());
        const da = (typeof a[1] === "object" ? a[1].createdAt : 0) || 0;
        const db = (typeof b[1] === "object" ? b[1].createdAt : 0) || 0;
        return nickSort === "date-asc" ? da - db : db - da;
      });

      const allProfs = Object.entries(DATA.profileMessages);
      const filteredProfs = profQ
        ? allProfs.filter(([id, d]) => {
            const msg = typeof d === "string" ? d : d.msg || "";
            const nick = typeof d === "object" ? d.nick || "" : "";
            return (
              id.toLowerCase().includes(profQ) ||
              msg.toLowerCase().includes(profQ) ||
              nick.toLowerCase().includes(profQ)
            );
          })
        : allProfs;
      // Сортировка профилей
      const profSort = DATA.settings.profSort || "date-desc";
      const profName = ([id, d]) =>
        (typeof d === "object" && d.nick ? d.nick : id).toLowerCase();
      filteredProfs.sort((a, b) => {
        if (profSort === "name-asc") return profName(a).localeCompare(profName(b));
        if (profSort === "name-desc") return profName(b).localeCompare(profName(a));
        if (profSort === "id-asc") return a[0].localeCompare(b[0]);
        if (profSort === "id-desc") return b[0].localeCompare(a[0]);
        const da = (typeof a[1] === "object" ? a[1].createdAt : 0) || 0;
        const db = (typeof b[1] === "object" ? b[1].createdAt : 0) || 0;
        return profSort === "date-asc" ? da - db : db - da;
      });

      // Счётчик для ников
      const nickCountEl = modal.querySelector("#vmNickSearchCount");
      if (nickQ) {
        nickCountEl.textContent = t("list.found", { a: filteredNicks.length, b: allNicks.length });
      } else {
        nickCountEl.textContent = allNicks.length
          ? t("list.total", { n: allNicks.length })
          : "";
      }

      // Счётчик для профилей
      const profCountEl = modal.querySelector("#vmProfSearchCount");
      if (profQ) {
        profCountEl.textContent = t("list.found", { a: filteredProfs.length, b: allProfs.length });
      } else {
        profCountEl.textContent = allProfs.length
          ? t("list.total", { n: allProfs.length })
          : "";
      }

      nickList.innerHTML =
        filteredNicks
          .map(([nick, nd]) => {
            const d =
              typeof nd === "string"
                ? { label: nd, color: null, note: "" }
                : nd;
            const color = d.color || DATA.settings.nickColor;
            const hasNote = d.note && d.note.trim();
            // Ник кликабелен, если есть профиль с таким ником (точное совпадение)
            const linked = profsByNick(nick).length > 0;
            const nickHtml = linked
              ? `<a class="vm-profile-link" data-nick-link="${escapeHtml(nick)}" title="${t("choose.openProfile")}"><strong>${escapeHtml(nick)}</strong></a><span class="vm-link-mark">🔗</span>`
              : `<strong>${escapeHtml(nick)}</strong>`;
            return `
                <div class="vm-list-item-wrap">
                    <div class="vm-list-item" data-nick-row="${escapeHtml(nick)}">
                        <span class="vm-list-item-text">
                            <span class="vm-nick-color-dot" style="background:${escapeHtml(color)}"></span>${nickHtml}<span class="vm-arrow">→</span>${escapeHtml(d.label)}${hasNote ? `<button class="vm-note-dot" data-note-nick="${escapeHtml(nick)}" title="${t("note.title")}">✎</button>` : `<button class="vm-note-dot vm-note-add" data-note-nick="${escapeHtml(nick)}" title="${t("note.add")}">+</button>`}
                        </span>
                        <span class="vm-item-actions">
                            <button class="vm-edit-btn" data-nick="${escapeHtml(nick)}" data-label="${escapeHtml(d.label)}" data-color="${escapeHtml(color)}">✎</button>
                            <button class="vm-delete-btn" data-nick="${escapeHtml(nick)}">✕</button>
                        </span>
                    </div>
                    ${hasNote ? `<div class="vm-note-view" data-note-view="${escapeHtml(nick)}"><div class="vm-note-view-inner"><div class="vm-note-view-text">${escapeHtml(d.note)}</div></div></div>` : ""}
                    <div class="vm-note-panel" data-note-panel="${escapeHtml(nick)}">
                        <textarea placeholder="${t("note.ph")}">${escapeHtml(d.note || "")}</textarea>
                        <div class="vm-note-actions">
                            <button class="vm-btn vm-btn-primary vm-note-save" data-save-nick="${escapeHtml(nick)}">✓</button>
                            <button class="vm-btn vm-btn-danger vm-note-del" data-del-note="${escapeHtml(nick)}" title="${t("note.del")}">✕</button>
                        </div>
                    </div>
                </div>
            `;
          })
          .join("") ||
        `<div style="padding:12px;text-align:center;color:#555;">${nickQ ? t("list.notFound") : t("list.empty")}</div>`;

      profList.innerHTML =
        filteredProfs
          .map(([id, d]) => {
            const msg = typeof d === "string" ? d : d.msg || "";
            const nick = typeof d === "object" ? d.nick || "" : "";
            const title = nick
              ? `<a class="vm-profile-link" data-open="${escapeHtml(id)}" title="${escapeHtml(id)}">${escapeHtml(nick)}</a> <span style="opacity:0.55">(${escapeHtml(id)})</span>`
              : `<a class="vm-profile-link" data-open="${escapeHtml(id)}">${escapeHtml(id)}</a>`;
            return `
                <div class="vm-list-item">
                    <span class="vm-list-item-text">${title}<span class="vm-arrow">→</span>${escapeHtml(msg)}</span>
                    <span class="vm-item-actions">
                        <button class="vm-edit-btn" data-prof="${escapeHtml(id)}">✎</button>
                        <button class="vm-delete-btn" data-prof="${escapeHtml(id)}">✕</button>
                    </span>
                </div>
            `;
          })
          .join("") ||
        `<div style="padding:12px;text-align:center;color:#555;">${profQ ? t("list.notFound") : t("list.empty")}</div>`;

      // Клик по нику/ID — открыть профиль (ЛКМ — здесь, средняя кнопка — новая вкладка)
      profList.querySelectorAll("[data-open]").forEach((a) => {
        bindProfileLink(a, (newTab) => openProfile(a.dataset.open, newTab));
      });

      // Клик по нику — открыть профиль (если связь есть)
      nickList.querySelectorAll("[data-nick-link]").forEach((a) => {
        bindProfileLink(a, (newTab) => openProfileByNick(a.dataset.nickLink, newTab));
      });

      // Иконка 🔗 — всплывает пояснение о связи через «Профили»
      nickList.querySelectorAll(".vm-link-mark").forEach((el) => {
        el.onmouseenter = () => showLinkTip(el);
        el.onmouseleave = hideLinkTip;
      });

      // Nick edit handlers — только одна форма редактирования за раз
      nickList.querySelectorAll(".vm-edit-btn").forEach((btn) => {
        btn.onclick = () => {
          const openForm = () => {
          const oldNick = btn.dataset.nick;
          const oldLabel = btn.dataset.label;
          const oldColor = btn.dataset.color || DATA.settings.nickColor;
          const oldNickData = getNickData(oldNick) || {};
          const oldNote = oldNickData.note || "";
          // Заменяем всю обёртку (wrap = list-item + note-panel)
          const wrap = btn.closest(".vm-list-item-wrap");
          const editRow = document.createElement("div");
          editRow.className = "vm-edit-row";
          editRow.dataset.editingNick = oldNick;
          editRow.style.cssText = "flex-wrap:wrap;gap:6px;";
          editRow.innerHTML = `
            <div class="vm-input-wrap" style="flex:1;min-width:80px;">
                <input class="vm-input vm-edit-nick" value="${escapeHtml(oldNick)}" placeholder="${t("ph.nick")}">
                <button type="button" class="vm-pick-btn vm-edit-pick" title="${t("pick.icon")}">⌖</button>
            </div>
            <input class="vm-input vm-edit-label" value="${escapeHtml(oldLabel)}" placeholder="${t("ph.label")}" style="flex:1;min-width:80px;">
            <input type="color" class="vm-color-pick vm-edit-color" value="${escapeHtml(oldColor)}" title="${t("title.colorShort")}" style="width:36px;height:32px;flex-shrink:0;">
            <button class="vm-btn vm-btn-primary vm-save-nick">✓</button>
            <button class="vm-btn vm-btn-ghost vm-cancel-nick">✕</button>
          `;
          wrap.replaceWith(editRow);
          editRow._isDirty = () =>
            editRow.querySelector(".vm-edit-nick").value.trim() !== oldNick ||
            editRow.querySelector(".vm-edit-label").value.trim() !== oldLabel ||
            editRow.querySelector(".vm-edit-color").value !== oldColor;
          editRow.querySelector(".vm-save-nick").onclick = () => {
            const newNick = editRow.querySelector(".vm-edit-nick").value.trim();
            const newLabel = editRow
              .querySelector(".vm-edit-label")
              .value.trim();
            const newColor = editRow.querySelector(".vm-edit-color").value;
            if (!newNick || !newLabel)
              return showToast(t("toast.fillBoth"), true);
            delete DATA.nicknames[oldNick];
            DATA.nicknames[newNick] = {
              label: newLabel,
              color: newColor,
              note: oldNote,
              createdAt:
                oldNickData && oldNickData.createdAt !== undefined
                  ? oldNickData.createdAt
                  : Date.now(),
            };
            saveData(DATA);
            pattern = buildPattern();
            renderLists();
            rehighlightPage();
            showToast(t("toast.saved"));
          };
          editRow.querySelector(".vm-cancel-nick").onclick = () =>
            renderLists();
          };
          const editNick = btn.dataset.nick;
          switchEdit(openForm, () => {
            const b = [...nickList.querySelectorAll(".vm-edit-btn")].find(
              (x) => x.dataset.nick === editNick,
            );
            if (b) b.click();
          });
        };
      });

      // Note dot handlers
      nickList.querySelectorAll(".vm-note-dot, .vm-note-add").forEach((btn) => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const nick = btn.dataset.noteNick;
          const panel = nickList.querySelector(`[data-note-panel="${nick}"]`);
          if (!panel) return;
          const isOpen = panel.classList.toggle("open");
          if (isOpen) {
            panel.querySelector("textarea").focus();
            // просмотр этой же заметки закрываем — чтобы не дублировать
            const view = nickList.querySelector(`[data-note-view="${nick}"]`);
            if (view) view.classList.remove("open");
          }
        };
      });

      // Клик по пустому месту строки — плавный просмотр заметки (аккордеон)
      nickList.querySelectorAll(".vm-note-view").forEach((view) => {
        const wrap = view.closest(".vm-list-item-wrap");
        const row = wrap && wrap.querySelector(".vm-list-item");
        if (!row) return;
        row.addEventListener("click", (e) => {
          if (e.target.closest("button, a")) return; // кнопки/ссылки — своя логика
          const isOpen = view.classList.contains("open");
          nickList.querySelectorAll(".vm-note-view.open").forEach((v) => {
            if (v !== view) v.classList.remove("open");
          });
          if (!isOpen) {
            // редактор этой же заметки закрываем — просмотр вместо него
            const panel = wrap.querySelector(".vm-note-panel");
            if (panel) panel.classList.remove("open");
          }
          view.classList.toggle("open", !isOpen);
        });
      });

      // Enter сохраняет заметку, Shift+Enter — перенос строки
      nickList.querySelectorAll(".vm-note-panel textarea").forEach((ta) => {
        ta.addEventListener("keydown", (e) => {
          if (e.key !== "Enter" || e.shiftKey) return;
          if (e.isComposing || e.keyCode === 229) return; // IME
          e.preventDefault();
          const saveBtn = ta.parentElement.querySelector(".vm-note-save");
          if (saveBtn) saveBtn.click();
        });
      });

      // Удаление заметки — сразу, без подтверждения
      nickList.querySelectorAll(".vm-note-del").forEach((btn) => {
        btn.onclick = () => {
          const nick = btn.dataset.delNote;
          const d = getNickData(nick);
          if (!d) return;
          DATA.nicknames[nick] = {
            label: d.label,
            color: d.color,
            note: "",
            createdAt: d.createdAt,
          };
          saveData(DATA);
          renderLists();
          showToast(t("toast.noteDeleted"));
        };
      });

      // Note save handlers
      nickList.querySelectorAll(".vm-note-save").forEach((btn) => {
        btn.onclick = () => {
          const nick = btn.dataset.saveNick;
          const panel = nickList.querySelector(`[data-note-panel="${nick}"]`);
          const note = panel.querySelector("textarea").value.trim();
          const d = getNickData(nick) || { label: "", color: null, note: "" };
          DATA.nicknames[nick] = {
            label: d.label,
            color: d.color,
            note,
            createdAt: d.createdAt,
          };
          saveData(DATA);
          renderLists();
          showToast(note ? t("toast.noteSaved") : t("toast.noteDeleted"));
        };
      });

      // Profile edit handlers — только одна форма редактирования за раз
      profList.querySelectorAll(".vm-edit-btn").forEach((btn) => {
        btn.onclick = () => {
          const openForm = () => {
          const oldId = btn.dataset.prof;
          const d = getProfData(oldId) || { msg: "", nick: "" };
          const row = document.createElement("div");
          row.className = "vm-edit-row";
          row.dataset.editingProf = oldId;
          row.innerHTML = `
                        <input class="vm-input vm-edit-id" value="${escapeHtml(oldId)}" placeholder="${t("ph.id")}">
                        <div class="vm-input-wrap">
                            <input class="vm-input vm-edit-nick" value="${escapeHtml(d.nick || "")}" placeholder="${t("ph.nick")}">
                            <button type="button" class="vm-pick-btn vm-edit-pick" title="${t("pick.icon")}">⌖</button>
                        </div>
                        <div class="vm-edit-row-2">
                            <input class="vm-input vm-edit-text" value="${escapeHtml(d.msg || "")}" placeholder="${t("ph.text")}">
                            <button class="vm-btn vm-btn-primary vm-save-prof">✓</button>
                            <button class="vm-btn vm-btn-ghost vm-cancel-prof">✕</button>
                        </div>
                    `;
          btn.closest(".vm-list-item").replaceWith(row);
          row._isDirty = () =>
            row.querySelector(".vm-edit-id").value.trim() !== oldId ||
            row.querySelector(".vm-edit-nick").value.trim() !== (d.nick || "") ||
            row.querySelector(".vm-edit-text").value.trim() !== (d.msg || "");
          row.querySelector(".vm-save-prof").onclick = () => {
            const newId = row.querySelector(".vm-edit-id").value.trim();
            const newNick = row.querySelector(".vm-edit-nick").value.trim();
            const newText = row.querySelector(".vm-edit-text").value.trim();
            if (!newId || !newText)
              return showToast(t("toast.fillBoth"), true);
            const prev = getProfData(oldId);
            delete DATA.profileMessages[oldId];
            DATA.profileMessages[newId] = {
              msg: newText,
              nick: newNick,
              createdAt:
                prev && prev.createdAt !== undefined
                  ? prev.createdAt
                  : Date.now(),
            };
            saveData(DATA);
            renderLists();
            syncCenterMsg();
            showToast(t("toast.saved"));
          };
          row.querySelector(".vm-cancel-prof").onclick = () => renderLists();
          };
          const editProfId = btn.dataset.prof;
          switchEdit(openForm, () => {
            const b = [...profList.querySelectorAll(".vm-edit-btn")].find(
              (x) => x.dataset.prof === editProfId,
            );
            if (b) b.click();
          });
        };
      });

      // Delete handlers
      nickList.querySelectorAll(".vm-delete-btn").forEach((btn) => {
        btn.onclick = () => {
          delete DATA.nicknames[btn.dataset.nick];
          saveData(DATA);
          pattern = buildPattern();
          renderLists();
          rehighlightPage();
          showToast(t("toast.deleted"));
        };
      });
      profList.querySelectorAll(".vm-delete-btn").forEach((btn) => {
        btn.onclick = () => {
          delete DATA.profileMessages[btn.dataset.prof];
          saveData(DATA);
          renderLists();
          syncCenterMsg();
          showToast(t("toast.deleted"));
        };
      });
    }

    // Инициализировать color picker дефолтным цветом из настроек
    const newNickColorInput = modal.querySelector("#vmNewNickColor");
    newNickColorInput.value = DATA.settings.nickColor;

    // Add nick
    modal.querySelector("#vmAddNick").onclick = () => {
      const nick = modal.querySelector("#vmNewNick").value.trim();
      const label = modal.querySelector("#vmNewLabel").value.trim();
      const color = modal.querySelector("#vmNewNickColor").value;
      if (!nick || !label) return showToast(t("toast.fillBoth"), true);
      const exists = Object.keys(DATA.nicknames).some(
        (k) => k === nick,
      );
      const oldNote = exists ? (getNickData(nick) || {}).note || "" : "";
      DATA.nicknames[nick] = { label, color, note: oldNote, createdAt: Date.now() };
      saveData(DATA);
      pattern = buildPattern();
      modal.querySelector("#vmNewNick").value = "";
      modal.querySelector("#vmNewLabel").value = "";
      // color picker остаётся — удобно добавлять несколько ников с одним цветом
      renderLists();
      rehighlightPage();
      showToast(exists ? t("toast.labelUpdated", { nick }) : t("toast.nickAdded"));
    };

    // Init bulk color picker
    modal.querySelector("#vmBulkColor").value = DATA.settings.nickColor;

    // Presets dropdown — уникальные метки из существующих ников
    function renderPresets() {
      const list = modal.querySelector("#vmPresetsList");
      const unique = [
        ...new Set(
          Object.values(DATA.nicknames).map((v) =>
            typeof v === "string" ? v : v.label,
          ),
        ),
      ]
        .filter(Boolean)
        .sort();
      if (!unique.length) {
        list.innerHTML =
          `<div style="padding:8px 10px;font-size:12px;color:#555;">${t("presets.empty")}</div>`;
        return;
      }
      list.innerHTML = unique
        .map((lbl) => {
          // найдём цвет первого ника с этой меткой
          let col = DATA.settings.nickColor;
          for (const [, v] of Object.entries(DATA.nicknames)) {
            const d = typeof v === "string" ? { label: v, color: null } : v;
            if (d.label === lbl && d.color) {
              col = d.color;
              break;
            }
          }
          return `<div class="vm-preset-item" data-preset-label="${escapeHtml(lbl)}" data-preset-color="${escapeHtml(col)}">
          <span class="vm-nick-color-dot" style="background:${escapeHtml(col)}"></span>${escapeHtml(lbl)}
        </div>`;
        })
        .join("");
      list.querySelectorAll(".vm-preset-item").forEach((item) => {
        item.onclick = () => {
          modal.querySelector("#vmNewLabel").value = item.dataset.presetLabel;
          modal.querySelector("#vmNewNickColor").value =
            item.dataset.presetColor;
          list.classList.remove("open");
          modal.querySelector("#vmNewNick").focus();
        };
      });
    }
    modal.querySelector("#vmPresetsBtn").onclick = (e) => {
      e.stopPropagation();
      renderPresets();
      modal.querySelector("#vmPresetsList").classList.toggle("open");
    };

    // Presets dropdown для вкладки Профили — те же метки, подставляются в поле текста профиля
    function renderProfPresets() {
      const list = modal.querySelector("#vmProfPresetsList");
      const unique = [
        ...new Set(
          Object.values(DATA.nicknames).map((v) =>
            typeof v === "string" ? v : v.label,
          ),
        ),
      ]
        .filter(Boolean)
        .sort();
      if (!unique.length) {
        list.innerHTML =
          `<div style="padding:8px 10px;font-size:12px;color:#555;">${t("presets.empty")}</div>`;
        return;
      }
      list.innerHTML = unique
        .map((lbl) => {
          let col = DATA.settings.nickColor;
          for (const [, v] of Object.entries(DATA.nicknames)) {
            const d = typeof v === "string" ? { label: v, color: null } : v;
            if (d.label === lbl && d.color) {
              col = d.color;
              break;
            }
          }
          return `<div class="vm-preset-item" data-preset-label="${escapeHtml(lbl)}" data-preset-color="${escapeHtml(col)}">
          <span class="vm-nick-color-dot" style="background:${escapeHtml(col)}"></span>${escapeHtml(lbl)}
        </div>`;
        })
        .join("");
      list.querySelectorAll(".vm-preset-item").forEach((item) => {
        item.onclick = () => {
          modal.querySelector("#vmNewProfText").value = item.dataset.presetLabel;
          list.classList.remove("open");
          modal.querySelector("#vmNewProfId").focus();
        };
      });
    }
    modal.querySelector("#vmProfPresetsBtn").onclick = (e) => {
      e.stopPropagation();
      renderProfPresets();
      modal.querySelector("#vmProfPresetsList").classList.toggle("open");
    };

    // Закрыть список при клике в другое место внутри модалки
    modal.addEventListener("click", (e) => {
      if (!e.target.closest(".vm-presets-wrap")) {
        modal.querySelector("#vmPresetsList").classList.remove("open");
        modal.querySelector("#vmProfPresetsList").classList.remove("open");
      }
    });

    // Bulk add toggle
    modal.querySelector("#vmBulkToggle").onclick = () => {
      const sec = modal.querySelector("#vmBulkSection");
      const btn = modal.querySelector("#vmBulkToggle");
      const isOpen = sec.classList.toggle("open");
      btn.textContent = (isOpen ? "▲ " : "▼ ") + t("bulk.toggle");
    };

    // Bulk add counter
    const bulkNicksTA = modal.querySelector("#vmBulkNicks");
    const bulkCounter = modal.querySelector("#vmBulkCounter");
    const MAX_BULK = 100;
    bulkNicksTA.oninput = () => {
      const lines = bulkNicksTA.value
        .split("\n")
        .filter((l) => l.trim()).length;
      bulkCounter.textContent = `${lines} / ${MAX_BULK}`;
      bulkCounter.className =
        "vm-bulk-counter" +
        (lines > MAX_BULK ? " limit" : lines > 80 ? " warn" : "");
    };

    // Bulk add submit
    modal.querySelector("#vmBulkAdd").onclick = () => {
      const label = modal.querySelector("#vmBulkLabel").value.trim();
      if (!label) return showToast(t("toast.needBulkLabel"), true);
      // пока активна мишень, в поле лежит призрак-строка — её не берём
      const raw = (pickMode === "bulk" ? pickBulkBase : bulkNicksTA.value) || "";
      const lines = raw
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (!lines.length) return showToast(t("toast.bulkEmpty"), true);
      if (lines.length > MAX_BULK)
        return showToast(t("toast.bulkMax", { n: MAX_BULK }), true);
      const bulkColor = modal.querySelector("#vmBulkColor").value;
      let added = 0,
        updated = 0;
      for (const nick of lines) {
        const exists = Object.keys(DATA.nicknames).some(
          (k) => k === nick,
        );
        if (exists) {
          updated++;
        } else {
          added++;
        }
        const oldNote = exists ? (getNickData(nick) || {}).note || "" : "";
        DATA.nicknames[nick] = {
          label,
          color: bulkColor,
          note: oldNote,
          createdAt: Date.now(),
        };
      }
      saveData(DATA);
      pattern = buildPattern();
      bulkNicksTA.value = "";
      bulkCounter.textContent = `0 / ${MAX_BULK}`;
      bulkCounter.className = "vm-bulk-counter";
      renderLists();
      rehighlightPage();
      const parts = [];
      if (added) parts.push(t("bulk.addedPart", { n: added }));
      if (updated) parts.push(t("bulk.updatedPart", { n: updated }));
      showToast(`✓ ${parts.join(", ")}`);
    };

    // ========== PICKER (МИШЕНЬ) ==========
    const pickBanner = modal.querySelector("#vmPickBanner");
    const pickSingleBtn = modal.querySelector("#vmPickSingle");
    const pickBulkBtn = modal.querySelector("#vmPickBulk");
    const pickProfBtn = modal.querySelector("#vmPickProfNick");
    const nickInputEl = modal.querySelector("#vmNewNick");
    const profNickEl = modal.querySelector("#vmNewProfNick");
    const pickPreviewEl = document.createElement("div");
    pickPreviewEl.className = "vm-pick-preview";
    shadow.appendChild(pickPreviewEl);

    let pickMode = null; // null | "single" | "profnick" | "bulk"
    let pickTargetEl = null; // поле-приёмник черновика
    let pickSavedValue = "";
    let pickBulkBase = "";
    let pickToken = "";
    // Поле текста профиля + его исходное значение (для живой метки и отката)
    let pickTextEl = null;
    let pickSavedText = "";

    function pickTextElFor(mode, target) {
      if (target === profNickEl) return modal.querySelector("#vmNewProfText");
      if (mode === "editnick" && target) {
        const row = target.closest(".vm-edit-row");
        return (row && row.querySelector(".vm-edit-text")) || null;
      }
      return null;
    }

    // Тултипы сайта мешают превью — на время мишени гасим title и hover-события
    const pickTitles = new Map();

    function suppressTitle(el) {
      if (!el || el.nodeType !== Node.ELEMENT_NODE) return;
      if (el.hasAttribute("title")) {
        if (!pickTitles.has(el)) pickTitles.set(el, el.getAttribute("title"));
        el.setAttribute("title", "");
      }
    }

    function restoreTitles() {
      for (const [el, val] of pickTitles) {
        try {
          el.setAttribute("title", val);
        } catch (e) {}
      }
      pickTitles.clear();
    }

    // События из Shadow DOM для window-слушателей приходят с target === uiHost
    const isOwnUi = (e) => !!uiHost && e.target === uiHost;

    // Текст элемента без наших меток « (метка)» — метка не часть ника
    function markedTextWithoutTags(el) {
      const root =
        (el.closest && el.closest("[data-vm-marked]")) || el;
      if (!root.querySelector || !root.querySelector(".vm-nick-tag"))
        return el.textContent;
      let s = "";
      for (const n of root.childNodes) {
        if (n.nodeType === 3) s += n.textContent;
        else if (n.nodeType === 1 && !n.classList.contains("vm-nick-tag"))
          s += n.textContent;
      }
      return s;
    }

    function tokenFromPoint(x, y) {
      let node = null;
      let offset = 0;
      if (document.caretPositionFromPoint) {
        const pos = document.caretPositionFromPoint(x, y);
        if (pos) {
          node = pos.offsetNode;
          offset = pos.offset;
        }
      } else if (document.caretRangeFromPoint) {
        const r = document.caretRangeFromPoint(x, y);
        if (r) {
          node = r.startContainer;
          offset = r.startOffset;
        }
      }
      if (!node) return "";
      // Курсор на нашей метке «(метка)» — это не ник, берём ник перед ней
      const hitTag =
        node.nodeType === Node.ELEMENT_NODE
          ? node.closest && node.closest(".vm-nick-tag")
          : node.parentElement && node.parentElement.closest(".vm-nick-tag");
      if (hitTag) {
        let prev = hitTag.previousSibling;
        while (prev && prev.nodeType !== 3) prev = prev.previousSibling;
        return (prev && prev.textContent.trim()) || "";
      }
      const el =
        node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
      if (!el || el === document.documentElement || el === document.body)
        return "";
      // Имя в одном теге: короткий текст (1–2 слова) берём целиком и как есть.
      // Слово = любые непробельные символы: ники бывают разные
      // (T.Hanks, xX-Name-xXx, [DR]Name, !Admin...). Запятая/двоеточие внутри
      // или точка в конце слова выдают фразу — такое именем не считаем.
      // Метки « (метка)» сами вставлены скриптом — в имя не входят.
      const full = (markedTextWithoutTags(el) || "").replace(/\s+/g, " ").trim();
      if (full && full.length <= 40) {
        const words = full.split(" ");
        const nameLike = words.every(
          (w) =>
            w &&
            /[\p{L}\p{N}]/u.test(w) &&
            !/[,;:]/u.test(w) &&
            !/\.$/u.test(w),
        );
        if (nameLike && words.length <= 2) return full;
      }
      // Иначе — одно слово под курсором (фразы в тексте — позже).
      // Слово проходит по точкам/дефисам/скобкам (T.Hanks, [DR]Name),
      // а висячую пунктуацию по краям срезаем: «world.» → world,
      // «"T.Hanks"» → T.Hanks, «(Name)» → Name, но «!Admin» цел.
      const text = node.textContent || "";
      const isWord = (ch) => !/\s/u.test(ch);
      let s = offset;
      let e = offset;
      while (s > 0 && isWord(text[s - 1])) s--;
      while (e < text.length && isWord(text[e])) e++;
      return text
        .slice(s, e)
        .replace(/^["'(«»\u201C\u201D\u2018\u2019]+/u, "")
        .replace(/[.,!?;:")'«»\u201C\u201D\u2018\u2019]+$/u, "");
    }

    function refreshBulkCounter() {
      const cnt = bulkNicksTA.value.split("\n").filter((l) => l.trim()).length;
      bulkCounter.textContent = `${cnt} / ${MAX_BULK}`;
      bulkCounter.className =
        "vm-bulk-counter" +
        (cnt > MAX_BULK ? " limit" : cnt > 80 ? " warn" : "");
    }

    function setPickPreview(token, x, y) {
      if (!token) {
        pickPreviewEl.style.display = "none";
        return;
      }
      pickPreviewEl.textContent = token;
      pickPreviewEl.style.display = "block";
      pickPreviewEl.style.left = x + 14 + "px";
      pickPreviewEl.style.top = y + 18 + "px";
    }

    // Черновик: одиночные режимы — в поле-приёмник, bulk — призрак-строка
    function applyDraft(token) {
      if (pickMode === "bulk") {
        const lines = pickBulkBase.split("\n").filter((l) => l.trim()).length;
        bulkNicksTA.value =
          !token || lines >= MAX_BULK
            ? pickBulkBase
            : pickBulkBase
              ? pickBulkBase + "\n" + token
              : token;
        refreshBulkCounter();
        return;
      }
      if (pickTargetEl) pickTargetEl.value = token || pickSavedValue;
      // Живой предпросмотр: метка ника сразу в тексте профиля, как ник в своём поле
      if (pickTextEl) {
        const d = token ? getNickData(token) : null;
        const label = d && d.label ? d.label : "";
        const canFill =
          pickMode === "profnick" || !(pickSavedText || "").trim();
        if (label && canFill) pickTextEl.value = label;
        else pickTextEl.value = pickSavedText;
      }
    }

    // Гасим всплытие hover-событий, чтобы тултипы сайта не всплывали над превью
    function onPickHover(e) {
      if (!pickMode || isOwnUi(e)) return;
      e.stopPropagation();
      let el = e.target;
      while (el && el !== document.documentElement) {
        suppressTitle(el);
        el = el.parentElement;
      }
    }

    function onPickMove(e) {
      if (!pickMode) return;
      if (isOwnUi(e)) {
        // над панелью прячем только всплывашку, черновик не трогаем
        setPickPreview("");
        return;
      }
      const token = tokenFromPoint(e.clientX, e.clientY);
      pickToken = token;
      setPickPreview(token, e.clientX, e.clientY);
      applyDraft(token);
    }

    // Гасим переходы по ссылкам и среднюю кнопку, пока мишень активна
    function onPickBlock(e) {
      if (!pickMode || isOwnUi(e)) return;
      e.preventDefault();
      e.stopPropagation();
    }

    // Метка ника (vm-nick-tag) → текст профиля.
    // force: подставить всегда (форма добавления); иначе — только если текст пуст,
    // а при непустом спросить.
    function applyNickLabel(nick, textEl, force) {
      if (!textEl) return;
      const d = getNickData(nick);
      const label = d && d.label ? d.label : "";
      if (!label) return;
      const cur = (textEl.value || "").trim();
      if (!cur || cur === label) {
        textEl.value = label;
        return;
      }
      if (force) {
        textEl.value = label;
        return;
      }
      showLabelConfirm(cur, label, () => {
        textEl.value = label;
      });
    }

    // Вопрос: в тексте уже что-то есть — заменить меткой ника?
    function showLabelConfirm(current, label, onReplace) {
      const overlay = document.createElement("div");
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;pointer-events:auto;";
      const cell = (title, val) =>
        `<div style="margin:0 0 6px;"><div style="font-size:10px;color:#888;">${title}</div><div style="white-space:pre-wrap;word-break:break-all;color:#e0e0e0;">${escapeHtml(val) || "—"}</div></div>`;
      overlay.innerHTML = `
        <div style="width:340px;max-width:92vw;background:linear-gradient(160deg,#1a1a2e,#16213e);border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:18px;color:#e0e0e0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:13px;line-height:1.5;box-shadow:0 24px 80px rgba(0,0,0,0.6);">
          <div style="font-size:14px;font-weight:700;color:#fff;margin:0 0 12px;">${t("label.title")}</div>
          ${cell(t("label.current"), current)}
          ${cell(t("label.suggest"), label)}
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:14px;">
            <button class="vm-btn vm-btn-ghost" data-lb="keep" style="flex:1 1 0;min-width:0;padding:8px 10px;font-size:12px;">${t("label.keep")}</button>
            <button class="vm-btn vm-btn-primary" data-lb="replace" style="flex:1 1 0;min-width:0;padding:8px 10px;font-size:12px;">${t("label.replace")}</button>
          </div>
        </div>`;
      shadow.appendChild(overlay);
      const close = () => overlay.remove();
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) close();
      });
      overlay.querySelector('[data-lb="keep"]').onclick = close;
      overlay.querySelector('[data-lb="replace"]').onclick = () => {
        close();
        onReplace();
      };
    }

    function onPickClick(e) {
      if (!pickMode || isOwnUi(e)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!pickToken) return;
      if (pickMode === "bulk") {
        // bulk: призрак становится строкой, режим продолжает работать
        pickBulkBase = bulkNicksTA.value;
        refreshBulkCounter();
        pickToken = "";
        setPickPreview("");
        return;
      }
      // одиночный режим: черновик уже в поле — фиксируем без дублей
      const nick = pickToken;
      const target = pickTargetEl;
      const mode = pickMode;
      if (target) target.value = nick;
      stopPick(false);
      // Метка ника → текст профиля (добавление: всегда; правка: если пусто / вопрос)
      if (target === profNickEl) {
        applyNickLabel(nick, modal.querySelector("#vmNewProfText"), true);
      } else if (mode === "editnick" && target) {
        const row = target.closest(".vm-edit-row");
        const textEl = row && row.querySelector(".vm-edit-text");
        if (textEl) applyNickLabel(nick, textEl, false);
      }
    }

    function onPickKey(e) {
      if (!pickMode) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        stopPick(true);
      }
    }

    // Плашка мишени — в «соседнюю» область, чтобы не перекрывать
    // поля, которые заполняем. single/bulk — список ников (родной host),
    // profnick — список профилей, правка — форма добавления своего таба.
    const pickBannerHome = pickBanner.parentElement;
    function mountPickBanner(mode, btnEl) {
      let host = pickBannerHome;
      if (mode === "profnick") {
        const list = modal.querySelector("#vmProfileList");
        host = (list && list.parentElement) || host;
      } else if (mode === "editnick") {
        const row = btnEl && btnEl.closest(".vm-edit-row");
        if (row && row.querySelector(".vm-edit-id")) {
          host = modal.querySelector(".vm-add-row") || host;
        } else if (row && row.querySelector(".vm-edit-label")) {
          host = modal.querySelector(".vm-add-row-color") || host;
        }
      }
      if (host && pickBanner.parentElement !== host) host.appendChild(pickBanner);
      pickBanner.hidden = false;
    }

    function startPick(mode, targetEl, btnEl) {
      if (pickMode === mode && pickTargetEl === targetEl) {
        stopPick(true);
        return;
      }
      stopPick(true);
      pickMode = mode;
      pickToken = "";
      pickTargetEl = targetEl;
      pickSavedValue = targetEl ? targetEl.value : "";
      pickTextEl = pickTextElFor(mode, targetEl);
      pickSavedText = pickTextEl ? pickTextEl.value : "";
      pickBulkBase = bulkNicksTA.value;
      mountPickBanner(mode, btnEl);
      pickBanner.textContent = t(
        mode === "bulk" ? "pick.bannerBulk" : "pick.bannerSingle",
      );
      (btnEl || pickSingleBtn).classList.add("active");
      document.documentElement.style.cursor = "crosshair";
    }

    function stopPick(restore = true) {
      if (!pickMode) return;
      if (restore) {
        if (pickTargetEl) pickTargetEl.value = pickSavedValue;
        if (pickTextEl) pickTextEl.value = pickSavedText;
        if (pickMode === "bulk") {
          bulkNicksTA.value = pickBulkBase;
          refreshBulkCounter();
        }
      }
      pickMode = null;
      pickToken = "";
      pickTargetEl = null;
      pickTextEl = null;
      pickSavedText = "";
      pickBanner.hidden = true;
      pickSingleBtn.classList.remove("active");
      pickBulkBtn.classList.remove("active");
      pickProfBtn.classList.remove("active");
      modal
        .querySelectorAll(".vm-pick-btn.active")
        .forEach((b) => b.classList.remove("active"));
      setPickPreview("");
      restoreTitles();
      document.documentElement.style.cursor = "";
    }

    pickSingleBtn.onclick = () =>
      startPick("single", nickInputEl, pickSingleBtn);
    pickBulkBtn.onclick = () => startPick("bulk", null, pickBulkBtn);
    pickProfBtn.onclick = () =>
      startPick("profnick", profNickEl, pickProfBtn);
    // Универсально для строк редактирования: мишень в поле ника
    modal.addEventListener("click", (e) => {
      const btn = e.target.closest && e.target.closest(".vm-edit-pick");
      if (!btn) return;
      const row = btn.closest(".vm-edit-row");
      const input = row && row.querySelector(".vm-edit-nick");
      if (!input) return;
      startPick("editnick", input, btn);
    });

    window.addEventListener("mousemove", onPickMove, true);
    window.addEventListener("mouseover", onPickHover, true);
    window.addEventListener("mouseenter", onPickHover, true);
    window.addEventListener("mousedown", onPickBlock, true);
    window.addEventListener("click", onPickClick, true);
    window.addEventListener("auxclick", onPickBlock, true);
    window.addEventListener("keydown", onPickKey, true);
    uiPickCleanup = () => {
      window.removeEventListener("mousemove", onPickMove, true);
      window.removeEventListener("mouseover", onPickHover, true);
      window.removeEventListener("mouseenter", onPickHover, true);
      window.removeEventListener("mousedown", onPickBlock, true);
      window.removeEventListener("click", onPickClick, true);
      window.removeEventListener("auxclick", onPickBlock, true);
      window.removeEventListener("keydown", onPickKey, true);
      restoreTitles();
      document.documentElement.style.cursor = "";
    };

    // Add profile
    modal.querySelector("#vmAddProf").onclick = () => {
      const id = modal.querySelector("#vmNewProfId").value.trim();
      const text = modal.querySelector("#vmNewProfText").value.trim();
      const nick = modal.querySelector("#vmNewProfNick").value.trim();
      if (!id || !text) return showToast(t("toast.fillBoth"), true);
      const doAdd = () => {
        const prev = getProfData(id);
        DATA.profileMessages[id] = {
          msg: text,
          nick,
          createdAt: prev && prev.createdAt !== undefined ? prev.createdAt : Date.now(),
        };
        saveData(DATA);
        modal.querySelector("#vmNewProfId").value = "";
        modal.querySelector("#vmNewProfText").value = "";
        modal.querySelector("#vmNewProfNick").value = "";
        renderLists();
        syncCenterMsg();
        showToast(prev ? t("toast.saved") : t("toast.profileAddedOk"));
      };
      const prev = getProfData(id);
      if (prev) {
        // Не затираем молча: показываем, что уже записано, и даём выбор
        showProfExists(
          { id, nick: prev.nick || "", msg: prev.msg || "" },
          nick,
          text,
          doAdd,
          () => {
            switchTab("profiles");
            renderLists();
            const b = [...modal.querySelectorAll(".vm-edit-btn")].find(
              (x) => x.dataset.prof === id,
            );
            if (b) b.click();
          },
        );
        return;
      }
      doAdd();
    };

    // ID текущего профиля → в форму добавления (только заполнить, без добавления).
    // Не затирает то, что уже введено руками.
    {
      const profIdInput = modal.querySelector("#vmNewProfId");
      const detectedId = getEffectiveUserId();
      if (detectedId && !profIdInput.value.trim()) profIdInput.value = detectedId;
    }

    // ===== Enter в полях = клик кнопки добавления =====
    // В textarea Enter отправляет, Shift+Enter — новая строка
    function bindEnter(inputSel, btnSel) {
      const input = modal.querySelector(inputSel);
      const btn = modal.querySelector(btnSel);
      if (!input || !btn) return;
      input.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        if (e.isComposing || e.keyCode === 229) return; // IME-композиция
        if (e.shiftKey) return; // Shift+Enter — перенос строки
        e.preventDefault();
        btn.click();
      });
    }
    bindEnter("#vmNewNick", "#vmAddNick");
    bindEnter("#vmNewLabel", "#vmAddNick");
    bindEnter("#vmNewProfId", "#vmAddProf");
    bindEnter("#vmNewProfNick", "#vmAddProf");
    bindEnter("#vmNewProfText", "#vmAddProf");

    // ===== Запомнить сайт: паттерн URL → ID профиля =====
    // Шаблон ссылки обратно из паттерна:
    // "^https://site\.com/member/(\d+)..." → "https://site.com/member/{id}..."
    // (для старых сохранений, где profileUrlTemplate ещё не сохранялся)
    function templateFromPattern(pat) {
      try {
        let s = String(pat);
        if (!s.startsWith("^")) return "";
        s = s.slice(1);
        const tail = "(?![^/?#&])"; // хвостовая граница сегмента — не часть URL
        if (s.endsWith(tail)) s = s.slice(0, -tail.length);
        s = s.replace("(\\d+)", "{id}").replace("([^/?#&]+)", "{id}");
        if (!s.includes("{id}")) return "";
        s = s.replace(/\\(.)/g, "$1"); // снимаем экранирование regex
        return /^https?:\/\//u.test(s) ? s : "";
      } catch (e) {
        return "";
      }
    }

    // Ссылка на профиль: строим URL по шаблону (или фолбэк через текущий адрес)
    function profileUrl(id) {
      // Steam — встроенный случай: профиль открывается по steamid64,
      // это работает и для vanity-адресов (/id/имя), где ID в URL нет
      if (location.hostname.includes("steamcommunity.com")) {
        return "https://steamcommunity.com/profiles/" + encodeURIComponent(id);
      }
      let tmpl = DATA.settings.profileUrlTemplate || "";
      if (!tmpl.includes("{id}")) {
        // Шаблона ещё нет — восстанавливаем из паттерна сайта
        for (const p of DATA.settings.userIdPatterns || []) {
          const t = templateFromPattern(p);
          if (t) {
            tmpl = t;
            DATA.settings.profileUrlTemplate = t;
            saveData(DATA);
            break;
          }
        }
      }
      if (tmpl && tmpl.includes("{id}")) {
        return tmpl.split("{id}").join(encodeURIComponent(id));
      }
      // Фолбэк: заменить текущий ID в адресе на нужный (если мы на профиле)
      const cur = getEffectiveUserId();
      if (cur && location.href.includes(cur)) {
        return location.href.split(cur).join(encodeURIComponent(id));
      }
      return null;
    }

    // ЛКМ — в текущей вкладке; средняя кнопка (вызывает с newTab) — в новой
    function openProfile(id, newTab = false) {
      const url = profileUrl(id);
      if (!url) return showToast(t("toast.needTemplate"), true);
      if (newTab) window.open(url, "_blank");
      else location.href = url;
    }

    // Кликабельный элемент профиля: ЛКМ — здесь, средняя кнопка — новая вкладка
    function bindProfileLink(el, open) {
      el.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        open(false);
      });
      el.addEventListener("auxclick", (e) => {
        if (e.button !== 1) return;
        e.preventDefault();
        e.stopPropagation();
        open(true);
      });
    }

    // Профили, у которых ник точно совпадает с данным (регистр важен)
    function profsByNick(nick) {
      return Object.entries(DATA.profileMessages).filter(([, d]) => {
        const p = typeof d === "string" ? "" : d.nick || "";
        return p === nick;
      });
    }

    // Ник в списке → профиль: один сразу, несколько — выбор из списка
    function openProfileByNick(nick, newTab = false) {
      const matches = profsByNick(nick);
      if (!matches.length) return;
      if (matches.length === 1) {
        openProfile(matches[0][0], newTab);
        return;
      }
      showProfileChooser(nick, matches);
    }

    // Всплышка о связи ника с профилем (наведение на 🔗)
    const linkTipEl = document.createElement("div");
    linkTipEl.className = "vm-link-tip";
    shadow.appendChild(linkTipEl);

    function showLinkTip(el) {
      linkTipEl.textContent = t("link.tip");
      linkTipEl.style.display = "block";
      const r = el.getBoundingClientRect();
      linkTipEl.style.left = Math.max(
        8,
        Math.min(r.left - 60, window.innerWidth - 330),
      ) + "px";
      linkTipEl.style.top = r.bottom + 8 + "px";
    }
    function hideLinkTip() {
      linkTipEl.style.display = "none";
    }

    function showProfileChooser(nick, matches) {
      const overlay = document.createElement("div");
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;pointer-events:auto;";
      const items = matches
        .map(
          ([id, d]) => `
          <button class="vm-btn vm-btn-ghost vm-choose-item" data-choose="${escapeHtml(id)}" style="width:100%;text-align:left;margin-bottom:6px;">
              <strong style="color:#a3b1ff;">${escapeHtml(id)}</strong>
              <span style="opacity:0.7;"> — ${escapeHtml(typeof d === "string" ? d : d.msg || "")}</span>
          </button>`,
        )
        .join("");
      overlay.innerHTML = `
        <div style="width:380px;max-width:92vw;max-height:80vh;overflow-y:auto;background:linear-gradient(160deg,#1a1a2e,#16213e);border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:20px;color:#e0e0e0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:13px;line-height:1.5;box-shadow:0 24px 80px rgba(0,0,0,0.6);">
          <div style="font-size:15px;font-weight:700;color:#fff;margin:0 0 4px;">${t("choose.title")}</div>
          <div style="font-size:12px;color:#888;margin:0 0 12px;">${t("choose.forNick", { nick })}</div>
          ${items}
          <div style="display:flex;justify-content:flex-end;margin-top:10px;">
            <button class="vm-btn vm-btn-primary" data-choose="close">${t("ui.ok")}</button>
          </div>
        </div>`;
      shadow.appendChild(overlay);
      const close = () => overlay.remove();
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) close();
      });
      overlay.querySelectorAll("[data-choose]").forEach((b) => {
        const id = b.dataset.choose;
        if (id === "close") {
          b.onclick = close;
          return;
        }
        bindProfileLink(b, (newTab) => {
          openProfile(id, newTab);
          close();
        });
      });
    }

    // Шаблон URL из примера: URL с ID, заменённым на {id} (точная форма страницы)
    function suggestTemplate(url, id) {
      if (!url || !id) return "";
      const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const idRe = new RegExp("(?<![\\w])" + esc(id) + "(?![\\w])");
      const m = idRe.exec(url);
      if (!m) return "";
      return url.slice(0, m.index) + "{id}" + url.slice(m.index + id.length);
    }

    function suggestPattern(url, id, url2) {
      const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // ID можно не вводить: при двух URL он угадывается из различий
      if (!id && url2) id = guessId(url, url2);
      if (!id) return "";
      const cap = /^\d+$/.test(id) ? "(\\d+)" : "([^/?#&]+)";
      // Два примера одного сайта: различающиеся сегменты — джокеры,
      // сегмент с ID — группа захвата. Работает для всех профилей сайта.
      if (url2) {
        const gen = generalizePattern(url, id, url2, esc, cap);
        if (gen) return gen;
      }
      let u;
      try {
        u = new URL(url);
      } catch (e) {
        return "";
      }
      // Паттерн НЕ «рыхлый»: хост + точная форма URL профиля (с хвостом
      // и query) — работает именно со страницей профиля, а не со всем сайтом
      const scoped = u.origin + u.pathname + u.search;
      const idRe = new RegExp("(?<![\\w])" + esc(id) + "(?![\\w])");
      const m = idRe.exec(scoped);
      if (!m) return "";
      const rest = esc(scoped.slice(m.index + id.length));
      // Если хвоста после ID нет — требуем границу сегмента/параметра,
      // чтобы «12345» не вытащилось из «12345xyz»; если хвост есть — он сам
      // и является точным продолжением
      return "^" + esc(scoped.slice(0, m.index)) + cap + (rest || "(?![^/?#&])");
    }

    // Параметры запроса парами [key, value, hasEq]; порядок как в URL
    function queryPairs(search) {
      if (!search || search === "?") return [];
      return search
        .slice(1)
        .split("&")
        .filter(Boolean)
        .map((kv) => {
          const i = kv.indexOf("=");
          return i === -1 ? [kv, "", false] : [kv.slice(0, i), kv.slice(i + 1), true];
        });
    }

    // Обобщение по двум URL: сегменты пути и параметры запроса сравниваются
    // по-отдельности. Совпадающие — литерал, различающиеся — джокер,
    // кусок с ID — группа захвата. Работает и для /seller/name/123/,
    // и для ?showuser=123.
    function generalizePattern(url1, id, url2, esc, cap) {
      try {
        if (!id) return "";
        const u1 = new URL(url1);
        const u2 = new URL(url2);
        const p1 = (u1.origin + u1.pathname).split("/");
        const p2 = (u2.origin + u2.pathname).split("/");
        if (p1.length !== p2.length) return "";
        const q1 = queryPairs(u1.search);
        const q2 = queryPairs(u2.search);
        if (q1.length !== q2.length) return "";
        const q2map = new Map(q2.map((p) => [p[0], p]));
        let idUsed = false;

        const pathParts = [];
        for (let i = 0; i < p1.length; i++) {
          if (!idUsed && p1[i] === id) {
            pathParts.push(cap);
            idUsed = true;
          } else if (p1[i] === p2[i]) {
            pathParts.push(esc(p1[i]));
          } else {
            pathParts.push("[^/?#&]+");
          }
        }

        const queryParts = [];
        for (const [k, v1, hasEq] of q1) {
          const other = q2map.get(k);
          if (!other) return "";
          const v2 = other[1];
          const hasEq2 = other[2];
          if (v1 === v2 && hasEq === hasEq2) {
            queryParts.push(hasEq ? esc(k + "=" + v1) : esc(k));
          } else if (!idUsed && v1 === id) {
            queryParts.push(esc(k + "=") + cap);
            idUsed = true;
          } else {
            queryParts.push(esc(k + "=") + "[^/?#&]+");
          }
        }

        if (!idUsed) return "";
        let s = pathParts.join("/");
        if (queryParts.length) s += "\\?" + queryParts.join("&");
        if (u1.hash || u2.hash) {
          if (u1.hash !== u2.hash) return "";
          s += esc(u1.hash);
        }
        return "^" + s;
      } catch (e) {
        return "";
      }
    }

    // Кандидаты в ID: различающиеся сегменты пути и значения query-параметров
    function diffSegments(url1, url2) {
      try {
        const u1 = new URL(url1);
        const u2 = new URL(url2);
        const out = [];
        const p1 = (u1.origin + u1.pathname).split("/");
        const p2 = (u2.origin + u2.pathname).split("/");
        if (p1.length === p2.length) {
          for (let i = 0; i < p1.length; i++) {
            if (p1[i] && p1[i] !== p2[i]) out.push(p1[i]);
          }
        }
        const q2map = new Map(queryPairs(u2.search).map((p) => [p[0], p[1]]));
        for (const [k, v] of queryPairs(u1.search)) {
          if (q2map.has(k) && q2map.get(k) !== v) out.push(v);
        }
        return out;
      } catch (e) {
        return [];
      }
    }

    // Угаданный ID: из различающихся сегментов предпочитаем последний
    // числовой (обычно ID — в хвосте URL), иначе — последний различающийся
    function guessId(url1, url2) {
      const cand = diffSegments(url1, url2);
      const nums = cand.filter((s) => /^\d+$/.test(s));
      return nums[nums.length - 1] || cand[cand.length - 1] || "";
    }

    // null — не найден, undefined — regex неверен, строка — ID
    function extractByPattern(pattern, url) {
      try {
        const m = url.match(new RegExp(pattern));
        if (!m || m.length < 2) return null;
        for (let i = m.length - 1; i >= 1; i--) {
          if (m[i]) return m[i];
        }
        return null;
      } catch (e) {
        return undefined;
      }
    }

    function openRememberSite() {
      const overlay = document.createElement("div");
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;pointer-events:auto;";
      overlay.innerHTML = `
        <div style="width:400px;max-width:92vw;background:linear-gradient(160deg,#1a1a2e,#16213e);border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:20px;color:#e0e0e0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:13px;line-height:1.5;box-shadow:0 24px 80px rgba(0,0,0,0.6);">
          <div style="font-size:15px;font-weight:700;color:#fff;margin:0 0 12px;">${t("prof.rememberTitle")}</div>

          <div style="font-size:11px;color:#888;margin:0 0 4px;">${t("prof.rememberUrl")}</div>
          <input class="vm-input" id="vmRsUrl" style="margin-bottom:10px;">

          <div style="font-size:11px;color:#888;margin:0 0 4px;">${t("prof.rememberUrl2")}</div>
          <input class="vm-input" id="vmRsUrl2" style="margin-bottom:10px;">

          <div style="display:flex;gap:6px;margin-bottom:10px;">
            <input class="vm-input" id="vmRsId" placeholder="${t("prof.rememberIdPh")}" style="flex:1;">
            <button class="vm-btn vm-btn-ghost" id="vmRsGen" style="flex-shrink:0;">${t("prof.rememberGen")}</button>
          </div>

          <div style="font-size:11px;color:#888;margin:0 0 4px;">${t("prof.rememberPattern")}</div>
          <input class="vm-input" id="vmRsPattern" style="font-family:monospace;margin-bottom:8px;">

          <div id="vmRsPreview" style="min-height:20px;font-size:12px;margin:0 0 10px;white-space:pre-line;"></div>

          <div style="font-size:11px;color:#777;margin:0 0 14px;">${t("prof.rememberHelp")}</div>

          <div style="display:flex;gap:8px;">
            <button class="vm-btn vm-btn-ghost" id="vmRsCancel" style="flex:1;">✕</button>
            <button class="vm-btn vm-btn-primary" id="vmRsSave" style="flex:1;">${t("prof.rememberSave")}</button>
          </div>
        </div>
      `;
      shadow.appendChild(overlay);

      const urlIn = overlay.querySelector("#vmRsUrl");
      const url2In = overlay.querySelector("#vmRsUrl2");
      const idIn = overlay.querySelector("#vmRsId");
      const patIn = overlay.querySelector("#vmRsPattern");
      const preview = overlay.querySelector("#vmRsPreview");
      urlIn.value = location.href;

      const refreshPreview = () => {
        const pat = patIn.value.trim();
        const url2 = url2In.value.trim();
        const id1 = extractByPattern(pat, urlIn.value.trim());
        const id2 = url2 ? extractByPattern(pat, url2) : undefined;
        if (id1 === undefined || id2 === undefined) {
          preview.style.color = "#e0a13d";
          preview.textContent = t("prof.rememberErr");
        } else if (id1 === null || id2 === null) {
          preview.style.color = "#e05c5c";
          preview.textContent = t("prof.rememberNone");
        } else {
          preview.style.color = "#7dcea0";
          const lines = [t("prof.rememberOk", { id: id1 })];
          if (url2) lines.push(t("prof.rememberOk2", { id: id2 }));
          preview.textContent = lines.join("\n");
        }
      };

      // ID можно не вводить: при двух URL угадываем из различий
      // и сразу генерируем паттерн (поле заполняется само)
      const maybeAutoId = () => {
        const u1 = urlIn.value.trim();
        const u2 = url2In.value.trim();
        if (!u1 || !u2) return false;
        const guess = guessId(u1, u2);
        if (!guess) return false;
        const cur = idIn.value.trim();
        if (!cur || idIn.dataset.auto === cur) {
          idIn.value = guess;
          idIn.dataset.auto = guess;
        }
        return true;
      };

      const autoGenerate = () => {
        if (!maybeAutoId()) return;
        const u1 = urlIn.value.trim();
        const u2 = url2In.value.trim();
        const id = idIn.value.trim();
        if (!id) return;
        const pat = suggestPattern(u1, id, u2);
        if (pat) {
          patIn.value = pat;
          refreshPreview();
        }
      };

      overlay.querySelector("#vmRsGen").onclick = () => {
        maybeAutoId();
        const pat = suggestPattern(
          urlIn.value.trim(),
          idIn.value.trim(),
          url2In.value.trim(),
        );
        if (!pat) return showToast(t("toast.patternNoId"), true);
        patIn.value = pat;
        refreshPreview();
      };
      patIn.oninput = refreshPreview;
      urlIn.oninput = () => {
        autoGenerate();
        refreshPreview();
      };
      url2In.oninput = () => {
        autoGenerate();
        refreshPreview();
      };
      idIn.oninput = () => {
        if (idIn.value.trim() !== idIn.dataset.auto) delete idIn.dataset.auto;
        refreshPreview();
      };

      overlay.querySelector("#vmRsCancel").onclick = () => overlay.remove();
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) overlay.remove();
      });

      overlay.querySelector("#vmRsSave").onclick = () => {
        const pat = patIn.value.trim();
        if (!pat) return showToast(t("toast.fillBoth"), true);
        const id = extractByPattern(pat, urlIn.value.trim());
        if (id === undefined) return showToast(t("toast.patternInvalid"), true);
        const list = DATA.settings.userIdPatterns || [];
        if (list.includes(pat)) return showToast(t("toast.patternExists"), true);
        list.push(pat);
        DATA.settings.userIdPatterns = list;
        // Шаблон URL для открытия профилей — из ID в примере
        const rid = idIn.value.trim() || id;
        const tmpl = suggestTemplate(urlIn.value.trim(), rid);
        if (tmpl) DATA.settings.profileUrlTemplate = tmpl;
        saveData(DATA);
        // синхронизируем textarea в настройках
        const ta = modal.querySelector("#vmPatterns");
        if (ta) ta.value = list.join("\n");
        overlay.remove();
        updateRememberSiteBtn();
        showToast(t("toast.patternSaved"));
      };

      refreshPreview();
    }

    modal.querySelector("#vmRememberSite").onclick = openRememberSite;

    // Кнопка «Запомнить сайт»: если паттерн уже есть — показываем, что сайт запомнен
    function updateRememberSiteBtn() {
      const btn = modal.querySelector("#vmRememberSite");
      if (!btn) return;
      // Steam распознаётся автоматически (g_rgProfileData) — паттерн не нужен
      if (location.hostname.includes("steamcommunity.com")) {
        btn.textContent = t("prof.rememberSiteAuto");
        btn.classList.add("vm-btn-saved");
        return;
      }
      // Сайт «запомнен», если есть паттерн, привязанный к его хосту
      // (обученные паттерны содержат хост) — это переживает перезагрузку
      // и не зависит от того, на какой странице сайта мы сейчас.
      const escHost = location.hostname
        .replace(/^www\./, "")
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const saved = (DATA.settings.userIdPatterns || []).some(
        (p) => typeof p === "string" && p.includes(escHost),
      );
      btn.textContent = saved
        ? t("prof.rememberSiteSaved")
        : t("prof.rememberSite");
      btn.classList.toggle("vm-btn-saved", saved);
    }
    updateRememberSiteBtn();

    // Settings
    const saveSettings = (silent) => {
      DATA.settings.nickColor = modal.querySelector("#vmNickColor").value;
      DATA.settings.centerColor = modal.querySelector("#vmCenterColor").value;
      DATA.settings.centerBorder = modal.querySelector("#vmCenterBorder").value;
      DATA.settings.centerSize = modal.querySelector("#vmCenterSize").value;
      DATA.settings.showForever = modal.querySelector("#vmShowForever").checked;
      DATA.settings.autoHideSeconds =
        Number(modal.querySelector("#vmAutoHideSec").value) || 5;
      DATA.settings.dvdMode = modal.querySelector("#vmDvdMode").checked;
      DATA.settings.dvdSpeed = Number(modal.querySelector("#vmDvdSpeed").value) || 120;
      DATA.settings.fabOpacity =
        Number(modal.querySelector("#vmFabOpacity").value) || 100;
      DATA.settings.userIdPatterns = modal
        .querySelector("#vmPatterns")
        .value.split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      saveData(DATA);
      if (!silent) showToast(t("toast.settingsSaved"));
    };

    modal.querySelector("#vmNickColor").onchange = () => {
      saveSettings();
      // Обновляем color picker в форме добавления ника, если пользователь не менял его вручную
      modal.querySelector("#vmNewNickColor").value =
        modal.querySelector("#vmNickColor").value;
      modal.querySelector("#vmBulkColor").value =
        modal.querySelector("#vmNickColor").value;
    };
    modal.querySelector("#vmCenterColor").oninput = () => {
      saveSettings(true);
      applyCenterMsgLive();
    };
    modal.querySelector("#vmCenterColor").onchange = saveSettings;
    modal.querySelector("#vmCenterBorder").oninput = () => {
      saveSettings(true);
      applyCenterMsgLive();
    };
    modal.querySelector("#vmCenterBorder").onchange = saveSettings;
    modal.querySelector("#vmCenterSize").oninput = () => {
      saveSettings(true);
      applyCenterMsgLive();
    };
    modal.querySelector("#vmCenterSize").onchange = saveSettings;
    modal.querySelector("#vmShowForever").onchange = () => {
      saveSettings();
      syncProfileMsgControls();
      applyCenterMsgLive();
    };
    modal.querySelector("#vmAutoHideSec").oninput = () => {
      saveSettings(true);
      applyCenterMsgLive();
    };
    modal.querySelector("#vmAutoHideSec").onchange = saveSettings;
    modal.querySelector("#vmDvdMode").onchange = () => {
      saveSettings();
      syncProfileMsgControls();
      applyCenterMsgLive();
    };
    modal.querySelector("#vmDvdSpeed").oninput = () => {
      saveSettings(true);
      applyCenterMsgLive();
    };
    modal.querySelector("#vmDvdSpeed").onchange = saveSettings;
    // Прозрачность FAB — живой предпросмотр при движении ползунка
    modal.querySelector("#vmFabOpacity").oninput = () => {
      const v = Number(modal.querySelector("#vmFabOpacity").value) || 100;
      fab.style.opacity = String(v / 100);
    };
    modal.querySelector("#vmFabOpacity").onchange = saveSettings;
    modal.querySelector("#vmPatterns").onblur = saveSettings;

    // Связка контролов сообщения профиля: без «показывать всегда»
    // таймер и DVD не нужны (сообщение всё равно исчезнет)
    function syncProfileMsgControls() {
      const forever = modal.querySelector("#vmShowForever").checked;
      const dvd = modal.querySelector("#vmDvdMode").checked;
      modal.querySelector("#vmAutoHideSec").disabled = forever;
      modal.querySelector("#vmDvdMode").disabled = !forever;
      modal.querySelector("#vmDvdSpeed").disabled = !forever || !dvd;
    }
    syncProfileMsgControls();
    // Кастомный селект языка
    const langBtn = modal.querySelector("#vmLangBtn");
    const langLabel = modal.querySelector("#vmLangLabel");
    const langList = modal.querySelector("#vmLangList");
    const LANG_NAMES = { en: "English", ru: "Русский" };
    const syncLangSelect = () => {
      const cur = uiLang();
      langLabel.textContent = LANG_NAMES[cur] || LANG_NAMES.en;
      langList.querySelectorAll(".vm-select-item").forEach((b) => {
        b.classList.toggle("selected", b.dataset.lang === cur);
      });
    };
    syncLangSelect();
    langBtn.onclick = (e) => {
      e.stopPropagation();
      langList.hidden = !langList.hidden;
    };
    langList.querySelectorAll(".vm-select-item").forEach((b) => {
      b.onclick = () => {
        const lang = b.dataset.lang === "ru" ? "ru" : "en";
        DATA.settings.lang = lang;
        saveData(DATA);
        GM_setValue(LANG_PREF_KEY, lang); // преференс для новых сайтов
        applyLangToAllSites(lang);
        rebuildUI();
      };
    });
    // Клик мимо списка — закрыть
    if (uiSelectCleanup) uiSelectCleanup();
    const onDocClick = () => {
      langList.hidden = true;
    };
    document.addEventListener("click", onDocClick);
    uiSelectCleanup = () => {
      document.removeEventListener("click", onDocClick);
    };

    // Export All Sites
    modal.querySelector("#vmExportAll").onclick = () => {
      const allKeys = GM_listValues().filter((k) => k.startsWith("vm_"));
      const allData = {};
      for (const key of allKeys) {
        const raw = GM_getValue(key, null);
        if (raw) allData[key] = JSON.parse(raw);
      }
      const json = JSON.stringify(allData, null, 2);
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `universal_marker_ALL_${Date.now()}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      showToast(t("toast.exportFile", { n: allKeys.length }));
    };

    // Import All Sites
    modal.querySelector("#vmImportAll").onclick = () => {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".json";
      input.onchange = (e) => {
        const reader = new FileReader();
        reader.onload = (ev) => {
          try {
            const allData = JSON.parse(ev.target.result);
            let count = 0;
            for (const [key, val] of Object.entries(allData)) {
              if (key.startsWith("vm_") && val) {
                GM_setValue(key, JSON.stringify(val));
                count++;
              }
            }
            const currentRaw = GM_getValue(STORAGE_KEY, null);
            if (currentRaw) {
              const parsed = JSON.parse(currentRaw);
              Object.assign(DATA, parsed);
              pattern = buildPattern();
              renderLists();
            }
            showToast(t("toast.imported", { n: count }));
          } catch (err) {
            showToast(t("toast.errorPrefix") + err.message, true);
          }
        };
        reader.readAsText(e.target.files[0]);
      };
      input.click();
    };

    // Refresh
    modal.querySelector("#vmRefresh").onclick = () => location.reload();

    // ========== LICENSE (модалка) ==========
    function showLicense() {
      const overlay = document.createElement("div");
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;pointer-events:auto;";
      overlay.innerHTML = `
        <div style="width:380px;max-width:90vw;background:linear-gradient(160deg,#1a1a2e,#16213e);border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:20px;color:#e0e0e0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:13px;line-height:1.55;box-shadow:0 24px 80px rgba(0,0,0,0.6);">
          <div style="font-size:15px;font-weight:700;color:#fff;margin:0 0 10px;">${t("lic.title")}</div>
          <p style="margin:0 0 10px">
            <strong>CC BY-NC-ND 4.0</strong><br/>
            Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International
          </p>
          <div style="margin:0 0 10px;font-size:12px">
            <div style="margin:3px 0">${t("lic.free")}</div>
            <div style="margin:3px 0">${t("lic.share")}</div>
            <div style="margin:3px 0">${t("lic.commercial")}</div>
            <div style="margin:3px 0">${t("lic.derivatives")}</div>
          </div>
          <p style="margin:0 0 14px;font-size:11px;color:#888">
            ${t("lic.commercialNote")}
          </p>
          <div style="display:flex;gap:8px;justify-content:flex-end;">
            <button class="vm-btn vm-btn-ghost" data-license="full">${t("lic.full")}</button>
            <button class="vm-btn vm-btn-primary" data-license="close">${t("ui.ok")}</button>
          </div>
        </div>`;
      shadow.appendChild(overlay);
      const close = () => overlay.remove();
      overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
      overlay.querySelector('[data-license="close"]').addEventListener("click", close);
      overlay.querySelector('[data-license="full"]').addEventListener("click", () => {
        window.open("https://github.com/Vidrimers/Universal-marker/blob/master/LICENSE", "_blank");
      });
    }

    // Help — модалка, как «Лицензия»
    function showHelp() {
      const overlay = document.createElement("div");
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;pointer-events:auto;";
      overlay.innerHTML = `
        <div style="width:420px;max-width:92vw;max-height:80vh;display:flex;flex-direction:column;background:linear-gradient(160deg,#1a1a2e,#16213e);border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:20px;color:#e0e0e0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:13px;line-height:1.55;box-shadow:0 24px 80px rgba(0,0,0,0.6);">
          <div style="font-size:15px;font-weight:700;color:#fff;margin:0 0 10px;">${t("help.title")}</div>
          <div class="vm-help" style="flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding-right:8px;">
            ${t("help.nicksP")}
            ${t("help.nicksExP")}
            ${t("help.profilesP")}
            ${t("help.profilesExP")}
            ${t("help.patternsP")}
            ${t("help.exportP")}
            ${t("help.storageP")}
          </div>
          <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px;">
            <button class="vm-btn vm-btn-primary" data-help="close">${t("ui.ok")}</button>
          </div>
        </div>`;
      shadow.appendChild(overlay);
      const close = () => overlay.remove();
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) close();
      });
      overlay.querySelector('[data-help="close"]').addEventListener("click", close);
    }

    // ===== Одна форма редактирования за раз =====
    let editConfirmEl = null;

    // Диалог «профиль уже есть»: показывает сохранённые данные,
    // перезаписать новыми / открыть правку (клик мимо — отмена)
    function showProfExists(existing, newNick, newMsg, onOverwrite, onEdit) {
      const overlay = document.createElement("div");
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;pointer-events:auto;";
      const cell = (label, val) =>
        `<div style="margin:0 0 6px;"><div style="font-size:10px;color:#888;">${label}</div><div style="white-space:pre-wrap;word-break:break-all;color:#e0e0e0;">${escapeHtml(val) || "—"}</div></div>`;
      overlay.innerHTML = `
        <div style="width:360px;max-width:92vw;background:linear-gradient(160deg,#1a1a2e,#16213e);border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:18px;color:#e0e0e0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:13px;line-height:1.5;box-shadow:0 24px 80px rgba(0,0,0,0.6);">
          <div style="font-size:14px;font-weight:700;color:#fff;margin:0 0 12px;">${t("prof.existsTitle")}</div>
          <div style="font-size:11px;color:#888;margin:0 0 4px;">${t("prof.existsCurrent")}</div>
          ${cell(t("prof.existsId"), existing.id)}
          ${cell(t("prof.existsNick"), existing.nick)}
          ${cell(t("prof.existsMsg"), existing.msg)}
          <div style="font-size:11px;color:#888;margin:12px 0 4px;">${t("prof.existsNew")}</div>
          ${cell(t("prof.existsNick"), newNick)}
          ${cell(t("prof.existsMsg"), newMsg)}
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:14px;">
            <button class="vm-btn vm-btn-ghost" data-ex="cancel" style="flex:1 1 0;min-width:0;padding:8px 10px;font-size:12px;">${t("prof.existsCancel")}</button>
            <button class="vm-btn vm-btn-ghost" data-ex="edit" style="flex:1 1 0;min-width:0;padding:8px 10px;font-size:12px;">${t("prof.existsEdit")}</button>
            <button class="vm-btn vm-btn-primary" data-ex="overwrite" style="flex:1 1 0;min-width:0;padding:8px 10px;font-size:12px;">${t("prof.existsOverwrite")}</button>
          </div>
        </div>`;
      shadow.appendChild(overlay);
      const close = () => overlay.remove();
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) close();
      });
      overlay.querySelector('[data-ex="cancel"]').onclick = close;
      overlay.querySelector('[data-ex="overwrite"]').onclick = () => {
        close();
        onOverwrite();
      };
      overlay.querySelector('[data-ex="edit"]').onclick = () => {
        close();
        onEdit();
      };
    }

    // Диалог о несохранённых правках: сохранить / выбросить (клик мимо — отмена)
    function showEditConfirm(onSave, onDiscard) {
      if (editConfirmEl) editConfirmEl.remove();
      const overlay = document.createElement("div");
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;pointer-events:auto;";
      overlay.innerHTML = `
        <div style="width:320px;max-width:92vw;background:linear-gradient(160deg,#1a1a2e,#16213e);border:1px solid rgba(255,255,255,0.08);border-radius:16px;padding:18px;color:#e0e0e0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;font-size:13px;line-height:1.5;box-shadow:0 24px 80px rgba(0,0,0,0.6);">
          <div style="font-size:14px;font-weight:700;color:#fff;margin:0 0 14px;">${t("edit.unsaved")}</div>
          <div style="display:flex;gap:8px;justify-content:flex-end;">
            <button class="vm-btn vm-btn-ghost" data-edit="discard">${t("edit.discard")}</button>
            <button class="vm-btn vm-btn-primary" data-edit="save">${t("edit.save")}</button>
          </div>
        </div>`;
      shadow.appendChild(overlay);
      editConfirmEl = overlay;
      const close = () => {
        overlay.remove();
        if (editConfirmEl === overlay) editConfirmEl = null;
      };
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) close(); // клик мимо — остаёмся в текущей форме
      });
      overlay.querySelector('[data-edit="save"]').addEventListener("click", () => {
        close();
        onSave();
      });
      overlay.querySelector('[data-edit="discard"]').addEventListener("click", () => {
        close();
        onDiscard();
      });
    }

    // Переключение на другую форму редактирования: если текущая открыта —
    // решаем, что делать с её правками (ничего не теряется молча)
    function switchEdit(openForm, reopen) {
      const current = modal.querySelector(".vm-edit-row");
      const openFresh = () => {
        renderLists();
        reopen();
      };
      if (!current) {
        openForm();
        return;
      }
      const dirty = current._isDirty && current._isDirty();
      if (!dirty) {
        openFresh();
        return;
      }
      showEditConfirm(
        () => {
          const saveBtn = current.querySelector(".vm-save-nick, .vm-save-prof");
          if (saveBtn) saveBtn.click(); // сохранение уже перерисовывает список
          else renderLists();
          reopen();
        },
        openFresh,
      );
    }

    // Bug report — тело issue подставляется на языке интерфейса
    function openBugReport() {
      const ver =
        (typeof GM_info !== "undefined" && GM_info.script && GM_info.script.version) ||
        CURRENT_VERSION;
      const body = encodeURIComponent(
        [
          t("bug.version") + ver,
          t("bug.browser"),
          "",
          t("bug.steps"),
          "1. ",
          "2. ",
          "",
          t("bug.expected"),
          "",
          t("bug.actual"),
          "",
          t("bug.extra"),
          "- ",
        ].join("\n"),
      );
      window.open(
        "https://github.com/Vidrimers/Universal-marker/issues/new?title=" +
          encodeURIComponent(t("bug.title")) +
          "&body=" +
          body,
        "_blank",
      );
    }
    modal.querySelector("#vmReport").onclick = () => openBugReport();

    // Help
    modal.querySelector("#vmHelpLink").onclick = (e) => {
      e.preventDefault();
      showHelp();
    };

    // License
    modal.querySelector("#vmLicenseLink").onclick = (e) => {
      e.preventDefault();
      showLicense();
    };

    // восстановление состояния панели после перезагрузки (для каждого сайта своё)
    if (DATA.settings.uiOpen) openModal();
  }

  // ========== ЗАПУСК ==========

  // На Steam используем g_rgProfileData для определения ID (работает для vanity URL)
  function getEffectiveUserId() {
    if (location.hostname.includes("steamcommunity.com")) {
      try {
        const pd = unsafeWindow.g_rgProfileData;
        if (pd && pd.steamid) return pd.steamid;
      } catch (e) {}
    }
    return getUserIdFromUrl();
  }

  const userId = getEffectiveUserId();
  const profOnPage = userId ? getProfData(userId) : null;
  if (profOnPage && profOnPage.msg) {
    setTimeout(() => showCenterMessage(profOnPage.msg), 300);
  }

  // Синхронизируем ники Steam (проверяем переименования) — потом запускаем подсветку
  syncSteamNicks(() => {
    processNode(document.body);
  });

  const observer = new MutationObserver((mutations) => {
    if (rehighlighting) return;
    for (const mut of mutations) {
      for (const node of mut.addedNodes) {
        const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node;
        if (el && el.closest(`[${MARKER_ATTR}]`)) continue;
        processNode(node);
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  createUI();
})();