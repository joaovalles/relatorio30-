// ============================================================================
// PRO CLOUD — COLETOR ERP 30h+ & SHEETS (v2.0 ALTA ESCALA 6.000+)
// Blindagem Estrita: 100% GET-Only em memória (DOMParser). Zero cliques no ERP.
// ============================================================================

const DEFAULT_GAS_URL =
  "https://script.google.com/a/macros/terabyteshop.com.br/s/AKfycbwhhFdNlynO5mayMONyyf8hfJsuNLwOtJq502YVqXYBQ5CiLynBI0rbV1WXRSsiJdSLAg/exec";

const FIREBASE_API_KEY = "AIzaSyA20u249HTh7osBExNRznpd6UmQzqmTZRY";
const FIREBASE_PROJECT_ID = "relatorio-30h";

const ERP_30H_BASE_URL =
  "https://www.terabyteshop.com.br/manager/pedido_lista_v3.php?pesq_pessoatipo=&tipo=2&pesq_parado=30&pesq_inicio=&pesq_final=&rodou=s&pesq_pedido=&pesq_carrinho=&pesq_nome=&pesq_email=&pesq_semimpressao=&vencidos=";

const DEFAULT_FLAGS = {
  "8": "Azul",
  "9": "Vermelha",
  "2": "Amarela",
  "10": "Roxa",
  "7": "Azul Claro",
  "5": "Rosa",
  "4": "Marrom",
  "3": "Laranja",
  "1": "Verde"
};

const FLAG_IDS = ["8", "9", "2", "10", "7", "5", "4", "3", "1"];

// Mapeamento oficial de status (SC) entre Estoque SC e Atendimento
const TABLE_CONFIG_30H = [
  { status: "FATURADO (SC)", setor: "ESTOQUE SC" },
  { status: "EM SEPARAÇÃO (SC)", setor: "ESTOQUE SC" },
  { status: "AGUARDANDO COLETA (SC)", setor: "ESTOQUE SC" },
  { status: "VERIFICADO (SC)", setor: "ESTOQUE SC" },
  { status: "HD BRASIL ESTÁ MONTANDO SUA MÁQUINA (SC)", setor: "ESTOQUE SC" },
  { status: "PAGAMENTO APROVADO (SC)", setor: "ESTOQUE SC" },
  { status: "EM PROCESSAMENTO (SC)", setor: "ESTOQUE SC" },
  { status: "PENDENTE TROCA (SC)", setor: "ESTOQUE SC" },
  { status: "AGUARDANDO REVISÃO (SC)", setor: "ATENDIMENTO" },
  { status: "RETIDO (SC)", setor: "ATENDIMENTO" },
  { status: "AGUARDANDO DISPONIBILIDADE (SC)", setor: "ATENDIMENTO" },
  { status: "INCOMPATÍVEL (SC)", setor: "ATENDIMENTO" },
  { status: "PENDENTE REEMBOLSO (SC)", setor: "ATENDIMENTO" }
];

const MAX_ITEM_CACHE_ENTRIES = 12000;
const FIRESTORE_CHUNK_SIZE = 1500;
const SHEETS_CHUNK_THRESHOLD = 2200; // Acima disso, grava no Sheets em blocos seguros

let state = {
  running: false,
  cancelRequested: false,
  activeMode: "30h",
  sheetTabId: null,
  openSpreadsheetId: null,
  fixedReportSpreadsheetId: null,
  gid: "0",
  erpTabId: null,
  fbAuth: null // { email, idToken, refreshToken, expiresAt }
};

const el = (id) => document.getElementById(id);

let logQueue = [];
let logFlushScheduled = false;

document.addEventListener("DOMContentLoaded", async () => {
  await loadSavedConfig();
  await refreshItemCacheCounter();
  await checkConnections();

  el("tabBtn30h").addEventListener("click", () => switchMode("30h"));
  el("tabBtnManual").addEventListener("click", () => switchMode("manual"));

  el("btnRefreshStatus").addEventListener("click", checkConnections);
  el("btnUseOpenSheet").addEventListener("click", captureOpenSheetAsOfficial);
  el("btnSaveGas").addEventListener("click", saveAndTestConnector);

  el("btnFbLogin").addEventListener("click", loginFirebase);
  el("btnFbLogout").addEventListener("click", logoutFirebase);

  el("btnClearItemCache").addEventListener("click", clearItemCache);
  el("btnStart30h").addEventListener("click", start30hFullSync);
  el("btnStop30h").addEventListener("click", requestCancel);

  // Eventos do modo manual preservado
  el("btnCaptureRange").addEventListener("click", captureSheetRange);
  el("writeMode").addEventListener("change", toggleFixedCol);
  el("checkAnymarket").addEventListener("change", togglePriorityInputs);
  el("checkPickup").addEventListener("change", togglePriorityInputs);
  el("btnStart").addEventListener("click", startManualConsultation);
  el("btnStop").addEventListener("click", requestCancel);
});

function switchMode(mode) {
  if (state.running) return;
  state.activeMode = mode;
  const is30h = mode === "30h";
  el("tabBtn30h").classList.toggle("active", is30h);
  el("tabBtnManual").classList.toggle("active", !is30h);
  el("panel30h").classList.toggle("hidden", !is30h);
  el("panelManual").classList.toggle("hidden", is30h);
}

function requestCancel() {
  state.cancelRequested = true;
  appendLog("Cancelamento solicitado... interrompendo fila com segurança.", "log-info");
}

function toggleFixedCol() {
  const isFixed = el("writeMode").value === "fixed_col";
  el("fixedColGroup").classList.toggle("hidden", !isFixed);
}

function togglePriorityInputs() {
  el("anymarketLabelGroup").classList.toggle("hidden", !el("checkAnymarket").checked);
  el("pickupLabelGroup").classList.toggle("hidden", !el("checkPickup").checked);
}

function extractSpreadsheetId(inputStr) {
  const clean = String(inputStr || "").trim();
  if (!clean) return null;
  const matchUrl = clean.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (matchUrl) return matchUrl[1];
  if (/^[a-zA-Z0-9-_]{20,}$/.test(clean)) return clean;
  return null;
}

