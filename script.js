// ============================================================================
// PRO CLOUD v10 — INTELIGÊNCIA OPERACIONAL 30h+ (ALTA ESCALA 6.000+ PEDIDOS)
// Compatível com Snapshots Sharded (Extensão v2.2), Legado e RELATÓRIO 30+.xlsx
// ============================================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/12.17.1/firebase-app.js";
import {
    getFirestore, collection, doc, setDoc, getDocs, deleteDoc, query, orderBy, limit
} from "https://www.gstatic.com/firebasejs/12.17.1/firebase-firestore.js";
import {
    getAuth, signInWithEmailAndPassword, onAuthStateChanged, signOut, updatePassword
} from "https://www.gstatic.com/firebasejs/12.17.1/firebase-auth.js";

const DEFAULT_GAS_URL =
    "https://script.google.com/a/macros/terabyteshop.com.br/s/AKfycbwhhFdNlynO5mayMONyyf8hfJsuNLwOtJq502YVqXYBQ5CiLynBI0rbV1WXRSsiJdSLAg/exec";

const firebaseConfig = {
    apiKey: "AIzaSyA20u249HTh7osBExNRznpd6UmQzqmTZRY",
    authDomain: "relatorio-30h.firebaseapp.com",
    projectId: "relatorio-30h",
    storageBucket: "relatorio-30h.firebasestorage.app",
    messagingSenderId: "315379117754",
    appId: "1:315379117754:web:e1847977fc374239575c83",
    measurementId: "G-G0PKYYG4JL"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const reportsCollection = collection(db, "relatorios");

if (typeof Chart !== "undefined") {
    Chart.defaults.font.family = "'Inter', sans-serif";
    Chart.defaults.color = "#64748b";
}

const $ = (id) => document.getElementById(id);

function esc(str) {
    return String(str ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function stripAccentsUpper(str) {
    return String(str || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toUpperCase()
        .replace(/\s+/g, " ")
        .trim();
}

const listaChavesPedido = [
    "pedido", "idvenda", "id_venda", "id venda", "número do pedido", "numero do pedido", "nº pedido"
];

const tableConfig = [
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

const ATENDIMENTO_STATUS_RULES = [
    { kw: "AGUARDANDO DISPONIBILIDADE", canonical: "AGUARDANDO DISPONIBILIDADE (SC)" },
    { kw: "RETIDO", canonical: "RETIDO (SC)" },
    { kw: "INCOMPATIVEL", canonical: "INCOMPATÍVEL (SC)" },
    { kw: "COMPATIBILIDADE", canonical: "INCOMPATÍVEL (SC)" },
    { kw: "AGUARDANDO REVISAO", canonical: "AGUARDANDO REVISÃO (SC)" },
    { kw: "EM ANALISE", canonical: "AGUARDANDO REVISÃO (SC)" },
    { kw: "PARA ANALISE", canonical: "AGUARDANDO REVISÃO (SC)" },
    { kw: "PENDENTE REEMBOLSO", canonical: "PENDENTE REEMBOLSO (SC)" }
];

const ESTOQUE_STATUS_RULES = [
    { kw: "FATURADO", canonical: "FATURADO (SC)" },
    { kw: "SEPARACAO", canonical: "EM SEPARAÇÃO (SC)" },
    { kw: "AGUARDANDO COLETA", canonical: "AGUARDANDO COLETA (SC)" },
    { kw: "VERIFICADO", canonical: "VERIFICADO (SC)" },
    { kw: "MONTANDO SUA MAQUINA", canonical: "HD BRASIL ESTÁ MONTANDO SUA MÁQUINA (SC)" },
    { kw: "HD BRASIL", canonical: "HD BRASIL ESTÁ MONTANDO SUA MÁQUINA (SC)" },
    { kw: "PAGAMENTO APROVADO", canonical: "PAGAMENTO APROVADO (SC)" },
    { kw: "EM PROCESSAMENTO", canonical: "EM PROCESSAMENTO (SC)" },
    { kw: "PENDENTE TROCA", canonical: "PENDENTE TROCA (SC)" }
];

function canonicalizeScStatus(rawStatus, fallbackSetor = "ESTOQUE SC") {
    const u = stripAccentsUpper(rawStatus);
    if (!u) return { stNorm: "SEM STATUS (SC)", setor: fallbackSetor };

    const branchMatches = u.match(/[A-Z0-9\s/.-]+?\([A-Z]{2}\)/g);
    let scSeg = u;
    if (branchMatches && branchMatches.length > 0) {
        const scOnly = branchMatches.map((s) => s.trim()).filter((s) => s.endsWith("(SC)"));
        if (scOnly.length > 0) scSeg = scOnly[0];
    }

    for (const r of ATENDIMENTO_STATUS_RULES) {
        if (scSeg.includes(r.kw)) return { stNorm: r.canonical, setor: "ATENDIMENTO" };
    }
    for (const r of ESTOQUE_STATUS_RULES) {
        if (scSeg.includes(r.kw)) return { stNorm: r.canonical, setor: "ESTOQUE SC" };
    }

    return { stNorm: String(rawStatus || "").trim().toUpperCase(), setor: fallbackSetor };
}

const PAGE_SIZE = 100;
const FIRESTORE_CHUNK_SIZE = 1500;

let allOrders = [];
let filteredOrders = [];
let currentCounts = {};
let statusBreakdowns = {};
let historyCache = [];
let activeReportMeta = null;
let manualFeedbackMap = {};
let activeQueuePill = "ALL";
let currentPage = 1;
let currentTeamMessage = "";

let chartTrendHistory = null;
let chartStatusStacked = null;
let chartAging = null;
let chartQueueDoughnut = null;

// ============================================================================
// AUTENTICAÇÃO & INICIALIZAÇÃO AUTOMÁTICA
// ============================================================================

async function fazerLogin() {
    const email = $("emailInput").value.trim();
    const pass = $("passwordInput").value;
    const btn = $("btnLogin");
    const errBox = $("loginError");

    if (!email || !pass) {
        errBox.innerText = "Preencha seu e-mail corporativo e senha.";
        errBox.classList.remove("hidden");
        return;
    }

    btn.innerText = "Autenticando...";
    btn.disabled = true;
    errBox.classList.add("hidden");

    try {
        await signInWithEmailAndPassword(auth, email, pass);
    } catch (error) {
        console.error("Erro Firebase Auth:", error);
        const code = error && error.code ? error.code : "";
        if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
            errBox.innerText = "Credenciais inválidas. Verifique e-mail e senha.";
        } else if (code === "auth/too-many-requests") {
            errBox.innerText = "Muitas tentativas seguidas. Aguarde alguns instantes e tente novamente.";
        } else {
            errBox.innerText = `Falha na autenticação (${code || error.message || "verifique restrições da API Key"}).`;
        }
        errBox.classList.remove("hidden");
    } finally {
        btn.innerText = "Entrar no Sistema";
        btn.disabled = false;
    }
}

window.fazerLogin = fazerLogin;

if ($("btnLogin")) $("btnLogin").addEventListener("click", fazerLogin);
if ($("emailInput")) {
    $("emailInput").addEventListener("keydown", (e) => {
        if (e.key === "Enter") fazerLogin();
    });
}
if ($("passwordInput")) {
    $("passwordInput").addEventListener("keydown", (e) => {
        if (e.key === "Enter") fazerLogin();
    });
}

onAuthStateChanged(auth, async (user) => {
    if (user) {
        $("loginScreen").classList.add("hidden");
        $("top-nav").classList.remove("hidden");
        $("mainContainer").classList.remove("hidden");
        loadLocalIntegrationPrefs();
        await fetchHistoryFromFirebase(true);
    } else {
        $("loginScreen").classList.remove("hidden");
        $("top-nav").classList.add("hidden");
        $("mainContainer").classList.add("hidden");
    }
});

window.fazerLogout = function () {
    signOut(auth).then(() => {
        $("emailInput").value = "";
        $("passwordInput").value = "";
    });
};

window.alterarSenha = async function () {
    const newPass = $("newPasswordInput").value;
    const confirmPass = $("confirmPasswordInput").value;
    const msg = $("passwordMsg");
    msg.classList.remove("hidden", "text-rose-600", "text-emerald-600");

    if (!newPass || newPass.length < 6) {
        msg.innerText = "A senha deve ter no mínimo 6 caracteres.";
        msg.classList.add("text-rose-600");
        return;
    }
    if (newPass !== confirmPass) {
        msg.innerText = "As senhas não coincidem.";
        msg.classList.add("text-rose-600");
        return;
    }

    if (auth.currentUser) {
        try {
            await updatePassword(auth.currentUser, newPass);
            msg.innerText = "✓ Senha atualizada com sucesso!";
            msg.classList.add("text-emerald-600");
            $("newPasswordInput").value = "";
            $("confirmPasswordInput").value = "";
        } catch (_error) {
            msg.innerText = "Sessão expirada. Faça login novamente para alterar a senha.";
            msg.classList.add("text-rose-600");
        }
    }
};

window.switchTab = function (tabId) {
    ["tab-analise", "tab-historico", "tab-conta"].forEach((id) => $(id).classList.add("hidden"));
    const inactiveNav = "px-3.5 py-1.5 rounded-lg text-xs font-semibold text-slate-300 hover:text-white hover:bg-slate-700/50 transition flex items-center gap-1.5";
    const activeNav = "px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 text-white shadow-sm transition flex items-center gap-1.5";

    $("nav-analise").className = tabId === "tab-analise" ? activeNav : inactiveNav;
    $("nav-historico").className = tabId === "tab-historico" ? activeNav : inactiveNav;
    $("nav-conta").className = tabId === "tab-conta" ? activeNav : inactiveNav;

    $(tabId).classList.remove("hidden");
    if (tabId === "tab-historico") renderHistoryTable();
};

// ============================================================================
// CONFIGURAÇÃO DO CONECTOR GOOGLE SHEETS (LEITURA DE SITUAÇÃO REAL SC / AÇÃO)
// ============================================================================

function extractSpreadsheetId(raw) {
    const clean = String(raw || "").trim();
    if (!clean) return "";
    const m = clean.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
    if (m) return m[1];
    return /^[a-zA-Z0-9-_]{20,}$/.test(clean) ? clean : "";
}

function loadLocalIntegrationPrefs() {
    const savedGas = localStorage.getItem("procloud_v8_gas_url") || DEFAULT_GAS_URL;
    const savedSheet = localStorage.getItem("procloud_v8_sheet_id") || "";
    if ($("cfgGasUrl")) $("cfgGasUrl").value = savedGas;
    if ($("cfgSheetId")) $("cfgSheetId").value = savedSheet;
}

window.saveSheetIntegrationConfig = function () {
    const gas = $("cfgGasUrl").value.trim() || DEFAULT_GAS_URL;
    const sheetRaw = $("cfgSheetId").value.trim();
    localStorage.setItem("procloud_v8_gas_url", gas);
    localStorage.setItem("procloud_v8_sheet_id", sheetRaw);

    const msg = $("cfgSaveMsg");
    msg.innerText = "✓ Configuração salva no navegador!";
    msg.className = "text-center text-xs font-semibold mt-3 text-emerald-600";
    updateSheetsLinkButtons();
};

function getEffectiveGasUrl() {
    return (
        (activeReportMeta && activeReportMeta.gasUrl) ||
        localStorage.getItem("procloud_v8_gas_url") ||
        DEFAULT_GAS_URL
    );
}

function getEffectiveSpreadsheetId() {
    const fromMeta = activeReportMeta && activeReportMeta.spreadsheetId ? activeReportMeta.spreadsheetId : "";
    const fromLocal = extractSpreadsheetId(localStorage.getItem("procloud_v8_sheet_id") || "");
    return fromMeta || fromLocal;
}

function updateSheetsLinkButtons() {
    const sheetId = getEffectiveSpreadsheetId();
    const url =
        (activeReportMeta && activeReportMeta.spreadsheetUrl) ||
        (sheetId ? `https://docs.google.com/spreadsheets/d/${sheetId}/edit` : "");

    ["btnOpenSheets", "btnOpenSheetsTop"].forEach((btnId) => {
        const btn = $(btnId);
        if (!btn) return;
        if (url) {
            btn.href = url;
            btn.classList.remove("hidden");
            btn.classList.add("flex");
        } else {
            btn.classList.add("hidden");
            btn.classList.remove("flex");
        }
    });
}

window.syncSheetManualFeedback = async function () {
    if (allOrders.length === 0) {
        alert("Carregue um snapshot primeiro antes de sincronizar as tratativas.");
        return;
    }

    const rawGasUrl = getEffectiveGasUrl();
    const publicGasUrl = rawGasUrl.replace(/\/a\/macros\/[^/]+\/s\//, "/macros/s/");
    const spreadsheetId = getEffectiveSpreadsheetId();

    const btn = $("btnSyncFeedback");
    const originalHtml = btn.innerHTML;
    btn.innerHTML = "<span>⏳</span> Lendo Planilha...";
    btn.disabled = true;

    try {
        const payload = { action: "read30hFeedback", spreadsheetId };
        let text = "";

        try {
            const resp = await fetch(publicGasUrl, {
                method: "POST",
                redirect: "follow",
                headers: { "Content-Type": "text/plain;charset=utf-8" },
                body: JSON.stringify(payload)
            });
            text = await resp.text();
        } catch (_corsErr) {
            const enc = encodeURIComponent(JSON.stringify(payload));
            const resp = await fetch(`${rawGasUrl}?payload=${enc}`, {
                method: "GET",
                redirect: "follow",
                credentials: "include"
            });
            text = await resp.text();
        }

        if (text.trim().startsWith("<")) {
            throw new Error("Acesso restrito ao domínio no Apps Script.");
        }

        const json = JSON.parse(text);
        if (!json.ok) throw new Error(json.error || "Falha ao ler planilha.");

        manualFeedbackMap = json.feedbackByOrder || {};
        let matched = 0;

        allOrders.forEach((o) => {
            const fb = manualFeedbackMap[o.id];
            if (fb && (fb.nota || fb.obs)) {
                o.nota = [fb.nota, fb.obs].filter(Boolean).join(" | ");
                matched++;
            } else {
                o.nota = "";
            }
        });

        if (json.spreadsheetUrl && activeReportMeta) {
            activeReportMeta.spreadsheetUrl = json.spreadsheetUrl;
            activeReportMeta.spreadsheetId = json.spreadsheetId || spreadsheetId;
            updateSheetsLinkButtons();
        }

        const badge = $("feedbackSyncBadge");
        badge.innerText = `✓ Planilha lida: ${matched} tratativas cruzadas`;
        badge.classList.remove("hidden");

        renderExecutiveKpis();
        applyExplorerFilters(false);
    } catch (err) {
        alert(
            `Não foi possível ler diretamente o Apps Script pelo navegador (${err.message}).\n\nPara leitura direta via site externo (GitHub Pages), verifique no Apps Script > Gerenciar implantações se "Quem pode acessar" está como "Qualquer pessoa".`
        );
    } finally {
        btn.innerHTML = originalHtml;
        btn.disabled = false;
    }
};

// ============================================================================
// FIREBASE FIRESTORE: LEITURA & GRAVAÇÃO SHARDED (SUPORTE 6.000+ PEDIDOS)
// ============================================================================

window.loadLatestSnapshotFromCloud = async function () {
    const btn = $("btnSyncLatest");
    btn.innerText = "⏳ Buscando...";
    btn.disabled = true;
    try {
        await fetchHistoryFromFirebase(true);
    } finally {
        btn.innerHTML = "<span>🔄</span> Atualizar Nuvem";
        btn.disabled = false;
    }
};

window.fetchHistoryFromFirebase = async function (autoLoadNewest = false) {
    try {
        const q = query(reportsCollection, orderBy("timestamp", "desc"), limit(40));
        const snap = await getDocs(q);
        historyCache = [];
        snap.forEach((d) => historyCache.push({ id: d.id, ...d.data() }));

        $("navHistCount").innerText = historyCache.length;
        renderHistoryTable();

        if (autoLoadNewest && historyCache.length > 0) {
            await loadReport(historyCache[0].id);
        } else if (allOrders.length > 0) {
            renderTrendHistoryChart();
        }
    } catch (e) {
        console.error("Erro ao listar histórico:", e);
        $("historyTableBody").innerHTML =
            `<tr><td colspan="6" class="p-6 text-center text-rose-500 text-xs">Erro ao consultar Firebase Firestore (${esc(e.message)}).</td></tr>`;
    }
};

window.loadReport = async function (reportId) {
    const report = historyCache.find((r) => r.id === reportId);
    if (!report) return;

    $("currentReportLabel").innerText = `Carregando lotes do snapshot (${report.dateLabel})...`;
    $("emptyState").classList.add("hidden");
    $("uiArea").classList.remove("hidden");
    $("uiArea").classList.add("flex");

    try {
        let loadedOrders = [];

        if (Number(report.schemaVersion) >= 8 && Number(report.chunkCount) > 0) {
            const lotesSnap = await getDocs(collection(db, "relatorios", reportId, "lotes"));
            const chunkList = [];
            lotesSnap.forEach((ld) => chunkList.push(ld.data()));
            chunkList.sort((a, b) => (a.idx || 0) - (b.idx || 0));

            for (const ch of chunkList) {
                if (ch.payloadJson) {
                    const arr = JSON.parse(ch.payloadJson);
                    for (const item of arr) loadedOrders.push(normalizeOrderRecord(item, report.timestamp));
                }
            }
        } else if (report.orders) {
            Object.entries(report.orders).forEach(([setor, list]) => {
                (list || []).forEach((o) => {
                    loadedOrders.push(
                        normalizeOrderRecord(
                            {
                                id: o.pedido,
                                dt: o.data,
                                st: o.status,
                                sec: setor,
                                tipo: "Avulso",
                                tab: setor === "ATENDIMENTO" ? "ATENDIMENTO" : "ESTOQUE (SC)"
                            },
                            report.timestamp
                        )
                    );
                });
            });
        }

        activeReportMeta = report;
        allOrders = loadedOrders;
        $("btnSave").classList.add("hidden");
        $("btnSave").classList.remove("flex");
        $("feedbackSyncBadge").classList.add("hidden");

        const archLabel = Number(report.schemaVersion) >= 8 ? "Coletor ERP v2.2" : "Snapshot Legado";
        $("reportSourceBadge").innerText = archLabel;
        $("currentReportLabel").innerText = `Snapshot ativo: ${report.dateLabel} • ${allOrders.length.toLocaleString("pt-BR")} pedidos`;

        rebuildAggregationsFromOrders(report.counts);
        updateSheetsLinkButtons();
        refreshAllVisualizations();
        window.switchTab("tab-analise");
    } catch (err) {
        alert("Erro ao abrir lotes do snapshot: " + err.message);
    }
};

window.saveCurrentReport = async function () {
    if (allOrders.length === 0) return;

    const btn = $("btnSave");
    btn.innerText = "Salvando lotes...";
    btn.disabled = true;

    try {
        const ts = Date.now();
        const reportId = `rep_${ts}`;
        const chunks = [];
        for (let i = 0; i < allOrders.length; i += FIRESTORE_CHUNK_SIZE) {
            chunks.push(allOrders.slice(i, i + FIRESTORE_CHUNK_SIZE));
        }

        let totalValue = 0;
        const tabCounts = { ESTOQUE_SC: 0, ANYMARKET: 0, FLAGS: 0, ATENDIMENTO: 0 };
        allOrders.forEach((o) => {
            totalValue += o.val || 0;
            if (o.tab === "ATENDIMENTO") tabCounts.ATENDIMENTO++;
            else if (o.tab === "ANYMARKET") tabCounts.ANYMARKET++;
            else if (o.tab === "FLAGS") tabCounts.FLAGS++;
            else tabCounts.ESTOQUE_SC++;
        });

        const sheetId = getEffectiveSpreadsheetId();
        const masterDoc = {
            schemaVersion: 10,
            timestamp: ts,
            dateLabel: new Date(ts).toLocaleString("pt-BR"),
            total: allOrders.length,
            createdBy: auth.currentUser ? auth.currentUser.email : "Painel Web",
            spreadsheetId: sheetId,
            spreadsheetUrl: sheetId ? `https://docs.google.com/spreadsheets/d/${sheetId}/edit` : "",
            gasUrl: getEffectiveGasUrl(),
            chunkCount: chunks.length,
            counts: currentCounts,
            summaryJson: JSON.stringify({ totalValue: Math.round(totalValue * 100) / 100, tabCounts })
        };

        await setDoc(doc(db, "relatorios", reportId), masterDoc);
        await Promise.all(
            chunks.map((items, idx) =>
                setDoc(doc(db, "relatorios", reportId, "lotes", `lote_${idx}`), {
                    idx,
                    count: items.length,
                    payloadJson: JSON.stringify(items)
                })
            )
        );

        btn.classList.add("hidden");
        btn.classList.remove("flex");
        await fetchHistoryFromFirebase(false);
        activeReportMeta = { id: reportId, ...masterDoc };
        $("currentReportLabel").innerText = `Salvo na nuvem em ${masterDoc.dateLabel} (${chunks.length} lote(s))`;
        $("reportSourceBadge").innerText = "Salvo na Nuvem";
        updateSheetsLinkButtons();
        renderTrendHistoryChart();
    } catch (err) {
        alert("Erro ao salvar snapshot: " + err.message);
    } finally {
        btn.innerHTML = "<span>💾</span> Salvar Snapshot na Nuvem";
        btn.disabled = false;
    }
};

window.deleteReport = async function (reportId) {
    if (!confirm("Deseja realmente excluir este snapshot (e todos os seus lotes) da nuvem?")) return;
    try {
        const lotesSnap = await getDocs(collection(db, "relatorios", reportId, "lotes"));
        const deletions = [];
        lotesSnap.forEach((ld) => deletions.push(deleteDoc(doc(db, "relatorios", reportId, "lotes", ld.id))));
        await Promise.all(deletions);
        await deleteDoc(doc(db, "relatorios", reportId));
        await fetchHistoryFromFirebase(false);
    } catch (err) {
        alert("Erro ao excluir registro: " + err.message);
    }
};

function renderHistoryTable() {
    const tbody = $("historyTableBody");
    if (historyCache.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="p-8 text-center text-slate-400 text-xs">Nenhum snapshot salvo ainda.</td></tr>`;
        return;
    }

    const fmtBRL = (v) =>
        Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });

    tbody.innerHTML = historyCache
        .map((item) => {
            let totalVal = 0;
            if (item.summaryJson) {
                try { totalVal = JSON.parse(item.summaryJson).totalValue || 0; } catch (_e) {}
            }
            const isV8 = Number(item.schemaVersion) >= 8;
            const badgeArch = isV8
                ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">v${Number(item.schemaVersion)} Sharded (${Number(item.chunkCount || 1)} lote)</span>`
                : `<span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600">v7 Legado</span>`;

            const safeId = esc(item.id);
            return `<tr class="hover:bg-slate-50 transition">
                <td class="p-3.5 font-medium text-slate-800 whitespace-nowrap">${esc(item.dateLabel)}</td>
                <td class="p-3.5 text-center font-mono font-bold text-slate-900 tabular-nums">${Number(item.total || 0).toLocaleString("pt-BR")}</td>
                <td class="p-3.5 text-right font-mono font-semibold text-indigo-700 tabular-nums">${totalVal > 0 ? fmtBRL(totalVal) : "-"}</td>
                <td class="p-3.5 text-center">${badgeArch}</td>
                <td class="p-3.5 text-slate-500 text-xs">${esc(item.createdBy || "-")}</td>
                <td class="p-3.5 text-right space-x-2 whitespace-nowrap">
                    <button type="button" onclick="loadReport('${safeId}')" class="bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold px-3 py-1.5 rounded-lg text-xs transition">Carregar</button>
                    <button type="button" onclick="deleteReport('${safeId}')" class="bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold px-3 py-1.5 rounded-lg text-xs transition">Excluir</button>
                </td>
            </tr>`;
        })
        .join("");
}

// ============================================================================
// UPLOAD CONTINGENCIAL (.XLSX MULTI-ABAS "RELATÓRIO 30+" OU .CSV BRUTO)
// ============================================================================

function findKeyByKeywords(obj, keywords) {
    const keys = Object.keys(obj);
    for (const k of keys) if (keywords.includes(k)) return k;
    for (const k of keys) for (const kw of keywords) if (k.includes(kw)) return k;
    return null;
}

window.handleFileUpload = function (event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (e) {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: "array" });
        const officialTabs = ["ESTOQUE (SC)", "ANYMARKET", "FLAGS", "ATENDIMENTO"];
        const hasOfficialStructure = officialTabs.some((t) => workbook.SheetNames.includes(t));

        let parsedOrders = [];
        if (hasOfficialStructure) {
            officialTabs.forEach((tabName) => {
                if (!workbook.SheetNames.includes(tabName)) return;
                const rows = XLSX.utils.sheet_to_json(workbook.Sheets[tabName], {
                    header: 1,
                    defval: "",
                    raw: false,
                    dateNF: "dd/mm/yyyy"
                });
                for (let i = 1; i < rows.length; i++) {
                    const r = rows[i];
                    if (!r || r.length < 2) continue;
                    const idClean = String(r[1] || "").replace(/\D/g, "");
                    if (!/^\d{4,}$/.test(idClean)) continue;

                    const dtRaw = String(r[0] || "").trim();
                    const stRaw = String(r[2] || "").trim().toUpperCase();
                    const colD = String(r[3] || "").trim();
                    const colE = String(r[4] || "").trim();

                    let tipo = "Avulso";
                    let any = "";
                    let flg = "";
                    let nota = "";

                    if (tabName === "ATENDIMENTO") {
                        nota = [colD, colE].filter(Boolean).join(" | ");
                    } else if (tabName === "ANYMARKET") {
                        any = colD || "Anymarket";
                        nota = colE;
                    } else if (tabName === "FLAGS") {
                        flg = colD || "Flag";
                        nota = colE;
                    } else {
                        if (/pc|montagem/i.test(colD)) tipo = "PC";
                        else if (/retirada/i.test(colD)) tipo = "Retirada";
                        else tipo = "Avulso";
                        nota = colE;
                    }

                    parsedOrders.push(
                        normalizeOrderRecord(
                            {
                                id: idClean,
                                dt: dtRaw,
                                st: stRaw,
                                sec: tabName === "ATENDIMENTO" ? "ATENDIMENTO" : "ESTOQUE SC",
                                tab: tabName,
                                tipo,
                                any,
                                flg,
                                nota
                            },
                            Date.now()
                        )
                    );
                }
            });
        } else {
            const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
            const jsonData = XLSX.utils.sheet_to_json(firstSheet, { defval: "", raw: false, dateNF: "dd/mm/yyyy" });
            jsonData.forEach((row) => {
                const rN = {};
                for (const k in row) rN[k.trim().toLowerCase()] = row[k];
                const kPed = findKeyByKeywords(rN, listaChavesPedido);
                const idClean = kPed ? String(rN[kPed]).replace(/\D/g, "") : "";
                const stRaw = String(rN["status"] || "").trim().toUpperCase();
                if (!idClean || !stRaw) return;

                const canon = canonicalizeScStatus(stRaw, "");
                if (!canon.setor) return;

                const dtStr = rN["datahora"] || rN["data"] || rN["criado em"] || "-";
                const valNum = parseFloat(
                    String(rN["valortotal"] || rN["valor"] || "0").replace(/[^\d,.-]/g, "").replace(",", ".")
                ) || 0;

                parsedOrders.push(
                    normalizeOrderRecord(
                        {
                            id: idClean,
                            dt: dtStr,
                            st: canon.stNorm,
                            sec: canon.setor,
                            tab: canon.setor === "ATENDIMENTO" ? "ATENDIMENTO" : "ESTOQUE (SC)",
                            cli: rN["nomecliente"] || rN["cliente"] || "",
                            uf: (rN["uf"] || rN["estado"] || "").toString().toUpperCase(),
                            cid: rN["cidade"] || "",
                            pag: rN["formapagamento"] || "",
                            val: valNum
                        },
                        Date.now()
                    )
                );
            });
        }

        if (parsedOrders.length === 0) {
            alert("Nenhum pedido 30h+ válido foi identificado no arquivo selecionado.");
            return;
        }

        activeReportMeta = null;
        allOrders = parsedOrders;
        rebuildAggregationsFromOrders();

        $("emptyState").classList.add("hidden");
        $("uiArea").classList.remove("hidden");
        $("uiArea").classList.add("flex");
        $("btnSave").classList.remove("hidden");
        $("btnSave").classList.add("flex");
        $("reportSourceBadge").innerText = "Arquivo Local";
        $("currentReportLabel").innerText = `Arquivo importado: ${file.name} (${allOrders.length.toLocaleString("pt-BR")} pedidos — Não salvo)`;

        updateSheetsLinkButtons();
        refreshAllVisualizations();
        window.switchTab("tab-analise");
    };
    reader.readAsArrayBuffer(file);
    event.target.value = "";
};

// ============================================================================
// NORMALIZAÇÃO & MOTOR DE AGREGAÇÃO EM MEMÓRIA (< 10ms P/ 6.000 PEDIDOS)
// ============================================================================

function parseFlexibleDateToTs(dtStr) {
    const s = String(dtStr || "").trim();
    if (!s || s === "-") return 0;

    let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})(?:\s+(\d{1,2}):(\d{2}))?/);
    if (m) {
        let p1 = Number(m[1]), p2 = Number(m[2]), yy = Number(m[3]);
        if (yy < 100) yy += 2000;
        const hh = Number(m[4] || 0), mi = Number(m[5] || 0);
        const day = p2 > 12 ? p2 : p1;
        const month = p2 > 12 ? p1 : p2;
        const d = new Date(yy, month - 1, day, hh, mi);
        return isNaN(d.getTime()) ? 0 : d.getTime();
    }

    m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}))?/);
    if (m) {
        const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0));
        return isNaN(d.getTime()) ? 0 : d.getTime();
    }
    return 0;
}

