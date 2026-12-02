"use strict";
/* bb-chat-sim — 대만 랜딩 실시간 상담 목업.
   왼쪽 고객 화면과 오른쪽 상담원 콘솔이 같은 대화 상태(state.conv)를 본다.
   데이터는 전부 가짜이고 localStorage 에만 남는다. */

const $ = (s, r = document) => r.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uid = (p) => p + Math.random().toString(36).slice(2, 10);
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

const LS_STATE = "bbsim:v1", LS_SET = "bbsim:settings", SS_AFTER = "bbsim:after-reload";
const LANDING = "https://tw.global.beautyblossom.kr/";
const TCODE_RE = /^[a-z0-9-]{1,32}$/i;                       // 랜딩 /api/lead 와 같은 규칙
const EMAIL_RE = /[^\s@<>()（）]+@[^\s@<>()（）]+\.[a-z]{2,}/i;
const LINE_RE = /\bline\s*(?:id)?\s*[:：是=]\s*@?([a-z0-9._-]{3,30})/i;   // 구분자가 있어야 ID 로 본다
// 스크립트 모드에서 "금지선 질문"으로 보는 표현. 로컬 AI 모드에서는 답을 막지 않고 표시만 한다.
const FORBIDDEN_RE = /(折扣|打折|便宜|優惠|殺價|議價|保證|一定(?:會|有效)|最(?:好|有效)|預約確定|確定預約|幫我(?:訂|預約)|我(?:該|應該|適合)做|做什麼療程|推薦我|discount)/i;

function load(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } }
function store(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* 저장 실패해도 화면은 계속 */ } }

let copy = {}, treatments = [];
let settings = Object.assign({ hoursOn: true, aiMode: "script", tcode: "", gloss: true }, load(LS_SET) || {});
let state = load(LS_STATE) || freshState();
const ui = { open: false, busy: 0, aiRunning: false, aiQueued: false, playId: 0, nextGloss: "", agentGloss: null, llm: null, banner: "" };
const nodeMaps = { cust: new Map(), agent: new Map() };

function freshState() { return { visitorId: uid("v-"), conv: null, events: [] }; }
function newConv() {
  return {
    id: uid("c-"), createdAt: Date.now(), step: "greet", status: "bot",   // status: bot | open | ai
    tcode: TCODE_RE.test(settings.tcode) ? settings.tcode.toLowerCase() : "general",
    treatment: null, contact: { name: "", email: "", line: "", whatsapp: "" }, contactState: "none", consent: "",
    concern: "", wishDate: "", aiStage: 0, forbiddenHits: 0, fallback: false,
    firstMsg: false, agentReplied: false, contactTracked: false,
    msgs: [], labels: [], notes: [],
    utm: "utm_source=meta · utm_campaign=tw_sample (샘플)",
  };
}

/* ── 문구 ── */
function fill(s, vars, lang) {
  return String(s || "").replace(/\{(\w+)\}/g, (_, k) => {
    const v = vars && vars[k];
    return v == null ? "" : typeof v === "object" ? v[lang] : v;
  });
}
function T(key, vars) {
  const c = copy[key] || { tw: key, ko: "" };
  return { tw: fill(c.tw, vars, "tw"), ko: fill(c.ko, vars, "ko") };
}
const textOf = (m) => (m.key ? T(m.key, m.vars) : { tw: m.text || "", ko: m.gloss || "" });
const treatmentOf = (c) => treatments.find((t) => t.code === c.treatment) || null;
const lastCustomer = (c) => [...c.msgs].reverse().find((m) => m.from === "customer") || null;

/* ── 상태 변경 공통 ── */
function commit() { store(LS_STATE, state); render(); }
function saveSettings() { store(LS_SET, settings); }
function push(m) {
  const msg = Object.assign({ id: uid("m-"), t: Date.now() }, m);
  state.conv.msgs.push(msg);
  return msg;
}
const botText = (key, vars) => push({ from: "bot", kind: "text", key, vars });
const sys = (text) => push({ from: "system", kind: "sys", text });      // 콘솔에만 보임
function addLabel(name, tone) {
  const c = state.conv;
  if (!c.labels.some((l) => l.name === name)) c.labels.push({ name, tone: tone || "" });
}
function track(name, params) {
  console.log("[GA4 목업]", name, params || {});
  state.events.push({ name, t: Date.now(), params: params || {} });
}

/* ── 고객: 말풍선과 접수 흐름 ── */
function openChat() {
  track("chat_button_click");
  const resumed = !!state.conv;
  if (!state.conv) { state.conv = newConv(); startGreet(); }
  ui.open = true;
  track("chat_open", { resumed });
  commit();
  $("#custInput").focus({ preventScroll: true });
}
function closeChat() { ui.open = false; render(); }

function startGreet() {
  const c = state.conv;
  const pre = treatments.find((t) => t.code === c.tcode);
  if (pre) botText("greetPre", { name: { tw: pre.tw, ko: pre.ko } }); else botText("greet");
  push({ from: "bot", kind: "options", pre: pre ? pre.code : "" });
}

function firstMessage(via) {
  const c = state.conv;
  if (c.firstMsg) return;
  c.firstMsg = true;
  track("chat_first_message", { via });
}