function parseSheetUrl(url) {
  const idMatch = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  const gidMatch = url.match(/[?#&]gid=(\d+)/);
  return {
    spreadsheetId: idMatch ? idMatch[1] : null,
    gid: gidMatch ? gidMatch[1] : "0"
  };
}

function formatDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const seconds = sec % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${String(hours).padStart(2, "0")}:${mm}:${ss}` : `${mm}:${ss}`;
}

function getFlagMapFromInputs() {
  const map = {};
  for (const id of FLAG_IDS) {
    const input = el(`flag_${id}`);
    map[id] = (input && input.value.trim()) ? input.value.trim() : DEFAULT_FLAGS[id];
  }
  return map;
}

function normalizeText(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

// ============================================================================
// CONFIGURAÇÃO & ARMAZENAMENTO LOCAL
// ============================================================================

async function loadSavedConfig() {
  const data = await chrome.storage.local.get([
    "gasUrl", "gasUrlV2Migrated", "reportSheetInput",
    "syncToSheets", "syncToFirebase", "useSmartItemCache", "fbAuth",
    "orderCol", "writeMode", "targetCol",
    "checkAnymarket", "labelAnymarket", "anymarketTerms",
    "checkFlags", "flagLabels", "flagsV2CleanMigrated",
    "checkPickup", "labelPickup", "pickupTerms",
    "labelYes", "labelNo", "includeTerms", "excludeTerms",
    "delayMs", "concurrency"
  ]);

  if (!data.gasUrlV2Migrated || !data.gasUrl) {
    el("gasUrl").value = DEFAULT_GAS_URL;
    await chrome.storage.local.set({ gasUrl: DEFAULT_GAS_URL, gasUrlV2Migrated: true });
  } else {
    el("gasUrl").value = data.gasUrl;
  }

  if (data.reportSheetInput) {
    el("reportSheetInput").value = data.reportSheetInput;
    state.fixedReportSpreadsheetId = extractSpreadsheetId(data.reportSheetInput);
  }

  if (typeof data.syncToSheets === "boolean") el("syncToSheets").checked = data.syncToSheets;
  if (typeof data.syncToFirebase === "boolean") el("syncToFirebase").checked = data.syncToFirebase;
  if (typeof data.useSmartItemCache === "boolean") el("useSmartItemCache").checked = data.useSmartItemCache;

  if (data.fbAuth && data.fbAuth.refreshToken) {
    state.fbAuth = data.fbAuth;
  }
  renderFirebaseAuthState();

  // Abre o painel de conexões automaticamente apenas se faltar planilha fixa ou login Firebase
  el("connectorDetails").open = !state.fixedReportSpreadsheetId || !state.fbAuth;

  if (data.orderCol) el("orderCol").value = data.orderCol;
  if (data.writeMode) el("writeMode").value = data.writeMode;
  if (data.targetCol) el("targetCol").value = data.targetCol;

  if (typeof data.checkAnymarket === "boolean") el("checkAnymarket").checked = data.checkAnymarket;
  if (data.labelAnymarket) el("labelAnymarket").value = data.labelAnymarket;
  if (data.anymarketTerms) el("anymarketTerms").value = data.anymarketTerms;

  if (typeof data.checkFlags === "boolean") el("checkFlags").checked = data.checkFlags;
  const savedFlags = data.flagLabels || {};
  for (const id of FLAG_IDS) {
    const rawSaved = savedFlags[id] || DEFAULT_FLAGS[id];
    // Limpa prefixo antigo "Flag " para bater com o padrão da aba FLAGS ("Vermelha", "Amarela", "Azul")
    el(`flag_${id}`).value = data.flagsV2CleanMigrated ? rawSaved : rawSaved.replace(/^Flag\s+/i, "");
  }
  if (!data.flagsV2CleanMigrated) {
    await chrome.storage.local.set({ flagLabels: getFlagMapFromInputs(), flagsV2CleanMigrated: true });
  }

  if (typeof data.checkPickup === "boolean") el("checkPickup").checked = data.checkPickup;
  if (data.labelPickup) el("labelPickup").value = data.labelPickup;
  if (data.pickupTerms) el("pickupTerms").value = data.pickupTerms;

  if (data.labelYes) el("labelYes").value = data.labelYes;
  if (data.labelNo) el("labelNo").value = data.labelNo;
  if (data.includeTerms) el("includeTerms").value = data.includeTerms;
  if (data.excludeTerms) el("excludeTerms").value = data.excludeTerms;

  if (typeof data.delayMs === "number") el("delayMs").value = data.delayMs;
  if (data.concurrency) el("concurrency").value = String(data.concurrency);

  toggleFixedCol();
  togglePriorityInputs();
}

async function saveCurrentPreferences() {
  const rawConc = el("concurrency").value;
  const concValue = rawConc === "auto" ? "auto" : String(Math.min(5, Math.max(1, Number(rawConc) || 3)));
  const sheetInput = el("reportSheetInput").value.trim();
  state.fixedReportSpreadsheetId = extractSpreadsheetId(sheetInput);

  await chrome.storage.local.set({
    gasUrl: el("gasUrl").value.trim() || DEFAULT_GAS_URL,
    gasUrlV2Migrated: true,
    reportSheetInput: sheetInput,
    syncToSheets: el("syncToSheets").checked,
    syncToFirebase: el("syncToFirebase").checked,
    useSmartItemCache: el("useSmartItemCache").checked,
    orderCol: el("orderCol").value.trim().toUpperCase() || "A",
    writeMode: el("writeMode").value,
    targetCol: el("targetCol").value.trim().toUpperCase() || "B",
    checkAnymarket: el("checkAnymarket").checked,
    labelAnymarket: el("labelAnymarket").value,
    anymarketTerms: el("anymarketTerms").value,
    checkFlags: el("checkFlags").checked,
    flagLabels: getFlagMapFromInputs(),
    flagsV2CleanMigrated: true,
    checkPickup: el("checkPickup").checked,
    labelPickup: el("labelPickup").value,
    pickupTerms: el("pickupTerms").value,
    labelYes: el("labelYes").value,
    labelNo: el("labelNo").value,
    includeTerms: el("includeTerms").value,
    excludeTerms: el("excludeTerms").value,
    delayMs: Math.max(0, Number(el("delayMs").value) || 0),
    concurrency: concValue
  });
}

async function captureOpenSheetAsOfficial() {
  await checkConnections();
  if (!state.openSpreadsheetId) {
    el("gasFeedback").textContent = "Abra a planilha RELATÓRIO 30+ em uma aba do Chrome primeiro.";
    return;
  }
  el("reportSheetInput").value = state.openSpreadsheetId;
  state.fixedReportSpreadsheetId = state.openSpreadsheetId;
  await saveCurrentPreferences();
  await checkConnections();
  el("gasFeedback").textContent = `ID da planilha fixado: ${state.fixedReportSpreadsheetId.slice(0, 14)}...`;
}

async function checkConnections() {
  if (state.running) return;

  const tabs = await chrome.tabs.query({});
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  // 1. Verifica ERP
  const erpTab = tabs.find((t) => t.url && t.url.includes("terabyteshop.com.br/"));
  if (erpTab) {
    state.erpTabId = erpTab.id;
    el("dotErp").className = "dot ok";
    el("txtErp").textContent = "ERP conectado (leitura passiva pronta)";
  } else {
    state.erpTabId = null;
    el("dotErp").className = "dot err";
    el("txtErp").textContent = "Abra e faça login no ERP Terabyte";
  }

  // 2. Verifica Planilha (Fixa ou Aberta)
  let sheetTab = null;
  if (activeTab && activeTab.url && activeTab.url.includes("docs.google.com/spreadsheets/d/")) {
    sheetTab = activeTab;
  } else {
    sheetTab = tabs.find((t) => t.url && t.url.includes("docs.google.com/spreadsheets/d/"));
  }

  if (sheetTab) {
    const parsed = parseSheetUrl(sheetTab.url);
    state.sheetTabId = sheetTab.id;
    state.openSpreadsheetId = parsed.spreadsheetId;
    state.gid = parsed.gid;
  } else {
    state.sheetTabId = null;
    state.openSpreadsheetId = null;
  }

  const target30hSheet = state.fixedReportSpreadsheetId || state.openSpreadsheetId;
  if (state.fixedReportSpreadsheetId) {
    el("dotSheets").className = "dot ok";
    el("txtSheets").textContent = "Planilha 30+ fixada (pronta s/ abrir aba)";
  } else if (target30hSheet) {
    el("dotSheets").className = "dot warn";
    el("txtSheets").textContent = `Planilha aberta detectada (clique 'Usar Aberta' p/ fixar)`;
  } else {
    el("dotSheets").className = "dot err";
    el("txtSheets").textContent = "Fixe o link da planilha RELATÓRIO 30+ em Conexões";
  }

  // 3. Verifica Firebase PRO Cloud
  if (state.fbAuth && state.fbAuth.email) {
    el("dotCloud").className = "dot ok";
    el("txtCloud").textContent = `PRO Cloud: ${state.fbAuth.email}`;
  } else {
    el("dotCloud").className = "dot warn";
    el("txtCloud").textContent = "PRO Cloud: Faça login 1x em Conexões";
  }
}

// ============================================================================
// CACHE PERSISTENTE DE ITENS (PC / AVULSO / RETIRADA) P/ 6.000+ PEDIDOS
// ============================================================================

async function loadItemCacheMap() {
  const data = await chrome.storage.local.get(["orderItemCacheV2"]);
  const raw = data.orderItemCacheV2 || {};
  return new Map(Object.entries(raw));
}

async function saveItemCacheMap(cacheMap) {
  // Mantém os últimos MAX_ITEM_CACHE_ENTRIES pedidos (por ID numérico mais recente)
  let entries = Array.from(cacheMap.entries());
  if (entries.length > MAX_ITEM_CACHE_ENTRIES) {
    entries.sort((a, b) => Number(b[0]) - Number(a[0]));
    entries = entries.slice(0, MAX_ITEM_CACHE_ENTRIES);
  }
  const obj = Object.fromEntries(entries);
  await chrome.storage.local.set({ orderItemCacheV2: obj });
  el("cacheCountLabel").textContent = `Cache local: ${entries.length.toLocaleString("pt-BR")} pedidos memorizados`;
}

async function refreshItemCacheCounter() {
  const map = await loadItemCacheMap();
  el("cacheCountLabel").textContent = `Cache local: ${map.size.toLocaleString("pt-BR")} pedidos memorizados`;
}

async function clearItemCache() {
  if (state.running) return;
  await chrome.storage.local.remove(["orderItemCacheV2"]);
  await refreshItemCacheCounter();
  appendLog("Cache local de itens limpo com sucesso.", "log-info");
}

// ============================================================================
// FIREBASE AUTH & FIRESTORE SHARDED REST CLIENT (MV3 SAFE)
// ============================================================================

function renderFirebaseAuthState() {
  const logged = Boolean(state.fbAuth && state.fbAuth.email);
  el("fbLoggedOutBox").classList.toggle("hidden", logged);
  el("fbLoggedInBox").classList.toggle("hidden", !logged);
  if (logged) {
    el("fbUserLabel").textContent = `✓ ${state.fbAuth.email}`;
  }
}

async function loginFirebase() {
  const email = el("fbEmail").value.trim();
  const password = el("fbPass").value;
  if (!email || !password) {
    el("fbFeedback").textContent = "Informe e-mail e senha do PRO Cloud.";
    return;
  }

  el("fbFeedback").textContent = "Autenticando no Firebase...";
  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${FIREBASE_API_KEY}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, returnSecureToken: true })
      }
    );
    const json = await resp.json();
    if (!resp.ok || json.error) {
      throw new Error(json.error?.message || "Credenciais inválidas.");
    }

    state.fbAuth = {
      email: json.email,
      idToken: json.idToken,
      refreshToken: json.refreshToken,
      expiresAt: Date.now() + (Number(json.expiresIn || 3600) - 120) * 1000
    };
    await chrome.storage.local.set({ fbAuth: state.fbAuth });
    el("fbPass").value = "";
    el("fbFeedback").textContent = "Conectado ao Firebase PRO Cloud!";
    renderFirebaseAuthState();
    await checkConnections();
  } catch (err) {
    el("fbFeedback").textContent = `Erro no login: ${err.message}`;
  }
}

async function logoutFirebase() {
  state.fbAuth = null;
  await chrome.storage.local.remove(["fbAuth"]);
  renderFirebaseAuthState();
  el("fbFeedback").textContent = "Sessão Firebase desconectada.";
  await checkConnections();
}

async function getValidFirebaseToken() {
  if (!state.fbAuth || !state.fbAuth.refreshToken) {
    throw new Error("Conecte sua conta PRO Cloud em 'Conexões' para publicar no painel web.");
  }
  if (state.fbAuth.idToken && Date.now() < (state.fbAuth.expiresAt || 0)) {
    return state.fbAuth.idToken;
  }

  const resp = await fetch(
    `https://securetoken.googleapis.com/v1/token?key=${FIREBASE_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: state.fbAuth.refreshToken
      }).toString()
    }
  );
  const json = await resp.json();
  if (!resp.ok || !json.id_token) {
    throw new Error("Sessão Firebase expirada. Reconecte em 'Conexões'.");
  }

  state.fbAuth.idToken = json.id_token;
  state.fbAuth.refreshToken = json.refresh_token || state.fbAuth.refreshToken;
  state.fbAuth.expiresAt = Date.now() + (Number(json.expires_in || 3600) - 120) * 1000;
  await chrome.storage.local.set({ fbAuth: state.fbAuth });
  return state.fbAuth.idToken;
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return { integerValue: "0" };
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === "string") return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreValue) } };
  }
  if (typeof val === "object") {
    return { mapValue: { fields: toFirestoreFields(val) } };
  }
  return { stringValue: String(val) };
}

function toFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) fields[k] = toFirestoreValue(v);
  }
  return fields;
}

async function publishShardedSnapshotToFirebase(snapshotMeta, ordersList) {
  const token = await getValidFirebaseToken();
  const reportId = `rep_${snapshotMeta.timestamp}`;
  const baseDocsUrl = `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents`;

  // Divide os pedidos em blocos de 1.500 (~420 KB/doc, imune ao limite de 1 MiB e de 20.000 índices do Firestore)
  const chunks = [];
  for (let i = 0; i < ordersList.length; i += FIRESTORE_CHUNK_SIZE) {
    chunks.push(ordersList.slice(i, i + FIRESTORE_CHUNK_SIZE));
  }

  const masterDoc = {
    schemaVersion: 8,
    timestamp: snapshotMeta.timestamp,
    dateLabel: snapshotMeta.dateLabel,
    total: snapshotMeta.total,
    createdBy: state.fbAuth.email,
    spreadsheetId: snapshotMeta.spreadsheetId || "",
    spreadsheetUrl: snapshotMeta.spreadsheetUrl || "",
    gasUrl: snapshotMeta.gasUrl || "",
    chunkCount: chunks.length,
    counts: snapshotMeta.counts,
    summaryJson: JSON.stringify(snapshotMeta.summary)
  };

  // 1. Grava documento mestre em relatorios/{reportId}
  const masterResp = await fetch(`${baseDocsUrl}/relatorios?documentId=${reportId}`, {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ fields: toFirestoreFields(masterDoc) })
  });

  if (!masterResp.ok) {
    const errTxt = await masterResp.text();
    throw new Error(`Falha ao gravar cabeçalho no Firestore (${masterResp.status}): ${errTxt.slice(0, 120)}`);
  }

  // 2. Grava os lotes em paralelo (relatorios/{reportId}/lotes/lote_N)
  await Promise.all(
    chunks.map(async (chunkItems, idx) => {
      const chunkDoc = {
        idx,
        count: chunkItems.length,
        payloadJson: JSON.stringify(chunkItems)
      };
      const cResp = await fetch(`${baseDocsUrl}/relatorios/${reportId}/lotes?documentId=lote_${idx}`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ fields: toFirestoreFields(chunkDoc) })
      });
      if (!cResp.ok) {
        throw new Error(`Falha ao gravar lote_${idx} no Firestore (${cResp.status})`);
      }
    })
  );

  return { reportId, chunkCount: chunks.length };
}

// ============================================================================
// CONECTOR GOOGLE APPS SCRIPT (COM CREDENCIAIS DE WORKSPACE & CHUNKING)
// ============================================================================

async function callSheetsConnector(payload) {
  const gasUrl = el("gasUrl").value.trim() || DEFAULT_GAS_URL;
  if (!gasUrl) throw new Error("Informe a URL do Conector Google Apps Script.");

  let resp = await fetch(gasUrl, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload)
  });

  let text = await resp.text();
  if (text.trim().startsWith("<")) {
    const encoded = encodeURIComponent(JSON.stringify(payload));
    if (encoded.length < 7000) {
      resp = await fetch(`${gasUrl}?payload=${encoded}`, {
        method: "GET",
        credentials: "include"
      });
      text = await resp.text();
    } else {
      throw new Error(
        "O Apps Script pediu autenticação de domínio. Verifique se implantou como 'Qualquer pessoa na Terabyteshop' ou 'Qualquer pessoa' e se está logado no Google no Chrome."
      );
    }
  }

  let json;
  try {
    json = JSON.parse(text);
  } catch (_e) {
    throw new Error("Resposta inválida do Conector Sheets. Verifique a implantação da Nova Versão.");
  }

  if (!json.ok) throw new Error(json.error || "Erro no Conector Sheets.");
  return json;
}

async function saveAndTestConnector() {
  if (state.running) return;
  el("gasFeedback").textContent = "Salvando e testando conexão...";
  try {
    await saveCurrentPreferences();
    await checkConnections();
    const targetSheetId = state.fixedReportSpreadsheetId || state.openSpreadsheetId;
    if (!targetSheetId) {
      el("gasFeedback").textContent = "URL salva! Cole o link da planilha RELATÓRIO 30+ acima para testar.";
      return;
    }
    const res = await callSheetsConnector({
      action: "ping",
      spreadsheetId: targetSheetId,
      gid: state.gid
    });
    const apiMode = res.batchApiEnabled ? "Sheets API Batch Ativa" : "Modo Padrão";
    el("gasFeedback").textContent = `✓ Conectado: "${res.spreadsheetTitle}" (${apiMode})`;
  } catch (err) {
    el("gasFeedback").textContent = "Erro: " + err.message;
  }
}

// ============================================================================
// AGENTE PASSIVO INJETADO NA ABA DO ERP (BLINDAGEM ESTRITA GET-ONLY)
// Zero cliques, zero POSTs no módulo 30h+, zero alteração de DOM.
// ============================================================================