function normalizeOrderRecord(raw, referenceNowTs) {
    const refTs = referenceNowTs || Date.now();
    const ts = raw.ts || parseFlexibleDateToTs(raw.dt);
    const hrs =
        typeof raw.hrs === "number" && raw.hrs > 0
            ? raw.hrs
            : ts > 0
            ? Math.max(30, Math.round(((refTs - ts) / 3600000) * 10) / 10)
            : 30;

    const { stNorm, setor } = canonicalizeScStatus(raw.st, raw.sec || "ESTOQUE SC");

    const any = String(raw.any || "").trim();
    const flg = String(raw.flg || "").trim();
    const ret = raw.ret || raw.tipo === "Retirada" ? 1 : 0;
    const mnt = raw.mnt || raw.tipo === "PC" ? 1 : 0;
    const tipo = ret ? "Retirada" : mnt ? "PC" : (raw.tipo || "Avulso");

    let tab = raw.tab;
    if (setor === "ATENDIMENTO") {
        tab = "ATENDIMENTO";
    } else if (!tab) {
        if (any) tab = "ANYMARKET";
        else if (flg) tab = "FLAGS";
        else tab = "ESTOQUE (SC)";
    }

    let dtDisplay = raw.dt || "-";
    if (ts > 0 && /^\d{4}-\d{2}-\d{2}/.test(dtDisplay)) {
        const d = new Date(ts);
        dtDisplay = d.toLocaleDateString("pt-BR");
    }

    const fb = manualFeedbackMap[raw.id];
    const nota = raw.nota || (fb ? [fb.nota, fb.obs].filter(Boolean).join(" | ") : "");

    return {
        id: String(raw.id || "").trim(),
        bling: String(raw.bling || ""),
        cli: String(raw.cli || ""),
        dt: dtDisplay,
        ts,
        hrs,
        st: stNorm,
        sec: setor,
        tab,
        tipo,
        any,
        flg,
        ret,
        mnt,
        uf: String(raw.uf || ""),
        cid: String(raw.cid || ""),
        pag: String(raw.pag || ""),
        val: Number(raw.val) || 0,
        nota
    };
}