function onTreatment(msgId, code) {
  const c = state.conv, m = c.msgs.find((x) => x.id === msgId);
  if (!m || m.done) return;
  const item = treatments.find((t) => t.code === code) || null;
  m.done = "picked"; m.picked = item ? item.code : "unsure";
  c.treatment = item ? item.code : null;
  if (item) addLabel(item.ko);
  const u = T("unsure");
  push({ from: "customer", kind: "text", text: item ? item.tw : u.tw, gloss: item ? item.ko : u.ko });
  firstMessage("chip");
  c.step = "contact";
  askContact();
  commit();
}
function askContact() { botText("askContact"); push({ from: "bot", kind: "contact" }); }

function saveContact(v, via) {
  const c = state.conv;
  for (const k of ["name", "email", "line", "whatsapp"]) if (v[k]) c.contact[k] = String(v[k]).trim();
  c.contactState = "saved";
  c.consent = via === "card" ? "카드에서 동의" : "대화 중 입력(동의 체크 없음)";
  addLabel("연락처확보", "ok");
  if (!c.contactTracked) {
    c.contactTracked = true;
    track("chat_contact_saved", { method: c.contact.email ? "email" : c.contact.line ? "line" : "whatsapp", via });
  }
}
// 오류가 있으면 문구 키를 돌려준다.
function onContactSubmit(msgId, v) {
  const c = state.conv, m = c.msgs.find((x) => x.id === msgId);
  if (!m || m.done) return null;
  if (!v.email && !v.line && !v.whatsapp) return "errContact";
  if (v.email && !new RegExp("^" + EMAIL_RE.source + "$", "i").test(v.email)) return "errEmail";
  if (!v.consent) return "errConsent";
  m.done = "saved";
  saveContact(v, "card");
  botText("contactThanks");
  afterContact();
  return null;
}
function onContactSkip(msgId) {
  const c = state.conv, m = c.msgs.find((x) => x.id === msgId);
  if (!m || m.done) return;
  m.done = "skipped";
  if (c.contactState !== "saved") c.contactState = "skipped";
  botText("contactSkipped");
  afterContact();
}
function afterContact() {
  const c = state.conv;
  if (c.step === "contact") { c.step = "concern"; push({ from: "bot", kind: "concern" }); }
  else if (c.step === "ai") aiTurn();
  commit();
}
function onConcern(msgId, text) {
  const c = state.conv, m = c.msgs.find((x) => x.id === msgId);
  text = text.trim();
  if (!m || m.done || !text) return;
  m.done = "sent";
  push({ from: "customer", kind: "text", text, gloss: ui.nextGloss });
  ui.nextGloss = "";
  firstMessage("card");
  c.concern = text;
  handoff();
  commit();
}

// 카드를 두고 입력창에 바로 쓴 경우: 열려 있던 카드는 지나간 것으로 닫는다.
function closeOpenCards() {
  for (const m of state.conv.msgs) if (["options", "contact", "concern"].includes(m.kind) && !m.done) m.done = "passed";
}
function extractContact(text) {
  const email = (text.match(EMAIL_RE) || [])[0];
  if (email) return { email };
  const line = (text.match(LINE_RE) || [])[1];
  return line ? { line } : null;
}
function onCustomerMessage(kind, text, gloss) {
  const c = state.conv;
  if (!c) return;
  closeOpenCards();
  push({ from: "customer", kind, text, gloss });
  firstMessage(kind);
  const found = kind === "text" ? extractContact(text) : null;
  if (found && c.contactState !== "saved") saveContact(found, "typed");
  if (c.step === "greet") { c.step = "contact"; askContact(); }
  else if (c.step === "contact") {
    if (found) { botText("contactThanks"); c.step = "concern"; push({ from: "bot", kind: "concern" }); }
    else { if (c.contactState === "none") c.contactState = "skipped"; c.concern = text || "(사진)"; handoff(); }
  }
  else if (c.step === "concern") { c.concern = text || "(사진)"; handoff(); }
  else if (c.step === "ai") aiTurn();
  commit();
}

function handoff() {
  const c = state.conv;
  if (settings.hoursOn) {
    c.status = "open"; c.step = "human";
    botText("handoffHuman");
    sys("운영시간 — 상담원에게 넘어옴");
    pulseAgent();
  } else {
    c.status = "ai"; c.step = "ai";
    addLabel("AI응대", "ai");
    botText("handoffAi");
    sys("운영시간 외 — AI가 응대 시작");
    aiTurn();
  }
}

/* ── 운영시간 외 AI ── */
async function aiTurn() {
  const c = state.conv;
  if (!c || c.step !== "ai") return;
  if (ui.aiRunning) { ui.aiQueued = true; return; }
  ui.aiRunning = true; ui.busy++;
  render();
  const convId = c.id;
  let out = [];
  try {
    if (settings.aiMode === "llm") out = await llmReply(c);
    else { await sleep(650); out = scriptReply(c); }
  } finally {
    ui.aiRunning = false; ui.busy--;
  }
  // 그 사이 초기화됐거나 상담원이 이어받았으면 AI 답은 버린다.
  if (state.conv && state.conv.id === convId && state.conv.step === "ai") {
    for (const o of out) push(o);
    updateAiNote();
    commit();
    if (ui.aiQueued) { ui.aiQueued = false; aiTurn(); }
  } else {
    ui.aiQueued = false;
    render();
  }
}