function installPassiveReadOnlyErpAgent() {
  if (window.__erpPassiveReadOnlyV20) {
    return { ready: true, alreadyInstalled: true };
  }

  // WHITELIST ESTRITA DE SEGURANÇA: apenas leitura GET nas 2 rotas de consulta
  const assertReadOnlyGetUrl = (rawUrl) => {
    const u = new URL(rawUrl, "https://www.terabyteshop.com.br");
    const allowed =
      u.origin === "https://www.terabyteshop.com.br" &&
      (u.pathname === "/manager/pedido_lista_v3.php" ||
       u.pathname === "/manager/vendamae_visualizar.php");
    if (!allowed) {
      throw new Error(`Bloqueio de segurança GET-Only: rota não autorizada (${u.pathname})`);
    }
    return u.toString();
  };

  const norm = (str) =>
    String(str || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();

  const decodeBuffer = (buffer) => {
    let html = new TextDecoder("utf-8").decode(buffer);
    if (html.includes("\uFFFD") || /charset=["']?iso-8859-1/i.test(html)) {
      html = new TextDecoder("iso-8859-1").decode(buffer);
    }
    return html;
  };

  const passiveGetHtml = async (rawUrl, timeoutMs = 20000) => {
    const safeUrl = assertReadOnlyGetUrl(rawUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const t0 = performance.now();
    try {
      const resp = await window.fetch(safeUrl, {
        method: "GET", // TRAVADO EM GET
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal
      });
      const elapsedMs = Math.round(performance.now() - t0);
      if (!resp.ok) {
        return { ok: false, statusHttp: resp.status, elapsedMs, error: `HTTP ${resp.status}` };
      }
      const html = decodeBuffer(await resp.arrayBuffer());
      return { ok: true, elapsedMs, html };
    } catch (err) {
      const elapsedMs = Math.round(performance.now() - t0);
      return {
        ok: false,
        statusHttp: 0,
        elapsedMs,
        error: err.name === "AbortError" ? "Timeout 20s" : (err.message || "Falha de rede")
      };
    } finally {
      clearTimeout(timer);
    }
  };

  // Lê uma página da listagem 30h+ (pedido_lista_v3.php?...&pesq_parado=30&pagina=N)
  const fetch30hListPage = async (baseUrl, pageNum) => {
    const sep = baseUrl.includes("?") ? "&" : "?";
    const pageUrl = `${baseUrl}${sep}pagina=${encodeURIComponent(String(pageNum))}`;
    const res = await passiveGetHtml(pageUrl, 25000);
    if (!res.ok) return res;

    const doc = new DOMParser().parseFromString(res.html, "text/html");
    if (doc.querySelector('input[type="password"]')) {
      return { ok: true, elapsedMs: res.elapsedMs, sessionExpired: true, rows: [], maxPageHint: 1 };
    }

    // Descobre dica de última página nos links de paginação, se existir
    let maxPageHint = pageNum;
    const pageLinks = doc.querySelectorAll('a[href*="pagina="]');
    for (const a of pageLinks) {
      const m = (a.getAttribute("href") || "").match(/[?&]pagina=(\d+)/);
      if (m) {
        const p = Number(m[1]);
        if (p > maxPageHint && p < 2000) maxPageHint = p;
      }
    }

    const trList = doc.querySelectorAll("tr[id]");
    const rows = [];

    for (const tr of trList) {
      const trId = (tr.getAttribute("id") || "").trim();
      if (!/^\d{4,}$/.test(trId)) continue;

      const tds = Array.from(tr.children).filter((c) => c.tagName === "TD");
      if (tds.length < 8) continue;

      // Flag de cor direto da classe CSS da linha (ex.: "prioridades prioridade9")
      let flagId = "";
      for (const td of tds) {
        const fm = String(td.className || "").match(/\bprioridade(\d+)\b/i);
        if (fm && fm[1] !== "0") {
          flagId = fm[1];
          break;
        }
      }

      const cellTexts = tds.map((td) => td.textContent.replace(/\s+/g, " ").trim());

      // Extração posicional com validação por padrão para tolerar pequenas variações de layout
      const filial = cellTexts[2] || "";
      const blingRaw = cellTexts[3] || "";
      const cliente = cellTexts[5] || "";

      // Data/Hora (ex.: 16/12/2026 02:04:12)
      let dataHora = cellTexts[6] || "";
      if (!/\d{2}\/\d{2}\/\d{4}/.test(dataHora)) {
        const foundDt = cellTexts.find((t) => /\d{2}\/\d{2}\/\d{4}/.test(t));
        if (foundDt) dataHora = foundDt;
      }

      const pagamento = cellTexts[7] || "";
      const cidadeUf = cellTexts[8] || "";
      const statusRaw = cellTexts[9] || "";
      const prazoRaw = cellTexts[10] || "";

      let valorRaw = cellTexts[11] || "";
      if (!/R\$/i.test(valorRaw)) {
        const foundVal = cellTexts.find((t) => /R\$\s*[\d\.,]+/i.test(t));
        if (foundVal) valorRaw = foundVal;
      }

      rows.push({
        id: trId,
        filial,
        bling: blingRaw.split(" ")[0] || "",
        cli: cliente,
        dt: dataHora,
        pag: pagamento,
        cidUf: cidadeUf,
        stRaw: statusRaw,
        prz: parseInt(prazoRaw.replace(/\D/g, ""), 10) || 0,
        valRaw: valorRaw,
        fid: flagId
      });
    }

    return {
      ok: true,
      elapsedMs: res.elapsedMs,
      sessionExpired: false,
      rows,
      maxPageHint
    };
  };

  // Analisa TODAS as propriedades do pedido simultaneamente em vendamae_visualizar.php?id=...
  const fetchOrderFullProfile = async (orderId, rules) => {
    const cleanId = String(orderId).trim();
    const directUrl = `https://www.terabyteshop.com.br/manager/vendamae_visualizar.php?id=${encodeURIComponent(cleanId)}`;
    const res = await passiveGetHtml(directUrl, 16000);
    if (!res.ok) return res;

    const { anymarketList, flagMap, pickupList, includeList, excludeList } = rules;
    const doc = new DOMParser().parseFromString(res.html, "text/html");

    const container = doc.querySelector("div.tabelaProdutos");
    const productRows = container ? container.querySelectorAll("table tbody tr") : [];
    const hasValidProductRows = productRows.length > 0;

    const hasOrderStructure = Boolean(
      hasValidProductRows ||
      doc.querySelector("div.tabelaPagamento") ||
      (doc.querySelector("div.tabelaDados") && doc.getElementById("box-prioridade"))
    );

    if (!hasOrderStructure) {
      if (doc.querySelector('input[type="password"]')) {
        return { ok: true, elapsedMs: res.elapsedMs, profile: { status: "SESSION_EXPIRED" } };
      }
      return { ok: true, elapsedMs: res.elapsedMs, profile: { status: "NOT_FOUND" } };
    }

    if (!hasValidProductRows || !res.html.includes(cleanId)) {
      return { ok: true, elapsedMs: res.elapsedMs, profile: { status: "NOT_FOUND" } };
    }

    // 1. Anymarket
    let isAnymarket = false;
    let anyDetail = "";
    if (anymarketList && anymarketList.length > 0) {
      const paymentRows = doc.querySelectorAll("div.tabelaPagamento table tr");
      const rowsToInspect = paymentRows.length > 0 ? paymentRows : doc.querySelectorAll("table.table tr");
      for (const tr of rowsToInspect) {
        const cells = tr.children;
        if (!cells || cells.length < 2) continue;
        const fieldLabel = norm(cells[0].textContent).replace(/:$/, "");
        if (!fieldLabel.includes("forma de pagamento")) continue;
        const rawPay = cells[1].textContent.replace(/\s+/g, " ").trim();
        if (anymarketList.some((term) => term && norm(rawPay).includes(term))) {
          isAnymarket = true;
          anyDetail = rawPay;
          break;
        }
      }
    }

    // 2. Flag de Cor
    let hasFlag = false;
    let flagId = "";
    let flagLabel = "";
    const box = doc.getElementById("box-prioridade") || doc.querySelector("#box-prioridade");
    if (box) {
      const match = String(box.className || "").match(/\bprioridade(\d+)\b/i);
      if (match && match[1] !== "0") {
        hasFlag = true;
        flagId = match[1];
        flagLabel = (flagMap && flagMap[flagId]) ? flagMap[flagId] : `Flag ${flagId}`;
      }
    }

    // 3. Retirada
    let isPickup = false;
    let pickupDetail = "";
    if (pickupList && pickupList.length > 0) {
      const candidateRows = doc.querySelectorAll("div.tabelaDados table tr, table.table tr");
      for (const tr of candidateRows) {
        const cells = tr.children;
        if (!cells || cells.length < 2) continue;
        const fieldLabel = norm(cells[0].textContent).replace(/:$/, "");
        if (fieldLabel !== "tipo frete") continue;

        const rawFrete = cells[1].textContent.replace(/\s+/g, " ").trim();
        const titledEl = cells[1].querySelector("[title]");
        const iconTitle = titledEl ? titledEl.getAttribute("title") : "";
        const combined = `${norm(rawFrete)} | ${norm(iconTitle)}`;

        if (pickupList.some((term) => term && combined.includes(term))) {
          isPickup = true;
          pickupDetail = rawFrete || iconTitle || "Retirada";
          break;
        }
      }
    }

    // 4. Montagem (PC vs Avulso)
    let hasMontagem = false;
    let montagemDetail = "";
    for (const tr of productRows) {
      const cells = tr.children;
      if (!cells || cells.length < 4) continue;

      const referencia = norm(cells[2].textContent);
      const produto = norm(cells[3].textContent);
      const combined = `${referencia} | ${produto}`;

      if (excludeList.some((term) => term && combined.includes(term))) continue;

      const refMatches = includeList.some((term) => term && referencia.includes(term));
      const prodStartsWithAssembly =
        /^(servico\s+de\s+)?montagem\b/.test(produto) ||
        includeList.some((term) => term && term !== "montagem" && produto.includes(term));

      if (refMatches || prodStartsWithAssembly) {
        hasMontagem = true;
        montagemDetail = cells[2].textContent.trim();
        break;
      }
    }

    return {
      ok: true,
      elapsedMs: res.elapsedMs,
      profile: {
        status: "FOUND",
        isAnymarket,
        anyDetail,
        hasFlag,
        flagId,
        flagLabel,
        isPickup,
        pickupDetail,
        hasMontagem,
        montagemDetail
      }
    };
  };

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg) return false;

    if (msg.type === "ERP_30H_FETCH_PAGE_V20") {
      fetch30hListPage(msg.baseUrl, msg.pageNum)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, elapsedMs: 500, error: err.message }));
      return true;
    }

    if (msg.type === "ERP_ORDER_PROFILE_GET_V20") {
      fetchOrderFullProfile(msg.orderId, msg.rules)
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, elapsedMs: 500, error: err.message }));
      return true;
    }

    return false;
  });

  window.__erpPassiveReadOnlyV20 = true;
  return { ready: true, alreadyInstalled: false };
}