function rebuildAggregationsFromOrders(fallbackCounts = null) {
    currentCounts = {};
    statusBreakdowns = {};

    tableConfig.forEach((c) => {
        currentCounts[c.status] = 0;
        statusBreakdowns[c.status] = {
            setor: c.setor,
            total: 0,
            avulso: 0,
            pc: 0,
            retirada: 0,
            anymarket: 0,
            flags: 0,
            valor: 0
        };
    });

    if (allOrders.length === 0 && fallbackCounts) {
        Object.entries(fallbackCounts).forEach(([st, qtd]) => {
            currentCounts[st] = Number(qtd) || 0;
            if (statusBreakdowns[st]) statusBreakdowns[st].total = currentCounts[st];
        });
        return;
    }

    allOrders.forEach((o) => {
        if (!statusBreakdowns[o.st]) {
            currentCounts[o.st] = 0;
            statusBreakdowns[o.st] = {
                setor: o.sec,
                total: 0,
                avulso: 0,
                pc: 0,
                retirada: 0,
                anymarket: 0,
                flags: 0,
                valor: 0
            };
        }

        currentCounts[o.st]++;
        const b = statusBreakdowns[o.st];
        b.total++;
        b.valor += o.val || 0;

        if (o.any) b.anymarket++;
        else if (o.flg) b.flags++;
        else if (o.tipo === "PC") b.pc++;
        else if (o.tipo === "Retirada") b.retirada++;
        else b.avulso++;
    });
}