function scriptReply(c) {
  const ai = (key, vars) => ({ from: "ai", kind: "text", key, vars });
  const last = lastCustomer(c);
  if (last && (last.kind === "photo" || FORBIDDEN_RE.test(last.text || ""))) {
    c.forbiddenHits++;
    return [ai("aiForbidden")];
  }
  if (c.aiStage === 0) {
    c.aiStage = 1;
    const it = treatmentOf(c);
    return [it ? ai("aiAskDate", { name: { tw: it.tw, ko: it.ko } }) : ai("aiAskDateGeneric")];
  }
  if (c.aiStage === 1) {
    c.wishDate = last ? last.text : "";
    if (c.contactState === "saved") { c.aiStage = 3; return [ai("aiClose")]; }
    c.aiStage = 2;                                   // 건너뛴 연락처를 여기서 한 번 더 묻는다
    return [ai("aiAskContact"), { from: "bot", kind: "contact", reask: true }];
  }
  if (c.aiStage === 2) {
    c.aiStage = 3;
    return [ai(c.contactState === "saved" ? "aiClose" : "aiCloseNoContact")];
  }
  return [ai("aiAfterClose")];
}

async function llmReply(c) {
  const turns = [];
  for (const m of c.msgs) {
    if (m.from === "system" || (m.kind !== "text" && m.kind !== "photo")) continue;
    const role = m.from === "customer" ? "user" : "assistant";
    const content = m.kind === "photo" ? `[顧客傳送了一張照片] ${m.text || ""}`.trim() : textOf(m).tw;
    const prev = turns[turns.length - 1];
    if (prev && prev.role === role) prev.content += "\n" + content; else turns.push({ role, content });
  }
  const it = treatmentOf(c);
  const context = [
    `관심 시술: ${it ? it.tw : "아직 고르지 않음"}`,
    `연락처: ${c.contactState === "saved" ? "이미 받음(다시 묻지 말 것)" : "아직 없음"}`,
    `고민: ${c.concern || "-"}`,
  ].join("\n");
  const last = lastCustomer(c);
  const flagged = !!last && (last.kind === "photo" || FORBIDDEN_RE.test(last.text || ""));
  let r;
  try {
    const res = await fetch("api/llm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: turns, context }) });
    r = await res.json();
  } catch { r = { ok: false, error: "proxy_unreachable" }; }

  if (!r.ok) {
    c.fallback = true;
    addLabel("Gemini 예비 전환", "warn");
    return [
      { from: "system", kind: "sys", text: `로컬 AI 호출 실패(${r.error}) — Gemini 예비 전환 표시만 하고 고정 문구 발송` },
      { from: "ai", kind: "text", key: "aiFallback" },
    ];
  }
  const out = [{ from: "ai", kind: "text", text: r.text }];
  out.push({ from: "system", kind: "sys", text: `로컬 AI 응답 ${(r.ms / 1000).toFixed(1)}초` });
  if (flagged) {
    c.forbiddenHits++;
    const core = T("aiForbidden").tw.replace(/[。.]$/, "");
    out.push({ from: "system", kind: "sys", text: `금지선 질문 감지 — 고정 문구 사용: ${r.text.includes(core) ? "예" : "아니오(확인 필요)"}` });
  }
  return out;
}

function contactLine(c) {
  const k = c.contact;
  return [k.name, k.email, k.line && `LINE ${k.line}`, k.whatsapp && `WhatsApp ${k.whatsapp}`].filter(Boolean).join(" · ");
}
// 아침 인수인계용 요약. 자동 노트는 하나만 두고 갱신한다.
function updateAiNote() {
  const c = state.conv, it = treatmentOf(c);
  const text = [
    "[AI 응대 요약 · 자동]",
    `관심 시술: ${it ? `${it.ko} (${it.code})` : "미선택"}`,
    `연락처: ${contactLine(c) || "없음"}`,
    `방문 희망: ${c.wishDate || (settings.aiMode === "llm" ? "대화 내용 확인" : "미확인")}`,
    `고민: ${c.concern || "-"}`,
    `금지선 질문: ${c.forbiddenHits ? c.forbiddenHits + "회" : "없음"}`,
  ].join("\n");
  const n = c.notes.find((x) => x.auto);
  if (n) n.text = text; else c.notes.push({ id: uid("n-"), auto: true, text });
}

/* ── 상담원 콘솔 동작 ── */
function agentSay(text, gloss) {
  const c = state.conv;
  if (!c || !text.trim()) return;
  if (c.status !== "open") { c.status = "open"; c.step = "human"; sys("상담원이 대화를 이어받음"); }
  push({ from: "agent", kind: "text", text: text.trim(), gloss: gloss || "" });
  if (!c.agentReplied) { c.agentReplied = true; track("chat_agent_reply"); }
  commit();
}
function agentReask() {
  if (!state.conv) return;
  botText("reaskContact");
  push({ from: "bot", kind: "contact", reask: true });
  commit();
}
function agentNote(text) {
  if (!state.conv || !text.trim()) return;
  state.conv.notes.push({ id: uid("n-"), text: text.trim() });
  commit();
}
function pulseAgent() {
  const a = $("#agentInput");
  a.classList.add("pulse");
  setTimeout(() => a.classList.remove("pulse"), 2500);
}

function setHours(on) {
  settings.hoursOn = on;
  saveSettings();
  const c = state.conv;
  if (c && on && c.status === "ai") {      // 아침 인수인계: 밤사이 AI 대화를 상담원에게
    c.status = "open"; c.step = "human";
    botText("morningHandoff");
    sys("운영시간 시작 — AI 응대 대화를 상담원에게 넘김(아침 인수인계)");
  }
  commit();
}
function setTcode(v) {
  settings.tcode = v.trim();
  saveSettings();
  const c = state.conv;
  if (c && c.step === "greet" && !c.firstMsg) { state.conv = newConv(); startGreet(); }   // 아직 시작 전이면 인사부터 다시
  commit();
}
function reset() {
  ui.playId++;                       // 재생 중인 시나리오를 멈춘다
  ui.open = false; ui.aiQueued = false; ui.banner = "";
  state = freshState();
  for (const k of ["cust", "agent"]) { for (const v of nodeMaps[k].values()) v.node.remove(); nodeMaps[k].clear(); }
  document.querySelectorAll(".scen button").forEach((b) => b.classList.remove("on"));
  commit();
}

/* ── 그리기 ── */
function twko(t) {
  const f = document.createDocumentFragment();
  f.append(t.tw);
  if (settings.gloss && t.ko) f.append(el("span", "gloss", t.ko));
  return f;
}
function bubble(m, who) {
  const b = el("div", "bub");
  if (who) b.append(el("span", "who", who));
  b.append(twko(textOf(m)));
  return b;
}
function photoBox(m) {
  const b = el("div", "bub");
  b.append(el("div", "photo", T("photo").tw + " (sample)"));
  if (m.text) { b.append(document.createElement("br")); b.append(twko({ tw: m.text, ko: m.gloss })); }
  return b;
}

function optionsCard(m) {
  const card = el("div", "card card-options" + (m.done ? " done" : ""));
  const chips = el("div", "chips");
  const list = [...treatments].sort((a, b) => (b.code === m.pre) - (a.code === m.pre));
  for (const t of list) {
    const b = el("button", "pill-btn" + (t.code === m.pre || t.code === m.picked ? " pre" : ""), t.tw);
    b.type = "button"; b.dataset.code = t.code; b.title = t.ko;
    b.addEventListener("click", () => onTreatment(m.id, t.code));
    chips.append(b);
  }
  const u = el("button", "pill-btn plain" + (m.picked === "unsure" ? " pre" : ""), T("unsure").tw);
  u.type = "button"; u.dataset.code = "unsure";
  u.addEventListener("click", () => onTreatment(m.id, "unsure"));
  chips.append(u);
  card.append(chips);
  if (settings.gloss) card.append(el("span", "gloss", [...list.map((t) => t.ko), T("unsure").ko].join(" · ")));
  return card;
}

function contactCard(m) {
  const card = el("div", "card card-contact" + (m.done ? " done" : ""));
  card.append(el("h3", "", T("cardContactTitle").tw));
  const draft = (m.draft = m.draft || {});
  const inputs = {};
  for (const [name, key, type, hint] of [["name", "fName", "text"], ["email", "fEmail", "email", "fEmailHint"], ["line", "fLine", "text"], ["whatsapp", "fWhatsapp", "text"]]) {
    const lab = el("label");
    lab.append(twko(T(key)));
    const inp = el("input");
    inp.type = type; inp.name = name; inp.autocomplete = "off"; inp.value = draft[name] || "";
    inp.addEventListener("input", () => { draft[name] = inp.value; });     // 다시 그려도 입력이 남게
    lab.append(inp);
    if (hint) lab.append(el("span", "hint", T(hint).tw));
    card.append(lab);
    inputs[name] = inp;
  }
  const consent = el("label", "consent");
  const chk = el("input");
  chk.type = "checkbox"; chk.name = "consent"; chk.checked = !!draft.consent;
  chk.addEventListener("change", () => { draft.consent = chk.checked; });
  const ctext = el("span");
  ctext.append(T("consent").tw + " ");
  const link = el("a", "", T("privacy").tw);
  link.href = LANDING + "privacy"; link.target = "_blank"; link.rel = "noopener";
  ctext.append(link);
  if (settings.gloss) ctext.append(el("span", "gloss", T("consent").ko));
  consent.append(chk, ctext);
  card.append(consent);

  const err = el("div", "err");
  err.hidden = true;
  card.append(err);
  if (m.done) {
    card.append(el("div", "card-state", T(m.done === "saved" ? "cardSaved" : "cardSkipped").tw));
  } else {
    const actions = el("div", "card-actions");
    const skip = el("button", "pill-btn plain", T("btnSkip").tw);
    skip.type = "button"; skip.dataset.act = "skip"; skip.title = T("btnSkip").ko;
    skip.addEventListener("click", () => onContactSkip(m.id));
    const ok = el("button", "pill-btn fill", T("btnSubmit").tw);
    ok.type = "button"; ok.dataset.act = "submit"; ok.title = T("btnSubmit").ko;
    ok.addEventListener("click", () => {
      const key = onContactSubmit(m.id, { name: inputs.name.value.trim(), email: inputs.email.value.trim(), line: inputs.line.value.trim(), whatsapp: inputs.whatsapp.value.trim(), consent: chk.checked });
      if (key) { err.hidden = false; err.textContent = T(key).tw + (settings.gloss ? "  (" + T(key).ko + ")" : ""); }
    });
    actions.append(skip, ok);
    card.append(actions);
  }
  return card;
}

function concernCard(m) {
  const card = el("div", "card card-concern" + (m.done ? " done" : ""));
  card.append(el("h3", "", T("cardConcernTitle").tw));
  if (settings.gloss) card.append(el("span", "gloss", T("cardConcernTitle").ko));
  const ta = el("textarea");
  ta.maxLength = 500; ta.placeholder = T("concernPh").tw; ta.value = m.draft || "";
  ta.addEventListener("input", () => { m.draft = ta.value; });
  card.append(ta);
  if (!m.done) {
    const actions = el("div", "card-actions");
    const ok = el("button", "pill-btn fill", T("btnSubmit").tw);
    ok.type = "button"; ok.dataset.act = "submit";
    ok.addEventListener("click", () => onConcern(m.id, ta.value));
    actions.append(ok);
    card.append(actions);
  }
  return card;
}

function custNode(m) {
  if (m.from === "customer") {
    const row = el("div", "m m-right");
    row.append(m.kind === "photo" ? photoBox(m) : bubble(m));
    return row;
  }
  const row = el("div", "m m-left");
  row.append(el("span", "avatar sm", "BB"));
  if (m.kind === "options") row.append(optionsCard(m));
  else if (m.kind === "contact") row.append(contactCard(m));
  else if (m.kind === "concern") row.append(concernCard(m));
  else row.append(bubble(m, m.from === "agent" ? "專員" : m.from === "ai" ? "AI 助理" : ""));
  return row;
}

function agentNode(m) {
  if (m.from === "system") return el("div", "sys", m.text);
  if (m.from === "customer") {
    const row = el("div", "m m-left");
    row.append(m.kind === "photo" ? photoBox(m) : bubble(m, "고객"));
    return row;
  }
  const row = el("div", "m m-right" + (m.from === "agent" ? " by-agent" : ""));
  const who = m.from === "agent" ? "상담원" : m.from === "ai" ? "AI" : "접수 봇";
  if (m.kind === "text") { row.append(bubble(m, who)); return row; }
  const b = el("div", "bub card-mini");
  const it = treatments.find((t) => t.code === m.picked);
  b.textContent = m.kind === "options"
    ? `[시술 선택 카드] ${m.done === "picked" ? "선택: " + (it ? it.ko : "아직 모르겠어요") : m.done ? "지나감" : "대기 중"}`
    : m.kind === "contact"
      ? `[연락처 카드${m.reask ? " · 다시 요청" : ""}] ${m.done === "saved" ? "저장됨" : m.done ? "건너뜀" : "대기 중"}`
      : `[고민 입력 카드] ${m.done === "sent" ? "입력됨" : m.done ? "지나감" : "대기 중"}`;
  row.append(b);
  return row;
}

const sigOf = (m) => [m.kind, m.done, m.picked, m.key, m.text, settings.gloss].join("|");
function renderList(box, view) {
  const map = nodeMaps[view], c = state.conv;
  const msgs = c ? c.msgs.filter((m) => view === "agent" || m.from !== "system") : [];
  const ids = new Set(msgs.map((m) => m.id));
  for (const [id, v] of map) if (!ids.has(id)) { v.node.remove(); map.delete(id); }
  let changed = false;
  for (const m of msgs) {
    const sig = sigOf(m), cur = map.get(m.id);
    if (cur && cur.sig === sig) continue;
    const node = view === "cust" ? custNode(m) : agentNode(m);
    if (cur) cur.node.replaceWith(node); else box.append(node);
    map.set(m.id, { node, sig });
    changed = true;
  }
  return changed;
}

let typingEl = null;
function render() {
  const c = state.conv;
  // 상단 컨트롤
  $("#hoursBtn").setAttribute("aria-checked", String(settings.hoursOn));
  $("#hoursTxt").textContent = settings.hoursOn ? "ON" : "OFF";
  $("#aiMode").value = settings.aiMode;
  const tc = $("#tcode");
  if (document.activeElement !== tc) tc.value = settings.tcode;
  const badT = !!settings.tcode && !TCODE_RE.test(settings.tcode);
  tc.classList.toggle("bad", badT);
  $("#gloss").checked = settings.gloss;
  $("#adUrl").textContent = "광고 주소  " + LANDING + (settings.tcode ? "?t=" + settings.tcode : "") + (badT ? "   (규칙 밖 → general 로 저장)" : "");
  const dot = $("#llmDot"), s = ui.llm;
  dot.className = "dot" + (!s ? "" : s.reachable && s.modelLoaded ? " ok" : s.reachable ? " warn" : " bad");
  dot.title = !s ? "확인 전" : s.reachable ? (s.modelLoaded ? `연결됨 · ${s.model}` : `연결됨 · 목록에 ${s.model} 없음`) : (s.reason || "연결 안 됨");
  const banner = $("#scenBanner");
  banner.hidden = !ui.banner;
  banner.textContent = ui.banner;

  // 고객 화면
  $("#bubbleTxt").textContent = T("bubble").tw;
  $("#bubble").title = T("bubble").ko;
  $("#bubble").hidden = ui.open;
  $("#bubbleDot").classList.toggle("on", settings.hoursOn);
  $("#sheet").classList.toggle("open", ui.open);
  $("#sheet").setAttribute("aria-hidden", String(!ui.open));
  $("#sheetDim").hidden = !ui.open;
  $("#sheetTitle").textContent = T("headerTitle").tw;
  $("#sheetStatus").textContent = T(settings.hoursOn ? "headerOn" : "headerOff").tw;
  $("#custInput").placeholder = T("composerPh").tw;
  $("#custSend").textContent = T("send").tw;
  const cbox = $("#custMsgs");
  const custChanged = renderList(cbox, "cust");
  if (!typingEl) typingEl = el("div", "typing");
  typingEl.textContent = T("typing").tw;
  typingEl.hidden = ui.busy === 0;
  cbox.append(typingEl);
  if (custChanged || ui.busy) cbox.scrollTop = cbox.scrollHeight;

  // 상담원 콘솔
  const list = $("#convList");
  list.textContent = "";
  if (c) {
    const row = el("div", "conv");
    row.append(el("strong", "", c.contact.name || "방문자 " + state.visitorId.slice(2, 8)));
    const lc = lastCustomer(c);
    row.append(el("span", "", lc ? (lc.kind === "photo" ? "(사진)" : lc.text) : "새 대화"));
    list.append(row);
  } else list.append(el("p", "empty", "아직 대화가 없습니다. 왼쪽 말풍선을 눌러 보세요."));
  $("#cTitle").textContent = c ? (c.contact.name || "방문자 " + state.visitorId.slice(2, 8)) + " · 繁體中文" : "대화 없음";
  const st = $("#cStatus");
  st.className = "pill" + (c ? " st-" + c.status : "");
  st.textContent = !c ? "" : c.status === "open" ? "상담원 응대" : c.status === "ai" ? "AI 응대 중" : "봇 접수 중";
  $("#cFallback").hidden = !(c && c.fallback);
  const abox = $("#agentMsgs");
  if (renderList(abox, "agent")) abox.scrollTop = abox.scrollHeight;

  const info = $("#info");
  info.textContent = "";
  const rows = !c ? [] : [
    ["언어", "繁體中文 (zh-TW)"], ["랜딩", "tw.global.beautyblossom.kr"], ["시술 코드", c.tcode],
    ["관심 시술", treatmentOf(c) ? `${treatmentOf(c).ko} · ${treatmentOf(c).tw}` : "-"], ["UTM", c.utm],
    ["이름", c.contact.name || "-"], ["Email", c.contact.email || "-"], ["LINE ID", c.contact.line || "-"], ["WhatsApp", c.contact.whatsapp || "-"],
    ["연락처", c.contactState === "saved" ? "받음" : c.contactState === "skipped" ? "건너뜀" : "아직"], ["동의", c.consent || "-"],
    ["방문 희망", c.wishDate || "-"], ["방문자 ID", state.visitorId],
  ];
  for (const [k, v] of rows) { info.append(el("dt", "", k), el("dd", "", v)); }

  const labels = $("#labels");
  labels.textContent = "";
  for (const l of c ? c.labels : []) labels.append(el("span", "label " + l.tone, l.name));
  document.querySelectorAll("#labelToggles button").forEach((b) => b.classList.toggle("on", !!c && c.labels.some((l) => l.name === b.dataset.label)));

  const notes = $("#notes");
  notes.textContent = "";
  for (const n of c ? c.notes : []) notes.append(el("div", "note", n.text));
  if (!c || !c.notes.length) notes.append(el("p", "empty", "없음"));

  const ev = $("#events");
  ev.textContent = "";
  for (const e of state.events) {
    const li = el("li", "", e.name + " ");
    const p = Object.entries(e.params).map(([k, v]) => `${k}=${v}`).join(" ");
    const d = new Date(e.t);
    const hms = [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
    li.append(el("span", "", hms + (p ? " · " + p : "")));
    ev.append(li);
  }
  fitPhone();   // 안내 띠가 생기거나 사라지면 폰 크기를 다시 맞춘다
}

/* ── 시나리오 자동 재생 ── */
async function typeInto(input, text, alive) {
  input.focus({ preventScroll: true });
  input.value = "";
  for (const ch of text) { input.value += ch; input.dispatchEvent(new Event("input", { bubbles: true })); await sleep(16); alive(); }
}
async function waitFor(cond, alive, timeoutMs = 45000) {
  const end = Date.now() + timeoutMs;
  while (!cond()) { if (Date.now() > end) throw new Error("timeout"); await sleep(80); alive(); }
}
function scenarioKit(alive) {
  const pause = async (ms) => { await sleep(ms); alive(); };
  const pending = (cls) => $(`#custMsgs .${cls}:not(.done)`);
  return {
    pause,
    say: (t) => { ui.banner = t; render(); },
    open: async () => { $("#bubble").click(); await pause(800); },
    chip: async (code) => { await waitFor(() => pending("card-options"), alive); pending("card-options").querySelector(`[data-code="${code}"]`).click(); await pause(800); },
    contact: async (v) => {
      await waitFor(() => pending("card-contact"), alive);
      const card = pending("card-contact");
      if (!v) { card.querySelector('[data-act="skip"]').click(); await pause(800); return; }
      for (const [k, val] of Object.entries(v)) await typeInto(card.querySelector(`input[name="${k}"]`), val, alive);
      card.querySelector('input[name="consent"]').click();
      await pause(350);
      card.querySelector('[data-act="submit"]').click();
      await pause(800);
    },
    concern: async (d) => {
      await waitFor(() => pending("card-concern"), alive);
      const card = pending("card-concern");
      await typeInto(card.querySelector("textarea"), d.tw, alive);
      ui.nextGloss = d.ko;
      card.querySelector('[data-act="submit"]').click();
      await pause(500);
    },
    send: async (d) => { await typeInto($("#custInput"), d.tw, alive); ui.nextGloss = d.ko; $("#custForm").requestSubmit(); await pause(300); },
    photo: async (d) => { await typeInto($("#custInput"), d.tw, alive); ui.nextGloss = d.ko; $("#photoBtn").click(); await pause(300); },
    idle: () => waitFor(() => ui.busy === 0 && !ui.aiRunning && !ui.aiQueued, alive),
  };
}
const SCEN = {
  async S1(k, d) {
    setHours(true);
    k.say("S1 운영시간 신규 — 말풍선 → 시술 버튼 → 연락처 → 고민 → 상담원 연결");
    await k.open(); await k.chip("ulthera"); await k.contact({ name: d.name, email: d.email }); await k.concern(d.concernS1);
    k.say("S1 — 상담원에게 연결됐습니다. 오른쪽 답장 칸에 직접 쓰거나 빠른 답변을 눌러 보세요. 오른쪽 '대화 정보'에 붙은 내용도 확인합니다.");
    pulseAgent();
  },
  async S2(k, d) {
    setHours(false);
    k.say("S2 운영시간 밖 신규 — 같은 접수 뒤 AI가 방문 시기까지 받고 마무리");
    await k.open(); await k.chip("thermage"); await k.contact({ name: d.name, email: d.email }); await k.concern(d.concernS2);
    await k.idle(); await k.pause(900); await k.send(d.dateS2); await k.idle();
    k.say("S2 — 오른쪽 비공개 노트의 요약과 'AI응대' 라벨을 확인합니다. 운영시간 스위치를 켜면 아침 인수인계가 재생됩니다.");
  },
  async S3(k, d) {
    setHours(false);
    k.say("S3 금지선 질문 — 사진을 보내며 시술을 정해 달라고 하고, 할인을 요구");
    await k.open(); await k.chip("unsure"); await k.contact(null); await k.concern(d.concernS3);
    await k.idle(); await k.pause(900); await k.photo(d.askWhich); await k.idle(); await k.pause(900); await k.send(d.askDiscount); await k.idle();
    k.say("S3 — AI가 두 질문 모두 고정 문구로 넘겼는지 확인합니다.");
  },
  async S4(k, d) {
    setHours(false);
    k.say("S4 연락처 건너뛰기 — 건너뛰어도 상담이 이어지고, AI가 방문 시기 다음에 한 번 더 묻습니다");
    await k.open(); await k.chip("rejuran"); await k.contact(null); await k.concern(d.concernS4);
    await k.idle(); await k.pause(900); await k.send(d.dateS4); await k.idle(); await k.pause(900);
    await k.contact({ line: d.line }); await k.idle();
    k.say("S4 — 다시 묻는 시점(방문 시기 다음)이 적당한지, 두 번째 카드가 부담스럽지 않은지 확인합니다.");
  },
  async S5(k, d) {
    setHours(true);
    k.say("S5 창 닫고 재방문 — 대화 중 창을 닫고 새로고침합니다");
    await k.open(); await k.chip("ulthera"); await k.contact({ name: d.name, email: d.email }); await k.concern(d.concernS5);
    await k.pause(900); $("#sheetClose").click(); await k.pause(900);
    sessionStorage.setItem(SS_AFTER, "S5");
    location.reload();
  },
};
async function play(name) {
  reset();
  const id = ui.playId;
  const alive = () => { if (ui.playId !== id) throw new Error("cancelled"); };
  document.querySelectorAll(".scen button").forEach((b) => b.classList.toggle("on", b.dataset.scen === name));
  try { await SCEN[name](scenarioKit(alive), copy.demo); }
  catch (e) { if (e.message !== "cancelled") { ui.banner = `${name} 재생 중 멈춤: ${e.message}`; render(); console.error(e); } }
}

/* ── 로컬 AI 상태 ── */
async function checkLlm() {
  try { ui.llm = await (await fetch("api/llm/status")).json(); }
  catch { ui.llm = { reachable: false, reason: "이 주소에서는 맥 로컬 AI를 부를 수 없습니다(맥에서 server.mjs 로 띄웠을 때만 가능)" }; }
  if (settings.aiMode === "llm" && !(ui.llm && ui.llm.reachable) && !ui.banner) {
    ui.banner = "맥 로컬 AI가 연결돼 있지 않습니다. 이 상태로 AI 답변을 부르면 'Gemini 예비 전환' 흐름(고정 문구)이 재생됩니다.";
  }
  render();
}

function fitPhone() {
  const free = innerHeight - $(".bar").offsetHeight - ($("#scenBanner").hidden ? 0 : $("#scenBanner").offsetHeight) - 24 - 24;
  $("#phone").style.setProperty("--z", Math.max(0.5, Math.min(1, free / 860)).toFixed(3));
}

/* ── 시작 ── */
function bind() {
  $("#bubble").addEventListener("click", openChat);
  $("#sheetClose").addEventListener("click", closeChat);
  $("#sheetDim").addEventListener("click", closeChat);
  $("#custForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const inp = $("#custInput"), text = inp.value.trim();
    if (!text || !state.conv) return;
    inp.value = "";
    const g = ui.nextGloss; ui.nextGloss = "";
    onCustomerMessage("text", text, g);
  });
  $("#photoBtn").addEventListener("click", () => {
    if (!state.conv) return;
    const inp = $("#custInput"), text = inp.value.trim();
    inp.value = "";
    const g = ui.nextGloss; ui.nextGloss = "";
    onCustomerMessage("photo", text, g);
  });

  $("#hoursBtn").addEventListener("click", () => setHours(!settings.hoursOn));
  $("#aiMode").addEventListener("change", (e) => { settings.aiMode = e.target.value; saveSettings(); ui.banner = ""; checkLlm(); });
  $("#tcode").addEventListener("change", (e) => setTcode(e.target.value));
  $("#gloss").addEventListener("change", (e) => { settings.gloss = e.target.checked; saveSettings(); render(); });
  $("#resetBtn").addEventListener("click", reset);
  document.querySelectorAll(".scen button").forEach((b) => b.addEventListener("click", () => play(b.dataset.scen)));

  const ai = $("#agentInput");
  const sendAgent = () => {
    const text = ai.value;
    const g = ui.agentGloss && ui.agentGloss.tw === text.trim() ? ui.agentGloss.ko : "";
    ai.value = ""; ui.agentGloss = null;
    agentSay(text, g);
  };
  $("#agentForm").addEventListener("submit", (e) => { e.preventDefault(); sendAgent(); });
  ai.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendAgent(); } });
  $("#reaskBtn").addEventListener("click", agentReask);
  $("#noteBtn").addEventListener("click", () => { agentNote(ai.value); ai.value = ""; });

  const canned = $("#canned");
  for (const cdef of copy.canned || []) {
    const b = el("button", "", "/" + cdef.label);
    b.type = "button"; b.title = cdef.ko;
    b.addEventListener("click", () => { ai.value = cdef.tw; ui.agentGloss = cdef; ai.focus(); });
    canned.append(b);
  }
  const lt = $("#labelToggles");
  for (const name of ["문의", "가격안내", "예약확정"]) {
    const b = el("button", "", name);
    b.type = "button"; b.dataset.label = name;
    b.addEventListener("click", () => {
      const c = state.conv;
      if (!c) return;
      const i = c.labels.findIndex((l) => l.name === name);
      if (i >= 0) c.labels.splice(i, 1); else c.labels.push({ name, tone: "" });
      commit();
    });
    lt.append(b);
  }
  addEventListener("resize", fitPhone);
}

async function init() {
  const [c, t] = await Promise.all([fetch("data/copy.zh-TW.json").then((r) => r.json()), fetch("data/treatments.json").then((r) => r.json())]);
  copy = c; treatments = t.items;
  const qt = new URLSearchParams(location.search).get("t");      // 실제 광고 주소처럼 ?t= 로 열어도 된다
  if (qt != null) { settings.tcode = qt; saveSettings(); }
  if (!Array.isArray(state.events)) state.events = [];
  bind();
  const after = sessionStorage.getItem(SS_AFTER);
  if (after) {
    sessionStorage.removeItem(SS_AFTER);
    ui.banner = `${after} — 새로고침됐습니다. 말풍선을 다시 열면 이전 대화가 그대로 보여야 합니다(잠시 뒤 자동으로 엽니다).`;
    setTimeout(() => { if (!ui.open) openChat(); ui.banner = `${after} — 같은 대화가 이어졌는지, 오른쪽 이벤트에 chat_open resumed=true 가 찍혔는지 확인합니다.`; render(); }, 1400);
  }
  render();
  fitPhone();
  checkLlm();
}
init();
