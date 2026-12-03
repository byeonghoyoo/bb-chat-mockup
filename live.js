// 即時諮詢 데모 — 말풍선 → 환영 패널(우리 디자인) → Chatwoot 채팅창.
// 대화는 Chatwoot 창에서 하고, 여기서는 입구(말풍선·환영 패널)와 다시 온 고객 처리만 맡는다.
(function () {
  "use strict";
  var cfg = window.BB_CHAT;
  if (!cfg || !cfg.websiteToken) return;

  var $ = function (id) { return document.getElementById(id); };
  var orb = $("orb"), teaser = $("teaser"), count = $("count"), panel = $("panel");
  var viewNew = $("viewNew"), viewBack = $("viewBack"), chips = $("chips");
  var K = { id: "bb_chat_id", started: "bb_chat_started", teaser: "bb_chat_teaser_off" };
  var store = {
    get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 저장 불가 환경: 그 세션만 동작 */ } },
  };

  // ── 고객 열쇠 ─────────────────────────────────────────────
  // 주소에 ?c=<열쇠> 가 있으면 그 열쇠로 같은 대화를 잇는다(다른 기기에서 이어하기).
  // 데모는 열쇠만으로 잇는다. 운영에서는 서버가 서명한 값(HMAC)을 함께 확인해야 한다.
  var KEY_RE = /^[a-z0-9]{24,40}$/;
  function newKey() {
    var a = new Uint8Array(18); crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return (b % 36).toString(36); }).join("") + Date.now().toString(36);
  }
  var fromLink = new URLSearchParams(location.search).get("c");
  var key = (fromLink && KEY_RE.test(fromLink)) ? fromLink : (store.get(K.id) || newKey());
  if (fromLink && KEY_RE.test(fromLink)) store.set(K.started, "1");
  store.set(K.id, key);
  var unread = 0;
  var picked = null;

  // ── 시술 버튼 ─────────────────────────────────────────────
  function chip(label, code) {
    var b = document.createElement("button");
    b.type = "button"; b.className = "chip"; b.textContent = label;
    b.dataset.code = code; b.setAttribute("aria-pressed", "false");
    b.addEventListener("click", function () {
      picked = (picked && picked.code === code) ? null : { code: code, label: label };
      Array.prototype.forEach.call(chips.children, function (c) {
        c.setAttribute("aria-pressed", String(!!picked && c.dataset.code === picked.code));
      });
    });
    return b;
  }
  fetch("data/treatments.json").then(function (r) { return r.json(); }).then(function (t) {
    t.items.forEach(function (it) { chips.appendChild(chip(it.tw, it.code)); });
    chips.appendChild(chip("還不確定", "unsure"));
    // 광고 주소의 ?t=<시술코드> 는 미리 골라 둔다.
    var pre = new URLSearchParams(location.search).get("t");
    var hit = pre && Array.prototype.filter.call(chips.children, function (c) { return c.dataset.code === pre; })[0];
    if (hit) hit.click();
  }).catch(function () { /* 목록을 못 읽어도 대화 시작은 된다 */ });

  // ── 패널 열고 닫기 ─────────────────────────────────────────
  function isBack() { return store.get(K.started) === "1"; }
  function openPanel() {
    var back = isBack();
    viewNew.hidden = back; viewBack.hidden = !back;
    $("unreadHint").textContent = unread > 0 ? "有 " + unread + " 則新回覆" : "";
    $("moveUrl").value = location.origin + location.pathname + "?c=" + key;
    panel.hidden = false; orb.setAttribute("aria-expanded", "true");
    hideTeaser(true);
    (back ? $("resume") : $("start")).focus();
  }
  function closePanel(focusBack) {
    panel.hidden = true; orb.setAttribute("aria-expanded", "false");
    if (focusBack) orb.focus();
  }
  function hideTeaser(remember) { teaser.hidden = true; if (remember) store.set(K.teaser, "1"); }

  function openChat() {
    store.set(K.started, "1");
    if (picked && window.$chatwoot) window.$chatwoot.setCustomAttributes({ interest_treatment: picked.label });
    closePanel(false);
    if (window.$chatwoot) window.$chatwoot.toggle("open");
  }

  orb.addEventListener("click", function () {
    // Chatwoot 창이 열려 있으면 닫기만 한다.
    if (document.querySelector(".woot-widget-holder:not(.woot--hide)")) { window.$chatwoot.toggle("close"); return; }
    if (panel.hidden) openPanel(); else closePanel(true);
  });
  teaser.addEventListener("click", openPanel);
  $("panelClose").addEventListener("click", function () { closePanel(true); });
  $("start").addEventListener("click", openChat);
  $("resume").addEventListener("click", openChat);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !panel.hidden) closePanel(true); });
  $("moveCopy").addEventListener("click", function () {
    var btn = this, url = $("moveUrl").value;
    var done = function () { btn.textContent = "已複製"; setTimeout(function () { btn.textContent = "複製"; }, 1600); };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, function () { $("moveUrl").select(); });
    else { $("moveUrl").select(); document.execCommand("copy"); done(); }
  });

  // ── Chatwoot ──────────────────────────────────────────────
  // 기본 말풍선은 숨긴다(위치를 폼 위로 잡을 수 없다).
  window.chatwootSettings = { hideMessageBubble: true, position: "right", locale: "zh_TW", type: "standard" };
  window.addEventListener("chatwoot:ready", function () {
    // 같은 열쇠면 같은 고객으로 묶인다. 이름은 필수라 임시 이름을 준다(상담원 화면 표시용).
    window.$chatwoot.setUser(key, { name: "訪客 " + key.slice(0, 4).toUpperCase() });
    orb.disabled = false;
    if (!isBack() && store.get(K.teaser) !== "1") {
      setTimeout(function () {
        if (!panel.hidden || document.querySelector(".woot-widget-holder:not(.woot--hide)")) return;
        teaser.innerHTML = "<b>麗朵皮膚科</b>想了解療程或預約嗎？專員線上為您解答。";
        teaser.hidden = false;
      }, 2500);
    }
  });
  window.addEventListener("chatwoot:on-unread-message-count-changed", function (e) {
    unread = (e.detail && e.detail.unreadMessageCount) || 0;
    count.textContent = unread > 0 ? String(unread) : "";
    $("orbLabel").textContent = unread > 0 ? unread + " 則新回覆" : "";
  });
  window.addEventListener("chatwoot:on-message", function () { store.set(K.started, "1"); });

  var s = document.createElement("script");
  s.src = cfg.baseUrl + "/packs/js/sdk.js"; s.async = true;
  s.onload = function () { window.chatwootSDK.run({ websiteToken: cfg.websiteToken, baseUrl: cfg.baseUrl }); };
  document.head.appendChild(s);
})();