// ============================================================================
// RENDERIZAÇÃO DE KPIs, TABELA ESCURA, GRÁFICOS E MENSAGEM DA EQUIPE
// ============================================================================

function refreshAllVisualizations() {
    populateStatusFilterDropdown();
    updateQueuePillCounters();
    renderExecutiveKpis();
    renderDarkSummaryTable();
    generateTextForTeam();
    renderTrendHistoryChart();
    renderStatusStackedChart();
    renderAgingChart();
    renderQueueDoughnutChart();
    applyExplorerFilters(true);
}

function formatCurrencyBRL(value) {
    return Number(value || 0).toLocaleString("pt-BR", {
        style: "currency",
        currency: "BRL",
        maximumFractionDigits: 0
    });
}

function updateQueuePillCounters() {
    let cEst = 0, cAny = 0, cFlg = 0, cAtd = 0;
    allOrders.forEach((o) => {
        if (o.tab === "ATENDIMENTO") cAtd++;
        else if (o.tab === "ANYMARKET") cAny++;
        else if (o.tab === "FLAGS") cFlg++;
        else cEst++;
    });

    $("qpill-ALL").innerText = `Todos (${allOrders.length.toLocaleString("pt-BR")})`;
    $("qpill-ESTOQUE").innerText = `📦 Aba ESTOQUE (SC) (${cEst.toLocaleString("pt-BR")})`;
    $("qpill-ANYMARKET").innerText = `🛒 Aba ANYMARKET (${cAny.toLocaleString("pt-BR")})`;
    $("qpill-FLAGS").innerText = `🚩 Aba FLAGS (${cFlg.toLocaleString("pt-BR")})`;
    $("qpill-ATENDIMENTO").innerText = `🎧 Aba ATENDIMENTO (${cAtd.toLocaleString("pt-BR")})`;
}