async function ensurePassiveAgentInstalled(erpTabId) {
  await chrome.scripting.executeScript({
    target: { tabId: erpTabId },
    func: installPassiveReadOnlyErpAgent
  });
}

async function sendToErpAgent(erpTabId, payload) {
  try {
    const res = await chrome.tabs.sendMessage(erpTabId, payload, { frameId: 0 });
    if (res) return res;
  } catch (_err) {
    await ensurePassiveAgentInstalled(erpTabId);
    const retry = await chrome.tabs.sendMessage(erpTabId, payload, { frameId: 0 });
    if (retry) return retry;
  }
  return { ok: false, elapsedMs: 800, error: "Sem resposta da aba do ERP" };
}

// ============================================================================
// PARSERS DE NEGÓCIO: STATUS SC, DATAS, VALORES & ROTEAMENTO DAS 4 ABAS
// ============================================================================

function parseErpDateBr(dtStr) {
  const m = String(dtStr || "").match(/(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return { iso: "", ts: 0, display: dtStr || "-" };
  const [, dd, mm, yyyy, hh = "00", mi = "00", ss = "00"] = m;
  const d = new Date(Number(yyyy), Number(mm) - 1, Number(dd), Number(hh), Number(mi), Number(ss));
  return {
    iso: `${yyyy}-${mm}-${dd}`,
    ts: d.getTime(),
    display: `${dd}/${mm}/${yyyy} ${hh}:${mi}`
  };
}

function parseBrlCurrency(valRaw) {
  const clean = String(valRaw || "")
    .replace(/[^\d,\.-]/g, "")
    .replace(/\./g, "")
    .replace(",", ".");
  const num = parseFloat(clean);
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : 0;
}

function parseCityUf(cidUf) {
  const raw = String(cidUf || "").trim();
  const m = raw.match(/^(.*?)\s*-\s*([A-Z]{2})$/i);
  if (m) return { cid: m[1].trim(), uf: m[2].toUpperCase() };
  return { cid: raw, uf: "N/I" };
}

function resolveScStatusAndSector(statusRaw) {
  const upper = String(statusRaw || "").toUpperCase().trim();
  if (!upper) return null;

  // Quando há múltiplas filiais ("ENVIADO (ES) | AGUARDANDO COLETA (SC)"), isola o segmento de SC
  const parts = upper.split("|").map((p) => p.trim()).filter(Boolean);
  let scSegment = parts.find((p) => p.includes("(SC)"));

  if (!scSegment) {
    const hasOnlyOtherBranch = parts.some((p) => /\([A-Z]{2}\)/.test(p));
    if (hasOnlyOtherBranch) return null; // Pedido exclusivo de outra filial (ex.: ES)
    scSegment = parts[0];
  }

  // Ignora pedidos onde a parte de SC já foi finalizada/expedida
  if (
    scSegment.includes("ENVIADO (SC)") ||
    scSegment.includes("ENTREGUE (SC)") ||
    scSegment.includes("CANCELADO") ||
    scSegment.includes("DEVOLVIDO")
  ) {
    return null;
  }

  for (const cfg of TABLE_CONFIG_30H) {
    if (scSegment.includes(cfg.status) || cfg.status.includes(scSegment)) {
      return { statusNorm: cfg.status, setor: cfg.setor };
    }
  }

  // Fallback seguro caso surja um status novo ativo em SC
  const isAtend = /RETIDO|DISPONIBILIDADE|REVIS|INCOMPAT|REEMBOLSO/.test(scSegment);
  return {
    statusNorm: scSegment,
    setor: isAtend ? "ATENDIMENTO" : "ESTOQUE SC"
  };
}

function formatAnymarketChannel(payText) {
  const raw = String(payText || "").trim();
  if (!raw) return "Anymarket";
  if (/kabum/i.test(raw)) return "Anymarket / KaBuM";
  if (/tiktok/i.test(raw)) return "Anymarket / TikTok";
  if (/anymarket\s*\//i.test(raw)) return raw;
  return "Anymarket";
}

// ============================================================================
// PIPELINE PRINCIPAL: MODO 1 — RELATÓRIO 30h+ AUTOMÁTICO (ALTA ESCALA 6.000+)
// ============================================================================

async function start30hFullSync() {
  if (state.running) return;
  await saveCurrentPreferences();
  await checkConnections();

  if (!state.erpTabId) {
    appendLog("Erro: Abra o ERP da Terabyteshop e faça login antes de iniciar.", "log-err");
    return;
  }

  const doSheets = el("syncToSheets").checked;
  const doFirebase = el("syncToFirebase").checked;
  const useCache = el("useSmartItemCache").checked;

  if (!doSheets && !doFirebase) {
    appendLog("Marque ao menos um destino (Planilha Google ou PRO Cloud Web).", "log-err");
    return;
  }

  const targetSpreadsheetId = state.fixedReportSpreadsheetId || state.openSpreadsheetId;
  if (doSheets && !targetSpreadsheetId) {
    appendLog("Erro: Fixe o link/ID da planilha RELATÓRIO 30+ em 'Conexões' (ou abra a planilha).", "log-err");
    el("connectorDetails").open = true;
    return;
  }

  if (doFirebase) {
    try {
      await getValidFirebaseToken();
    } catch (authErr) {
      appendLog(authErr.message, "log-err");
      el("connectorDetails").open = true;
      return;
    }
  }

  const rules = {
    anymarketList: el("anymarketTerms").value.split(",").map(normalizeText).filter(Boolean),
    flagMap: getFlagMapFromInputs(),
    pickupList: el("pickupTerms").value.split(",").map(normalizeText).filter(Boolean),
    includeList: el("includeTerms").value.split(",").map(normalizeText).filter(Boolean),
    excludeList: el("excludeTerms").value.split(",").map(normalizeText).filter(Boolean)
  };

  const rawConc = el("concurrency").value;
  const isAutoMode = rawConc === "auto";
  const maxPoolWorkers = isAutoMode ? 5 : Math.min(5, Math.max(1, Number(rawConc) || 3));
  let activeConcurrencyTarget = isAutoMode ? 4 : maxPoolWorkers;
  const userMinDelayMs = Math.max(0, Number(el("delayMs").value) || 0);

  // Reset UI
  state.running = true;
  state.cancelRequested = false;
  el("btnStart30h").disabled = true;
  el("btnStop30h").disabled = false;
  logQueue = [];
  el("logBox").innerHTML = "";
  el("p30Bar").style.width = "0%";
  el("p30Progress").textContent = "0 / 0 (0%)";
  el("p30CacheTag").textContent = "Cache 0ms: 0";
  el("k30Estoque").textContent = "0";
  el("k30EstoqueMix").textContent = "PC: 0 • Avulso: 0 • Ret: 0";
  el("k30Any").textContent = "0";
  el("k30Flags").textContent = "0";
  el("k30Atend").textContent = "0";
  el("t30Remaining").textContent = "Listando...";
  el("t30Elapsed").textContent = "00:00";
  el("t30Rate").textContent = "--";

  const globalStart = Date.now();
  let timerInterval = setInterval(() => {
    el("t30Elapsed").textContent = formatDuration((Date.now() - globalStart) / 1000);
  }, 1000);

  try {
    await ensurePassiveAgentInstalled(state.erpTabId);

    // ---------------- ESTÁGIO 1: PAGINAÇÃO DA FILA 30h+ (GET-ONLY) ----------------
    el("stage30hBanner").textContent = "Estágio 1/3: Lendo páginas da fila 30h+ no ERP...";
    appendLog("Iniciando leitura paginada passiva (GET-Only) da fila 30h+...", "log-info");

    const seenIds = new Set();
    const scOrders = [];
    let skippedNonSc = 0;
    let currentPage = 1;
    let keepPaging = true;
    const MAX_SAFE_PAGES = 450; // Suporta até ~13.500 pedidos

    while (keepPaging && currentPage <= MAX_SAFE_PAGES && !state.cancelRequested) {
      // Busca em pequenos blocos de até 3 páginas GET paralelas após validar a página 1
      const batchPages = currentPage === 1 ? [1] : [currentPage, currentPage + 1, currentPage + 2];
      el("stage30hBanner").textContent = `Estágio 1/3: Lendo página(s) ${batchPages[0]}... (${scOrders.length} pedidos SC)`;

      const pageResults = await Promise.all(
        batchPages.map((p) =>
          sendToErpAgent(state.erpTabId, {
            type: "ERP_30H_FETCH_PAGE_V20",
            baseUrl: ERP_30H_BASE_URL,
            pageNum: p
          })
        )
      );

      for (let i = 0; i < pageResults.length; i++) {
        const pNum = batchPages[i];
        const res = pageResults[i];

        if (!res || !res.ok) {
          throw new Error(`Falha ao ler página ${pNum} da lista 30h+: ${res ? res.error : "sem resposta"}`);
        }
        if (res.sessionExpired) {
          throw new Error("Sessão do ERP expirada! Faça login na aba do ERP e tente novamente.");
        }

        const rows = res.rows || [];
        if (rows.length === 0) {
          keepPaging = false;
          break;
        }

        let newInThisPage = 0;
        for (const r of rows) {
          if (seenIds.has(r.id)) continue;
          seenIds.add(r.id);
          newInThisPage++;

          const scInfo = resolveScStatusAndSector(r.stRaw);
          if (!scInfo) {
            skippedNonSc++;
            continue;
          }

          const dtParsed = parseErpDateBr(r.dt);
          const loc = parseCityUf(r.cidUf);
          const valNum = parseBrlCurrency(r.valRaw);

          const payNorm = normalizeText(r.pag);
          const listIsAny = rules.anymarketList.some((t) => t && payNorm.includes(t));

          scOrders.push({
            id: r.id,
            bling: r.bling,
            cli: r.cli,
            dt: dtParsed.display,
            iso: dtParsed.iso,
            ts: dtParsed.ts,
            st: scInfo.statusNorm,
            stRaw: r.stRaw,
            sec: scInfo.setor,
            pag: r.pag,
            cid: loc.cid,
            uf: loc.uf,
            prz: r.prz,
            val: valNum,
            fid: r.fid || "",
            flg: r.fid ? (rules.flagMap[r.fid] || `Flag ${r.fid}`) : "",
            any: listIsAny ? formatAnymarketChannel(r.pag) : "",
            ret: 0,
            mnt: 0,
            tipo: "Avulso",
            tab: "ESTOQUE (SC)",
            colD: "Avulso"
          });
        }

        // Se a página devolveu apenas IDs repetidos (fim da paginação do ERP), encerra
        if (newInThisPage === 0) {
          keepPaging = false;
          break;
        }
      }

      currentPage += batchPages.length;
      if (keepPaging) await sleep(40);
    }

    if (state.cancelRequested) {
      el("stage30hBanner").textContent = "Sincronização cancelada.";
      return;
    }

    appendLog(
      `Fila 30h+ lida: ${scOrders.length} pedidos ativos em SC (${skippedNonSc} de outras filiais/finalizados ignorados).`,
      "log-info"
    );

    if (scOrders.length === 0) {
      el("stage30hBanner").textContent = "Nenhum pedido SC 30h+ ativo encontrado.";
      el("t30Remaining").textContent = "00:00";
      return;
    }

    // ---------------- ESTÁGIO 2: ENRIQUECIMENTO PROFUNDO + CACHE ----------------
    const itemCache = useCache ? await loadItemCacheMap() : new Map();
    let cacheUpdated = false;

    let nextIdx = 0;
    let completed = 0;
    let cacheHits = 0;
    let cTabEstoque = 0, cTabAny = 0, cTabFlags = 0, cTabAtend = 0;
    let cEstPC = 0, cEstAvulso = 0, cEstRet = 0;

    let baselineLatencyMs = null;
    let emaLatencyMs = 240;
    let adaptiveExtraDelay = 0;
    let fastStreak = 0;
    let sessionExpired = false;

    const enrichStart = Date.now();
    const recentTimestamps = [];

    const finalizeOrderRouting = (ord) => {
      // Tipo físico do pedido (independente do canal/flag, útil para BI no PRO Cloud Web)
      ord.tipo = ord.ret ? "Retirada" : (ord.mnt ? "PC" : "Avulso");

      // Roteamento oficial das 4 abas da planilha RELATÓRIO 30+
      if (ord.sec === "ATENDIMENTO") {
        ord.tab = "ATENDIMENTO";
        ord.colD = ""; // Coluna AÇÃO preservada da planilha
        cTabAtend++;
      } else if (ord.any) {
        ord.tab = "ANYMARKET";
        ord.colD = ord.any;
        cTabAny++;
      } else if (ord.flg) {
        ord.tab = "FLAGS";
        ord.colD = ord.flg;
        cTabFlags++;
      } else {
        ord.tab = "ESTOQUE (SC)";
        ord.colD = ord.tipo; // "PC" | "Avulso" | "Retirada"
        cTabEstoque++;
        if (ord.tipo === "PC") cEstPC++;
        else if (ord.tipo === "Retirada") cEstRet++;
        else cEstAvulso++;
      }
    };

    let uiScheduled = false;
    const schedule30hUi = () => {
      if (uiScheduled) return;
      uiScheduled = true;
      requestAnimationFrame(() => {
        uiScheduled = false;
        const pct = Math.round((completed / scOrders.length) * 100);
        el("p30Bar").style.width = `${pct}%`;
        el("p30Progress").textContent = `${completed} / ${scOrders.length} (${pct}%)`;
        el("p30CacheTag").textContent = `Cache 0ms: ${cacheHits}`;
        el("k30Estoque").textContent = String(cTabEstoque);
        el("k30EstoqueMix").textContent = `PC: ${cEstPC} • Avulso: ${cEstAvulso} • Ret: ${cEstRet}`;
        el("k30Any").textContent = String(cTabAny);
        el("k30Flags").textContent = String(cTabFlags);
        el("k30Atend").textContent = String(cTabAtend);

        const elapsedMs = Math.max(1, Date.now() - enrichStart);
        const ratePerMin = Math.round((completed / elapsedMs) * 60000);
        el("t30Rate").textContent = `${ratePerMin}/min`;
        const remOrders = Math.max(0, scOrders.length - completed);
        if (completed > 0 && remOrders > 0) {
          const remSec = Math.ceil((remOrders / (completed / elapsedMs)) / 1000);
          el("t30Remaining").textContent = formatDuration(remSec);
        }
        updateHealthIndicator(emaLatencyMs, activeConcurrencyTarget, isAutoMode, true);
      });
    };

    const tuneLatency = (elapsedMs) => {
      if (baselineLatencyMs === null) {
        baselineLatencyMs = Math.max(110, Math.min(550, elapsedMs));
        emaLatencyMs = elapsedMs;
      } else {
        emaLatencyMs = emaLatencyMs * 0.75 + elapsedMs * 0.25;
      }
      const slow = Math.max(750, baselineLatencyMs * 2.2);
      const crit = Math.max(1300, baselineLatencyMs * 3.4);

      if (elapsedMs >= crit) {
        fastStreak = 0;
        adaptiveExtraDelay = Math.min(2000, Math.round(elapsedMs * 0.65));
        if (isAutoMode) activeConcurrencyTarget = 1;
      } else if (elapsedMs >= slow) {
        fastStreak = 0;
        adaptiveExtraDelay = Math.min(900, Math.round((elapsedMs - baselineLatencyMs) * 0.45));
        if (isAutoMode && activeConcurrencyTarget > 2) activeConcurrencyTarget--;
      } else {
        fastStreak++;
        if (adaptiveExtraDelay > 0) adaptiveExtraDelay = Math.max(0, adaptiveExtraDelay - 150);
        if (isAutoMode && fastStreak >= 10 && activeConcurrencyTarget < maxPoolWorkers) {
          activeConcurrencyTarget++;
          fastStreak = 0;
        }
      }
    };

    el("stage30hBanner").textContent = `Estágio 2/3: Classificando ${scOrders.length} pedidos (PC / Avulso / Retirada / Flags)...`;

    const enrichWorker = async (workerId) => {
      if (workerId > 0) await sleep(workerId * 55);

      while (!state.cancelRequested && !sessionExpired) {
        while (
          isAutoMode &&
          workerId >= activeConcurrencyTarget &&
          !state.cancelRequested &&
          !sessionExpired &&
          nextIdx < scOrders.length
        ) {
          await sleep(150);
        }

        const idx = nextIdx++;
        if (idx >= scOrders.length || state.cancelRequested || sessionExpired) break;

        const ord = scOrders[idx];
        const cached = useCache ? itemCache.get(ord.id) : null;

        if (cached) {
          ord.mnt = cached.m ? 1 : 0;
          ord.ret = cached.r ? 1 : 0;
          if (!ord.any && cached.a) ord.any = cached.a;
          cacheHits++;
          finalizeOrderRouting(ord);
          completed++;
          schedule30hUi();
          continue;
        }

        let res = await sendToErpAgent(state.erpTabId, {
          type: "ERP_ORDER_PROFILE_GET_V20",
          orderId: ord.id,
          rules
        });

        if (!res.ok) {
          adaptiveExtraDelay = Math.min(2200, adaptiveExtraDelay + 600);
          if (isAutoMode) activeConcurrencyTarget = 1;
          await sleep(1400);
          res = await sendToErpAgent(state.erpTabId, {
            type: "ERP_ORDER_PROFILE_GET_V20",
            orderId: ord.id,
            rules
          });
        }

        if (res && res.ok && res.profile) {
          tuneLatency(res.elapsedMs);
          const p = res.profile;
          if (p.status === "SESSION_EXPIRED") {
            sessionExpired = true;
            break;
          }
          if (p.status === "FOUND") {
            if (p.isAnymarket && !ord.any) ord.any = formatAnymarketChannel(p.anyDetail);
            if (p.hasFlag && !ord.flg) {
              ord.fid = p.flagId;
              ord.flg = p.flagLabel;
            }
            ord.ret = p.isPickup ? 1 : 0;
            ord.mnt = p.hasMontagem ? 1 : 0;

            if (useCache) {
              itemCache.set(ord.id, { m: ord.mnt, r: ord.ret, a: ord.any || "" });
              cacheUpdated = true;
            }
          }
        }

        recentTimestamps.push(Date.now());
        finalizeOrderRouting(ord);
        completed++;
        schedule30hUi();

        if (!state.cancelRequested && !sessionExpired && nextIdx < scOrders.length) {
          await sleep(userMinDelayMs + adaptiveExtraDelay);
        }
      }
    };

    const poolSize = Math.min(maxPoolWorkers, scOrders.length);
    await Promise.all(Array.from({ length: poolSize }, (_, w) => enrichWorker(w)));

    if (cacheUpdated && useCache) {
      await saveItemCacheMap(itemCache);
    }

    if (sessionExpired) {
      throw new Error("Sessão do ERP expirou durante a leitura. Faça login novamente.");
    }
    if (state.cancelRequested) {
      el("stage30hBanner").textContent = "Cancelado pelo usuário.";
      return;
    }

    // Ordena do pedido mais antigo para o mais novo (padrão oficial da planilha RELATÓRIO 30+)
    const nowTs = Date.now();
    scOrders.sort((a, b) => (a.ts || 0) - (b.ts || 0));
    for (const o of scOrders) {
      o.hrs = o.ts ? Math.max(0, Math.round(((nowTs - o.ts) / 3600000) * 10) / 10) : 30;
    }

    // ---------------- ESTÁGIO 3: GRAVAÇÃO DUPLA (SHEETS + FIREBASE SHARDED) ----------------
    let syncedSpreadsheetUrl = "";

    if (doSheets) {
      el("stage30hBanner").textContent = "Estágio 3/3: Gravando 4 abas na Planilha Google...";
      appendLog("Sincronizando 4 abas na planilha RELATÓRIO 30+ (preservando Situação Real SC)...", "log-info");

      const tabsRows = {
        ESTOQUE_SC: [],
        ANYMARKET: [],
        FLAGS: [],
        ATENDIMENTO: []
      };

      for (const o of scOrders) {
        const rowCompact = [o.iso || o.dt.split(" ")[0], o.id, o.st, o.colD];
        if (o.tab === "ATENDIMENTO") tabsRows.ATENDIMENTO.push(rowCompact);
        else if (o.tab === "ANYMARKET") tabsRows.ANYMARKET.push(rowCompact);
        else if (o.tab === "FLAGS") tabsRows.FLAGS.push(rowCompact);
        else tabsRows.ESTOQUE_SC.push(rowCompact);
      }

      if (scOrders.length <= SHEETS_CHUNK_THRESHOLD) {
        const sheetRes = await callSheetsConnector({
          action: "sync30hReport",
          spreadsheetId: targetSpreadsheetId,
          preserveManualNotes: true,
          tabs: tabsRows
        });
        syncedSpreadsheetUrl = sheetRes.spreadsheetUrl || "";
        appendLog(
          `✓ Planilha atualizada! (${sheetRes.preservedManualNotes || 0} tratativas manuais preservadas).`,
          "log-yes"
        );
      } else {
        // Modo alta escala (> 2.200 até 6.000+ pedidos): grava em blocos paginados
        const initRes = await callSheetsConnector({
          action: "sync30hChunk",
          stage: "init",
          spreadsheetId: targetSpreadsheetId,
          preserveManualNotes: true
        });
        syncedSpreadsheetUrl = initRes.spreadsheetUrl || "";
        const notesMap = initRes.preservedNotesMap || {};

        const tabKeys = ["ESTOQUE_SC", "ANYMARKET", "FLAGS", "ATENDIMENTO"];
        for (const tk of tabKeys) {
          const list = tabsRows[tk];
          const isAtend = tk === "ATENDIMENTO";
          const fullRows = list.map(([dtIso, id, st, colD]) => {
            const sv = notesMap[id] || null;
            if (isAtend) {
              return [dtIso, id, st, sv?.atendAcao || colD || "", sv?.n1 || "", sv?.n2 || ""];
            }
            return [dtIso, id, st, colD, sv?.estoqueSit || "", sv?.n2 || ""];
          });

          const CHUNK_ROWS = 1500;
          for (let offset = 0; offset < fullRows.length; offset += CHUNK_ROWS) {
            await callSheetsConnector({
              action: "sync30hChunk",
              stage: "append",
              spreadsheetId: targetSpreadsheetId,
              tabKey: tk,
              startRow: 2 + offset,
              rows: fullRows.slice(offset, offset + CHUNK_ROWS)
            });
          }
        }
        appendLog(`✓ Planilha atualizada em alta escala (${scOrders.length} pedidos)!`, "log-yes");
      }
    }

    if (doFirebase) {
      el("stage30hBanner").textContent = "Estágio 3/3: Publicando Snapshot no PRO Cloud Web...";
      appendLog("Publicando snapshot particionado no Firebase PRO Cloud...", "log-info");

      const counts = {};
      for (const cfg of TABLE_CONFIG_30H) counts[cfg.status] = 0;

      let totalValue = 0;
      const agingBuckets = { h30_48: 0, h48_72: 0, d3_5: 0, d5_plus: 0 };
      const typeCounts = { PC: 0, Avulso: 0, Retirada: 0 };
      const flagCounts = {};
      const ufCounts = {};

      for (const o of scOrders) {
        counts[o.st] = (counts[o.st] || 0) + 1;
        totalValue += o.val || 0;
        typeCounts[o.tipo] = (typeCounts[o.tipo] || 0) + 1;
        if (o.flg) flagCounts[o.flg] = (flagCounts[o.flg] || 0) + 1;
        if (o.uf) ufCounts[o.uf] = (ufCounts[o.uf] || 0) + 1;

        if (o.hrs < 48) agingBuckets.h30_48++;
        else if (o.hrs < 72) agingBuckets.h48_72++;
        else if (o.hrs < 120) agingBuckets.d3_5++;
        else agingBuckets.d5_plus++;
      }

      const snapshotTs = Date.now();
      const summary = {
        totalValue: Math.round(totalValue * 100) / 100,
        tabCounts: {
          ESTOQUE_SC: cTabEstoque,
          ANYMARKET: cTabAny,
          FLAGS: cTabFlags,
          ATENDIMENTO: cTabAtend
        },
        estoqueBreakdown: { PC: cEstPC, Avulso: cEstAvulso, Retirada: cEstRet },
        allTypeCounts: typeCounts,
        agingBuckets,
        flagCounts,
        ufCounts
      };

      const fbRes = await publishShardedSnapshotToFirebase(
        {
          timestamp: snapshotTs,
          dateLabel: new Date(snapshotTs).toLocaleString("pt-BR"),
          total: scOrders.length,
          spreadsheetId: targetSpreadsheetId || "",
          spreadsheetUrl:
            syncedSpreadsheetUrl ||
            (targetSpreadsheetId ? `https://docs.google.com/spreadsheets/d/${targetSpreadsheetId}/edit` : ""),
          gasUrl: el("gasUrl").value.trim() || DEFAULT_GAS_URL,
          counts,
          summary
        },
        scOrders
      );

      appendLog(
        `✓ Publicado no PRO Cloud Web (${fbRes.chunkCount} lote(s) no Firebase)!`,
        "log-info"
      );
    }

    el("t30Remaining").textContent = "00:00 (Fim)";
    el("stage30hBanner").textContent = `✓ Sincronização concluída (${scOrders.length} pedidos)!`;
    flushLogsNow();
  } catch (err) {
    el("stage30hBanner").textContent = "Erro na sincronização";
    el("t30Remaining").textContent = "Erro";
    appendLog(`Erro: ${err.message}`, "log-err");
    flushLogsNow();
  } finally {
    if (timerInterval) clearInterval(timerInterval);
    state.running = false;
    el("btnStart30h").disabled = false;
    el("btnStop30h").disabled = true;
  }
}

// ============================================================================
// MODO 2: CONSULTA MANUAL DE INTERVALO (100% PRESERVADA & GET-ONLY)
// ============================================================================

async function captureSheetRange() {
  if (state.running) return;
  await checkConnections();
  if (!state.sheetTabId) {
    appendLog("Abra a aba da planilha para capturar a seleção.", "log-err");
    return;
  }

  try {
    const res = await chrome.tabs.sendMessage(state.sheetTabId, { type: "GET_SHEET_SELECTION" });
    if (!res || !res.selection) {
      appendLog("Recarregue a aba da planilha (F5) uma vez para ativar a captura.", "log-err");
      return;
    }

    const match = res.selection.toUpperCase().match(/^([A-Z]+)(\d+)?(?::[A-Z]*(\d+)?)?$/);
    if (!match) {
      appendLog(`Seleção "${res.selection}" não reconhecida.`, "log-err");
      return;
    }

    el("orderCol").value = match[1];
    el("startRow").value = match[2] || "1";
    el("endRow").value = match[3] || (match[2] && !res.selection.includes(":") ? match[2] : "");
    appendLog(`Intervalo capturado: ${res.selection}`, "log-info");
  } catch (_err) {
    appendLog("Recarregue a aba do Google Sheets (F5) para capturar o intervalo.", "log-err");
  }
}

async function startManualConsultation() {
  if (state.running) return;
  await saveCurrentPreferences();
  await checkConnections();

  if (!state.openSpreadsheetId) {
    appendLog("Abra a planilha Google Sheets onde deseja gravar a consulta manual.", "log-err");
    return;
  }
  if (!state.erpTabId) {
    appendLog("Abra o ERP da Terabyteshop e faça login antes de iniciar.", "log-err");
    return;
  }

  const jobSpreadsheetId = state.openSpreadsheetId;
  const jobGid = state.gid;
  const jobErpTabId = state.erpTabId;

  const rules = {
    anymarketList: el("checkAnymarket").checked
      ? el("anymarketTerms").value.split(",").map(normalizeText).filter(Boolean)
      : [],
    flagMap: getFlagMapFromInputs(),
    pickupList: el("checkPickup").checked
      ? el("pickupTerms").value.split(",").map(normalizeText).filter(Boolean)
      : [],
    includeList: el("includeTerms").value.split(",").map(normalizeText).filter(Boolean),
    excludeList: el("excludeTerms").value.split(",").map(normalizeText).filter(Boolean)
  };

  const checkFlags = el("checkFlags").checked;
  const labelAnymarket = el("labelAnymarket").value.trim() || "Anymarket";
  const labelPickup = el("labelPickup").value || "Retirada";
  const labelYes = el("labelYes").value || "PC";
  const labelNo = el("labelNo").value || "Avulso";

  const rawConc = el("concurrency").value;
  const isAutoMode = rawConc === "auto";
  const maxPoolWorkers = isAutoMode ? 5 : Math.min(5, Math.max(1, Number(rawConc) || 3));
  let activeConcurrencyTarget = isAutoMode ? 3 : maxPoolWorkers;
  const userMinDelayMs = Math.max(0, Number(el("delayMs").value) || 0);

  const orderCol = el("orderCol").value.trim().toUpperCase() || "A";
  const writeMode = el("writeMode").value;
  const targetCol = el("targetCol").value.trim().toUpperCase() || "B";

  state.running = true;
  state.cancelRequested = false;
  el("btnStart").disabled = true;
  el("btnStop").disabled = false;
  logQueue = [];
  el("logBox").innerHTML = "";
  el("progressBar").style.width = "0%";
  el("statProgress").textContent = "0 / 0 (0%)";
  el("statAnymarket").textContent = "0";
  el("statFlag").textContent = "0";
  el("statPickup").textContent = "0";
  el("statYes").textContent = "0";
  el("statNo").textContent = "0";

  let pendingBatch = [];
  let alignedCol = null;
  let writeChain = Promise.resolve();
  let lastFlushTime = Date.now();
  const queryStartTime = Date.now();

  let timerInterval = setInterval(() => {
    el("timerElapsed").textContent = formatDuration((Date.now() - queryStartTime) / 1000);
  }, 1000);

  const scheduleFlush = (force = false) => {
    if (pendingBatch.length === 0) return writeChain;
    if (!force && pendingBatch.length < 80 && Date.now() - lastFlushTime < 10000) return writeChain;
    lastFlushTime = Date.now();
    const chunk = pendingBatch.splice(0, pendingBatch.length);
    writeChain = writeChain.then(async () => {
      await callSheetsConnector({
        action: "writeResults",
        spreadsheetId: jobSpreadsheetId,
        gid: jobGid,
        orderCol,
        writeMode,
        targetCol,
        alignedCol,
        items: chunk
      });
    });
    return writeChain;
  };

  try {
    const [, sheetData] = await Promise.all([
      ensurePassiveAgentInstalled(jobErpTabId),
      callSheetsConnector({
        action: "readOrders",
        spreadsheetId: jobSpreadsheetId,
        gid: jobGid,
        orderCol,
        startRow: el("startRow").value,
        endRow: el("endRow").value,
        ignoreHidden: el("ignoreHidden").checked
      })
    ]);

    const orders = sheetData.orders || [];
    alignedCol = sheetData.alignedCol;
    if (orders.length === 0) {
      appendLog("Nenhum pedido numérico visível encontrado nesse intervalo.", "log-err");
      return;
    }

    let nextIndex = 0, completed = 0;
    let cAny = 0, cFlag = 0, cPick = 0, cYes = 0, cNo = 0;
    let emaLatencyMs = 250;
    let sessionExpired = false;
    const runCache = new Map();

    const worker = async (wId) => {
      if (wId > 0) await sleep(wId * 60);
      while (!state.cancelRequested && !sessionExpired) {
        const idx = nextIndex++;
        if (idx >= orders.length) break;
        const { row, orderId } = orders[idx];

        let res;
        if (runCache.has(orderId)) {
          res = await runCache.get(orderId);
        } else {
          const p = sendToErpAgent(jobErpTabId, { type: "ERP_ORDER_PROFILE_GET_V20", orderId, rules });
          runCache.set(orderId, p);
          res = await p;
        }

        if (res && res.ok && res.profile) {
          emaLatencyMs = emaLatencyMs * 0.75 + res.elapsedMs * 0.25;
          const pf = res.profile;
          if (pf.status === "SESSION_EXPIRED") {
            sessionExpired = true;
            break;
          }
          if (pf.status === "FOUND") {
            let outText = labelNo;
            if (pf.isAnymarket) { outText = labelAnymarket; cAny++; }
            else if (checkFlags && pf.hasFlag) { outText = pf.flagLabel; cFlag++; }
            else if (pf.isPickup) { outText = labelPickup; cPick++; }
            else if (pf.hasMontagem) { outText = labelYes; cYes++; }
            else { cNo++; }
            pendingBatch.push({ row, text: outText });
          }
        }

        completed++;
        const pct = Math.round((completed / orders.length) * 100);
        el("progressBar").style.width = `${pct}%`;
        el("statProgress").textContent = `${completed} / ${orders.length} (${pct}%)`;
        el("statAnymarket").textContent = String(cAny);
        el("statFlag").textContent = String(cFlag);
        el("statPickup").textContent = String(cPick);
        el("statYes").textContent = String(cYes);
        el("statNo").textContent = String(cNo);
        updateHealthIndicator(emaLatencyMs, activeConcurrencyTarget, isAutoMode, true);
        scheduleFlush(false);

        await sleep(userMinDelayMs);
      }
    };

    await Promise.all(Array.from({ length: Math.min(maxPoolWorkers, orders.length) }, (_, w) => worker(w)));
    await scheduleFlush(true);
    el("timerRemaining").textContent = "00:00 (Fim)";
    appendLog("Consulta manual concluída!", "log-info");
  } catch (err) {
    appendLog("Erro: " + err.message, "log-err");
  } finally {
    if (timerInterval) clearInterval(timerInterval);
    state.running = false;
    el("btnStart").disabled = false;
    el("btnStop").disabled = true;
    flushLogsNow();
  }
}

// ============================================================================
// UTILITÁRIOS DE LOG & SAÚDE
// ============================================================================

function updateHealthIndicator(emaLatencyMs, activeTarget, isAutoMode, directActive) {
  const rounded = Math.round(emaLatencyMs);
  const modeTag = isAutoMode ? `${activeTarget}x Auto` : `${activeTarget}x Fixo`;
  el("txtFlow").textContent = `${modeTag} • GET-Only`;

  if (rounded <= 550) {
    el("dotHealth").className = "dot ok";
    el("txtHealth").textContent = `ERP Saudável (${rounded}ms)`;
  } else if (rounded <= 1150) {
    el("dotHealth").className = "dot warn";
    el("txtHealth").textContent = `ERP Moderado (${rounded}ms)`;
  } else {
    el("dotHealth").className = "dot err";
    el("txtHealth").textContent = `ERP Lento — Protegido (${rounded}ms)`;
  }
}

function flushLogsNow() {
  logFlushScheduled = false;
  if (logQueue.length === 0) return;

  const box = el("logBox");
  const frag = document.createDocumentFragment();
  const batch = logQueue.splice(0, logQueue.length);

  for (const item of batch) {
    const line = document.createElement("div");
    if (item.cssClass) line.className = item.cssClass;
    line.textContent = item.message;
    frag.appendChild(line);
  }

  box.appendChild(frag);
  while (box.childNodes.length > 250) {
    box.removeChild(box.firstChild);
  }
  box.scrollTop = box.scrollHeight;
}

function appendLog(message, cssClass = "") {
  logQueue.push({ message, cssClass });
  if (!logFlushScheduled) {
    logFlushScheduled = true;
    requestAnimationFrame(flushLogsNow);
  }
}

function sleep(ms) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}