function renderExecutiveKpis() {
    const total = allOrders.length || Object.values(currentCounts).reduce((a, b) => a + b, 0);
    let totalVal = 0;
    let crit72 = 0, crit120 = 0;
    let cEst = 0, cAny = 0, cFlg = 0, cAtd = 0;
    let cPC = 0, cAv = 0, cRet = 0;
    let cFeedback = 0;

    allOrders.forEach((o) => {
        totalVal += o.val || 0;
        if (o.hrs >= 72) crit72++;
        if (o.hrs >= 120) crit120++;

        if (o.tab === "ATENDIMENTO") cAtd++;
        else if (o.tab === "ANYMARKET") cAny++;
        else if (o.tab === "FLAGS") cFlg++;
        else {
            cEst++;
            if (o.tipo === "PC") cPC++;
            else if (o.tipo === "Retirada") cRet++;
            else cAv++;
        }

        if (o.nota && o.nota.trim() !== "") cFeedback++;
    });

    $("kpiTotal").innerText = total.toLocaleString("pt-BR");
    $("kpiValorTotal").innerText = totalVal > 0 ? formatCurrencyBRL(totalVal) : "R$ --";
    $("kpiTicketMedio").innerText =
        totalVal > 0 && total > 0 ? `Ticket médio: ${formatCurrencyBRL(totalVal / total)}` : "Aguardando valor ERP";

    $("kpiAgingCrit").innerText = crit72.toLocaleString("pt-BR");
    $("kpiAging5d").innerText = `+5 dias (120h+): ${crit120.toLocaleString("pt-BR")}`;

    $("kpiEstoqueSc").innerText = cEst.toLocaleString("pt-BR");
    $("kpiEstoqueMix").innerText = `PC: ${cPC} · Av: ${cAv} · Ret: ${cRet}`;

    $("kpiAnyFlags").innerText = (cAny + cFlg).toLocaleString("pt-BR");
    $("kpiAnyFlagsSub").innerText = `Any: ${cAny} · Flags: ${cFlg}`;

    $("kpiAtendimento").innerText = cAtd.toLocaleString("pt-BR");
    $("kpiFeedbackCount").innerText = `Planilha anotada: ${cFeedback}`;

    const deltaEl = $("kpiTotalDelta");
    let prevReport = null;
    if (activeReportMeta && historyCache.length > 1) {
        const idx = historyCache.findIndex((r) => r.id === activeReportMeta.id);
        if (idx >= 0 && idx + 1 < historyCache.length) prevReport = historyCache[idx + 1];
    } else if (!activeReportMeta && historyCache.length > 0) {
        prevReport = historyCache[0];
    }

    if (prevReport && typeof prevReport.total === "number" && prevReport.total > 0) {
        const diff = total - prevReport.total;
        const pct = Math.round((Math.abs(diff) / prevReport.total) * 100);
        if (diff < 0) {
            deltaEl.innerText = `▼ ${diff} (-${pct}%)`;
            deltaEl.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 font-mono tabular-nums";
        } else if (diff > 0) {
            deltaEl.innerText = `▲ +${diff} (+${pct}%)`;
            deltaEl.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-700 font-mono tabular-nums";
        } else {
            deltaEl.innerText = "= Estável";
            deltaEl.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-mono";
        }
    } else {
        deltaEl.innerText = "Base Atual";
        deltaEl.className = "text-[10px] font-bold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-mono";
    }
}

function renderDarkSummaryTable() {
    const tbody = $("tableBody");
    let html = "";
    let grandTotal = 0, grandVal = 0, gAv = 0, gPc = 0, gRet = 0, gAny = 0, gFlg = 0;

    const allStatuses = [
        ...tableConfig.map((c) => c.status),
        ...Object.keys(statusBreakdowns).filter((s) => !tableConfig.some((c) => c.status === s))
    ];

    allStatuses.forEach((st) => {
        const b = statusBreakdowns[st];
        if (!b) return;
        grandTotal += b.total;
        grandVal += b.valor;
        gAv += b.avulso;
        gPc += b.pc;
        gRet += b.retirada;
        gAny += b.anymarket;
        gFlg += b.flags;

        const badgeSetor =
            b.setor === "ESTOQUE SC"
                ? `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-blue-500/10 text-blue-400 border border-blue-500/20">Estoque SC</span>`
                : `<span class="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">Atendimento</span>`;

        const dim = (n, color = "text-slate-200") =>
            n > 0 ? `<span class="font-mono font-semibold ${color}">${n}</span>` : `<span class="font-mono text-slate-600">0</span>`;

        const safeAttrSt = esc(st);
        html += `<tr data-status="${safeAttrSt}" onclick="quickFilterByStatus(this.dataset.status)" class="cursor-pointer">
            <td class="font-medium text-slate-200">${esc(st)}</td>
            <td>${badgeSetor}</td>
            <td class="text-center tabular-nums">${dim(b.avulso)}</td>
            <td class="text-center tabular-nums">${dim(b.pc, "text-indigo-300")}</td>
            <td class="text-center tabular-nums">${dim(b.retirada, "text-orange-300")}</td>
            <td class="text-center tabular-nums">${dim(b.anymarket, "text-sky-300")}</td>
            <td class="text-center tabular-nums">${dim(b.flags, "text-amber-300")}</td>
            <td class="text-right font-mono text-xs tabular-nums text-slate-300">${b.valor > 0 ? formatCurrencyBRL(b.valor) : "-"}</td>
            <td class="text-right font-mono text-base tabular-nums ${b.total > 0 ? "text-white font-bold" : "text-slate-600"}">${b.total}</td>
        </tr>`;
    });

    html += `<tr class="bg-slate-800/90 font-bold">
        <td class="text-white">TOTAL CONSOLIDADO (30h+)</td>
        <td></td>
        <td class="text-center font-mono text-slate-200 tabular-nums">${gAv}</td>
        <td class="text-center font-mono text-indigo-300 tabular-nums">${gPc}</td>
        <td class="text-center font-mono text-orange-300 tabular-nums">${gRet}</td>
        <td class="text-center font-mono text-sky-300 tabular-nums">${gAny}</td>
        <td class="text-center font-mono text-amber-300 tabular-nums">${gFlg}</td>
        <td class="text-right font-mono text-emerald-300 tabular-nums">${grandVal > 0 ? formatCurrencyBRL(grandVal) : "-"}</td>
        <td class="text-right font-mono text-lg text-white tabular-nums">${grandTotal}</td>
    </tr>`;

    tbody.innerHTML = html;
}

window.quickFilterByStatus = function (statusName) {
    if (!statusName) return;
    activeQueuePill = "ALL";
    ["ALL", "ESTOQUE (SC)", "ANYMARKET", "FLAGS", "ATENDIMENTO"].forEach((k) => {
        const id = k === "ESTOQUE (SC)" ? "qpill-ESTOQUE" : `qpill-${k}`;
        if ($(id)) $(id).classList.toggle("active", k === "ALL");
    });
    $("filterStatus").value = statusName;
    applyExplorerFilters(true);
    $("explorerSection").scrollIntoView({ behavior: "smooth", block: "start" });
};

function generateTextForTeam() {
    const hora = new Date().toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    let cEst = 0, cPC = 0, cAv = 0, cRet = 0, cAny = 0, cFlg = 0;
    allOrders.forEach((o) => {
        if (o.tab === "ANYMARKET") cAny++;
        else if (o.tab === "FLAGS") cFlg++;
        else if (o.tab === "ESTOQUE (SC)") {
            cEst++;
            if (o.tipo === "PC") cPC++;
            else if (o.tipo === "Retirada") cRet++;
            else cAv++;
        }
    });

    let texto = `Bom dia meus consagrados!\n\nSegue relação de 30+ para avaliação, retirado às ${hora}, podem ter ocorrido atualizações!\n\nEstoque SC @Mario Tobal Se precisar de uma mão só avisar!\n\n`;
    tableConfig.forEach((c) => {
        if (c.setor === "ESTOQUE SC" && currentCounts[c.status] > 0) {
            texto += `${c.status}    ${currentCounts[c.status]}\n`;
        }
    });

    if (allOrders.length > 0) {
        texto += `\nDivisão nas abas (Estoque SC): Padrão ${cEst} (Avulso: ${cAv} | PC: ${cPC} | Retirada: ${cRet}) • Anymarket: ${cAny} • Flags: ${cFlg}\n`;
    }

    texto += `\nATENDIMENTO - Já em validação, quebras bem controladas, e validando casos de pendente reembolso e retido para a finalização.\n\n`;
    tableConfig.forEach((c) => {
        if (c.setor === "ATENDIMENTO" && currentCounts[c.status] > 0) {
            texto += `${c.status}    ${currentCounts[c.status]}\n`;
        }
    });

    const sheetId = getEffectiveSpreadsheetId();
    const sheetLink = sheetId ? `https://docs.google.com/spreadsheets/d/${sheetId}/edit` : "RELATÓRIO 30+";
    texto += `\nSegue planilha para acompanhamento:\n${sheetLink}`;
    currentTeamMessage = texto;
}

window.copyText = function () {
    navigator.clipboard.writeText(currentTeamMessage).then(() => {
        $("copyMsg").classList.remove("hidden");
        setTimeout(() => $("copyMsg").classList.add("hidden"), 3000);
    });
};

// ============================================================================
// GRÁFICOS ESTRATÉGICOS (CHART.JS)
// ============================================================================

function renderTrendHistoryChart() {
    if (chartTrendHistory) chartTrendHistory.destroy();
    const ctx = $("trendHistoryChart").getContext("2d");

    const points = [...historyCache].slice(0, 15).reverse();
    const labels = points.length
        ? points.map((p) => {
              const parts = String(p.dateLabel || "").split(",");
              return parts[0] + (parts[1] ? " " + parts[1].trim().slice(0, 5) : "");
          })
        : ["Atual"];
    const values = points.length
        ? points.map((p) => Number(p.total || 0))
        : [allOrders.length];

    chartTrendHistory = new Chart(ctx, {
        type: "line",
        data: {
            labels,
            datasets: [
                {
                    label: "Fila 30h+",
                    data: values,
                    borderColor: "#2563eb",
                    backgroundColor: "rgba(37, 99, 235, 0.1)",
                    borderWidth: 2.5,
                    fill: true,
                    tension: 0.35,
                    pointRadius: 4,
                    pointBackgroundColor: "#ffffff",
                    pointBorderColor: "#2563eb",
                    pointBorderWidth: 2
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { grid: { display: false }, ticks: { maxRotation: 25, font: { size: 10 } } },
                y: { beginAtZero: true, border: { display: false }, grid: { color: "#f1f5f9" } }
            }
        }
    });
}

function renderStatusStackedChart() {
    if (chartStatusStacked) chartStatusStacked.destroy();
    const ctx = $("statusStackedChart").getContext("2d");

    const activeSt = Object.keys(statusBreakdowns).filter((st) => statusBreakdowns[st].total > 0);
    const labels = activeSt.map((s) => s.replace(" (SC)", ""));

    chartStatusStacked = new Chart(ctx, {
        type: "bar",
        data: {
            labels: labels.length ? labels : ["Sem pendências"],
            datasets: [
                { label: "Avulso", data: activeSt.map((s) => statusBreakdowns[s].avulso), backgroundColor: "#3b82f6", borderRadius: 4 },
                { label: "PC (Montagem)", data: activeSt.map((s) => statusBreakdowns[s].pc), backgroundColor: "#6366f1", borderRadius: 4 },
                { label: "Anymarket", data: activeSt.map((s) => statusBreakdowns[s].anymarket), backgroundColor: "#0ea5e9", borderRadius: 4 },
                { label: "Flags", data: activeSt.map((s) => statusBreakdowns[s].flags), backgroundColor: "#f59e0b", borderRadius: 4 },
                { label: "Retirada", data: activeSt.map((s) => statusBreakdowns[s].retirada), backgroundColor: "#10b981", borderRadius: 4 }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { position: "bottom", labels: { usePointStyle: true, boxWidth: 8, padding: 14, font: { size: 11 } } } },
            scales: {
                x: { stacked: true, grid: { display: false }, ticks: { font: { size: 10 } } },
                y: { stacked: true, beginAtZero: true, border: { display: false }, grid: { color: "#f1f5f9" } }
            }
        }
    });
}

function renderAgingChart() {
    if (chartAging) chartAging.destroy();
    let b1 = 0, b2 = 0, b3 = 0, b4 = 0;
    allOrders.forEach((o) => {
        if (o.hrs < 48) b1++;
        else if (o.hrs < 72) b2++;
        else if (o.hrs < 120) b3++;
        else b4++;
    });

    chartAging = new Chart($("agingChart").getContext("2d"), {
        type: "bar",
        data: {
            labels: ["30h – 48h", "48h – 72h", "3 a 5 dias (72–120h)", "+5 dias (120h+)"],
            datasets: [
                {
                    label: "Pedidos",
                    data: [b1, b2, b3, b4],
                    backgroundColor: ["#3b82f6", "#f59e0b", "#f97316", "#e11d48"],
                    borderRadius: 6,
                    barThickness: 34
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                x: { grid: { display: false } },
                y: { beginAtZero: true, border: { display: false }, grid: { color: "#f1f5f9" } }
            }
        }
    });
}

function renderQueueDoughnutChart() {
    if (chartQueueDoughnut) chartQueueDoughnut.destroy();
    let qEst = 0, qAny = 0, qFlg = 0, qAtd = 0;
    allOrders.forEach((o) => {
        if (o.tab === "ATENDIMENTO") qAtd++;
        else if (o.tab === "ANYMARKET") qAny++;
        else if (o.tab === "FLAGS") qFlg++;
        else qEst++;
    });

    chartQueueDoughnut = new Chart($("queueDoughnutChart").getContext("2d"), {
        type: "doughnut",
        data: {
            labels: ["ESTOQUE (SC)", "ANYMARKET", "FLAGS", "ATENDIMENTO"],
            datasets: [
                {
                    data: [qEst, qAny, qFlg, qAtd],
                    backgroundColor: ["#2563eb", "#0ea5e9", "#f59e0b", "#10b981"],
                    borderWidth: 0,
                    hoverOffset: 5
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: "66%",
            plugins: { legend: { position: "bottom", labels: { usePointStyle: true, padding: 16, font: { size: 11 } } } }
        }
    });
}

// ============================================================================
// EXPLORADOR VIRTUALIZADO (6.000+ PEDIDOS SEM TRAVAR O DOM)
// ============================================================================

function populateStatusFilterDropdown() {
    const sel = $("filterStatus");
    const prev = sel.value;
    const activeStatuses = Object.keys(statusBreakdowns).filter((s) => statusBreakdowns[s].total > 0);
    let html = `<option value="ALL">Status: Todos (${allOrders.length.toLocaleString("pt-BR")})</option>`;
    activeStatuses.forEach((st) => {
        html += `<option value="${esc(st)}">${esc(st)} (${statusBreakdowns[st].total})</option>`;
    });
    sel.innerHTML = html;
    if (activeStatuses.includes(prev)) sel.value = prev;
}

window.setQueuePill = function (queueName) {
    activeQueuePill = queueName;
    const mapIds = {
        "ALL": "qpill-ALL",
        "ESTOQUE (SC)": "qpill-ESTOQUE",
        "ANYMARKET": "qpill-ANYMARKET",
        "FLAGS": "qpill-FLAGS",
        "ATENDIMENTO": "qpill-ATENDIMENTO"
    };
    Object.entries(mapIds).forEach(([k, id]) => {
        if ($(id)) $(id).classList.toggle("active", k === queueName);
    });
    applyExplorerFilters(true);
};

window.resetExplorerFilters = function () {
    $("searchOrderInput").value = "";
    $("filterStatus").value = "ALL";
    $("filterTipo").value = "ALL";
    $("filterAging").value = "ALL";
    $("filterFeedback").value = "ALL";
    setQueuePill("ALL");
};

window.applyExplorerFilters = function (resetPage = true) {
    const qText = $("searchOrderInput").value.trim().toLowerCase();
    const fStatus = $("filterStatus").value;
    const fTipo = $("filterTipo").value;
    const fAging = $("filterAging").value;
    const fFeedback = $("filterFeedback").value;

    filteredOrders = allOrders.filter((o) => {
        if (activeQueuePill !== "ALL" && o.tab !== activeQueuePill) return false;
        if (fStatus !== "ALL" && o.st !== fStatus) return false;

        if (fTipo !== "ALL") {
            if (fTipo === "HAS_ANY" && !o.any) return false;
            else if (fTipo === "HAS_FLAG" && !o.flg) return false;
            else if (["PC", "Avulso", "Retirada"].includes(fTipo) && o.tipo !== fTipo) return false;
        }

        if (fAging !== "ALL") {
            if (fAging === "30_48" && !(o.hrs < 48)) return false;
            if (fAging === "48_72" && !(o.hrs >= 48 && o.hrs < 72)) return false;
            if (fAging === "72_120" && !(o.hrs >= 72 && o.hrs < 120)) return false;
            if (fAging === "120_PLUS" && !(o.hrs >= 120)) return false;
        }

        if (fFeedback === "FILLED" && !o.nota) return false;
        if (fFeedback === "PENDING" && o.nota) return false;

        if (qText) {
            const hay = `${o.id} ${o.bling} ${o.cli} ${o.cid} ${o.uf} ${o.any} ${o.flg} ${o.nota} ${o.st}`.toLowerCase();
            if (!hay.includes(qText)) return false;
        }

        return true;
    });

    if (resetPage) currentPage = 1;
    $("filteredCountLabel").innerText = `${filteredOrders.length.toLocaleString("pt-BR")} pedidos`;
    renderExplorerPage();
};

window.changeExplorerPage = function (delta) {
    const maxPage = Math.max(1, Math.ceil(filteredOrders.length / PAGE_SIZE));
    currentPage = Math.min(maxPage, Math.max(1, currentPage + delta));
    renderExplorerPage();
};

function renderExplorerPage() {
    const tbody = $("ordersExplorerBody");
    const total = filteredOrders.length;

    if (total === 0) {
        tbody.innerHTML = `<tr><td colspan="9" class="p-10 text-center text-slate-400 font-medium">Nenhum pedido encontrado para os filtros aplicados.</td></tr>`;
        $("pageInfoLabel").innerText = "Exibindo 0 de 0";
        $("btnPrevPage").disabled = true;
        $("btnNextPage").disabled = true;
        return;
    }

    const maxPage = Math.ceil(total / PAGE_SIZE);
    if (currentPage > maxPage) currentPage = maxPage;

    const startIdx = (currentPage - 1) * PAGE_SIZE;
    const endIdx = Math.min(total, startIdx + PAGE_SIZE);
    const slice = filteredOrders.slice(startIdx, endIdx);

    $("pageInfoLabel").innerText = `Página ${currentPage} de ${maxPage} • Exibindo ${(startIdx + 1).toLocaleString("pt-BR")}–${endIdx.toLocaleString("pt-BR")} de ${total.toLocaleString("pt-BR")}`;
    $("btnPrevPage").disabled = currentPage <= 1;
    $("btnNextPage").disabled = currentPage >= maxPage;

    let html = "";
    for (const o of slice) {
        const agingBadge =
            o.hrs >= 120
                ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold font-mono bg-rose-100 text-rose-800">${Math.round(o.hrs)}h</span>`
                : o.hrs >= 72
                ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold font-mono bg-amber-100 text-amber-800">${Math.round(o.hrs)}h</span>`
                : `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold font-mono bg-slate-100 text-slate-700">${Math.round(o.hrs)}h</span>`;

        const tabBadge =
            o.tab === "ANYMARKET"
                ? `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-50 text-sky-700 border border-sky-200">ANYMARKET</span>`
                : o.tab === "FLAGS"
                ? `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">FLAGS</span>`
                : o.tab === "ATENDIMENTO"
                ? `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">ATENDIMENTO</span>`
                : `<span class="px-2 py-0.5 rounded-md text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">ESTOQUE (SC)</span>`;

        const tags = [];
        if (o.tipo === "PC") tags.push(`<span class="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 font-bold text-[10px]">🛠️ PC</span>`);
        else if (o.tipo === "Retirada") tags.push(`<span class="px-2 py-0.5 rounded bg-orange-100 text-orange-800 font-bold text-[10px]">🏢 Retirada</span>`);
        else tags.push(`<span class="px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold text-[10px]">Avulso</span>`);

        if (o.any) tags.push(`<span class="px-2 py-0.5 rounded bg-sky-100 text-sky-800 font-semibold text-[10px]">${esc(o.any)}</span>`);
        if (o.flg) tags.push(`<span class="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-[10px]">🚩 ${esc(o.flg)}</span>`);

        const locStr = o.cli
            ? `<div class="font-medium text-slate-800 truncate max-w-[170px]" title="${esc(o.cli)}">${esc(o.cli)}</div><div class="text-[10px] text-slate-400">${o.cid ? esc(o.cid) + " - " : ""}${esc(o.uf || "")}</div>`
            : `<span class="text-slate-400">-</span>`;

        const notaHtml = o.nota
            ? `<span class="inline-block px-2 py-1 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold text-[11px]">${esc(o.nota)}</span>`
            : `<span class="text-slate-300 text-[11px]">—</span>`;

        html += `<tr class="hover:bg-slate-50/90 transition">
            <td class="p-3 text-slate-600 font-mono whitespace-nowrap">${esc(o.dt)}</td>
            <td class="p-3 text-center">${agingBadge}</td>
            <td class="p-3 font-mono font-bold text-blue-700">${esc(o.id)}</td>
            <td class="p-3 whitespace-nowrap">${tabBadge}</td>
            <td class="p-3"><div class="flex flex-wrap gap-1">${tags.join("")}</div></td>
            <td class="p-3"><span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold text-[11px]">${esc(o.st)}</span></td>
            <td class="p-3">${locStr}</td>
            <td class="p-3 text-right font-mono font-semibold text-slate-800 whitespace-nowrap tabular-nums">${o.val > 0 ? o.val.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "-"}</td>
            <td class="p-3">${notaHtml}</td>
        </tr>`;
    }

    tbody.innerHTML = html;
}

window.copyFilteredOrderIds = function () {
    if (filteredOrders.length === 0) return alert("Nenhum pedido na seleção atual.");
    const text = filteredOrders.map((o) => o.id).join("\n");
    navigator.clipboard.writeText(text).then(() => {
        alert(`✓ ${filteredOrders.length.toLocaleString("pt-BR")} IDs de pedidos copiados!`);
    });
};

window.copyFilteredTSV = function () {
    if (filteredOrders.length === 0) return alert("Nenhum pedido na seleção atual.");
    let tsv = "Data\tPedido\tStatus\tFila_Aba\tTipo\tAnymarket\tFlag\tAging_Horas\tCliente\tUF\tValor\tSituacao_Real_SC\n";
    filteredOrders.forEach((o) => {
        tsv += `${o.dt}\t${o.id}\t${o.st}\t${o.tab}\t${o.tipo}\t${o.any || "-"}\t${o.flg || "-"}\t${Math.round(o.hrs)}h\t${o.cli || "-"}\t${o.uf || "-"}\t${o.val || 0}\t${o.nota || ""}\n`;
    });
    navigator.clipboard.writeText(tsv).then(() => {
        alert(`✓ ${filteredOrders.length.toLocaleString("pt-BR")} registros copiados em formato de planilha (TSV)!`);
    });
};

// ============================================================================
// EXPORTAÇÃO DE RELATÓRIO EXECUTIVO EM PDF
// ============================================================================

window.generatePDF = function () {
    window.scrollTo(0, 0);
    const total = allOrders.length || Object.values(currentCounts).reduce((a, b) => a + b, 0);
    let totalVal = 0, crit72 = 0, cEst = 0, cAny = 0, cFlg = 0, cAtd = 0, cPC = 0, cAv = 0;

    allOrders.forEach((o) => {
        totalVal += o.val || 0;
        if (o.hrs >= 72) crit72++;
        if (o.tab === "ATENDIMENTO") cAtd++;
        else if (o.tab === "ANYMARKET") cAny++;
        else if (o.tab === "FLAGS") cFlg++;
        else {
            cEst++;
            if (o.tipo === "PC") cPC++;
            else cAv++;
        }
    });

    const cardStyle = "border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; background: #f8fafc;";
    $("pdfKpiGrid").innerHTML = `
        <div style="${cardStyle}">
            <div style="font-size:10px; color:#64748b; font-weight:700; text-transform:uppercase;">Total Fila 30h+</div>
            <div style="font-size:18px; font-weight:800; color:#0f172a; margin-top:3px;">${total.toLocaleString("pt-BR")}</div>
        </div>
        <div style="${cardStyle}">
            <div style="font-size:10px; color:#64748b; font-weight:700; text-transform:uppercase;">Capital Retido</div>
            <div style="font-size:18px; font-weight:800; color:#1e40af; margin-top:3px;">${totalVal > 0 ? formatCurrencyBRL(totalVal) : "N/D"}</div>
        </div>
        <div style="${cardStyle}">
            <div style="font-size:10px; color:#64748b; font-weight:700; text-transform:uppercase;">Aging Crítico (72h+)</div>
            <div style="font-size:18px; font-weight:800; color:#e11d48; margin-top:3px;">${crit72.toLocaleString("pt-BR")}</div>
        </div>
        <div style="${cardStyle}">
            <div style="font-size:10px; color:#64748b; font-weight:700; text-transform:uppercase;">Anymarket / Flags</div>
            <div style="font-size:18px; font-weight:800; color:#d97706; margin-top:3px;">${cAny} / ${cFlg}</div>
        </div>
    `;

    $("executiveAnalysis").innerHTML = `
        <p style="margin:0 0 8px 0;">O monitoramento operacional de Santa Catarina registra atualmente <strong>${total.toLocaleString("pt-BR")} pedidos</strong> com permanência superior a 30 horas${totalVal > 0 ? `, representando um volume financeiro retido de <strong>${formatCurrencyBRL(totalVal)}</strong>` : ""}.</p>
        <p style="margin:0;">Na distribuição operacional das filas, <strong>${cEst.toLocaleString("pt-BR")} pedidos</strong> concentram-se na aba padrão de <em>Estoque SC</em> (${cAv} Avulsos e ${cPC} PCs com Montagem), <strong>${cAny}</strong> pertencem a canais <em>Anymarket</em>, <strong>${cFlg}</strong> possuem <em>Flags de Alerta</em> e <strong>${cAtd}</strong> estão sob tratativa do <em>Atendimento</em>.</p>
    `;

    let tableHTML = `<thead><tr><th>Status Operacional</th><th>Setor</th><th>Avulso</th><th>PC</th><th>Anymarket</th><th>Flags</th><th>Total</th></tr></thead><tbody>`;
    tableConfig.forEach((c) => {
        const b = statusBreakdowns[c.status] || { total: currentCounts[c.status] || 0, avulso: 0, pc: 0, anymarket: 0, flags: 0 };
        tableHTML += `<tr>
            <td>${esc(c.status)}</td>
            <td>${esc(c.setor)}</td>
            <td>${b.avulso}</td>
            <td>${b.pc}</td>
            <td>${b.anymarket}</td>
            <td>${b.flags}</td>
            <td style="font-weight:700;">${b.total}</td>
        </tr>`;
    });
    $("pdfTable").innerHTML = tableHTML + `</tbody>`;
    $("pdfDate").innerText = `Emitido em: ${new Date().toLocaleString("pt-BR")}`;

    document.body.classList.add("is-printing");
    html2pdf()
        .set({
            margin: 12,
            filename: `PRO_Cloud_Executivo_30h_${new Date().toISOString().slice(0, 10)}.pdf`,
            jsPDF: { unit: "mm", format: "a4", orientation: "portrait" }
        })
        .from($("pdfContent"))
        .save()
        .catch((err) => alert("Erro ao gerar PDF: " + err.message))
        .finally(() => document.body.classList.remove("is-printing"));
};