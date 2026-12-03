// ==UserScript==
// @name         Playground Executor KeepAlive (伴生防125s断流)
// @namespace    pg-keepalive.companion
// @version      0.1.3
// @description  独立伴生油猴脚本：在 Playground Executor (gg.txt) 工具流长静默期同步注入合法 thought 心跳帧，防止 125s 空闲掐断（零侵入原脚本；含防后台降频、WS防断连与一键脱敏诊断报告）。
// @match        https://aistudio.google.com/*
// @run-at       document-start
// @inject-into  content
// @grant        none
// @updateURL    https://raw.githubusercontent.com/xxs-ddc/st-4a-guard/main/pg-keepalive.meta.js
// @downloadURL  https://raw.githubusercontent.com/xxs-ddc/st-4a-guard/main/pg-keepalive.user.js
// @noframes
// ==/UserScript==

(function runPgKeepAlive(inPage) {
    "use strict";

    const STARTED_ATTR = "data-pg-keepalive-started";
    const VERSION = "0.1.3";

    // =========================================================================
    // 1. Content-Script Bootstrap: CSP Nonce Page-World Injection + Self-Check
    // =========================================================================
    if (!inPage) {
        if (location.origin !== "https://aistudio.google.com") return;
        if (document.documentElement && document.documentElement.hasAttribute(STARTED_ATTR)) return;

        let observer = null;
        let timeoutId = null;
        let finished = false;

        function showStartupError(reason) {
            try {
                console.error("[PG-KeepAlive] 启动失败:", reason);
                if (document.getElementById("pg-keepalive-startup-error")) return;
                const notice = document.createElement("div");
                notice.id = "pg-keepalive-startup-error";
                notice.textContent = "PG-KeepAlive 注入失败（" + String(reason || "未知原因") + "），请将本脚本排在 Playground Executor 之前并刷新页面。";
                notice.style.cssText = [
                    "position:fixed",
                    "left:16px",
                    "bottom:16px",
                    "z-index:2147483647",
                    "padding:10px 14px",
                    "max-width:420px",
                    "box-sizing:border-box",
                    "border:1px solid #ef4444",
                    "border-radius:8px",
                    "background:#1f2937",
                    "color:#fecaca",
                    "font:12px/1.5 system-ui,-apple-system,sans-serif",
                    "box-shadow:0 6px 20px rgba(0,0,0,0.35)"
                ].join(";");
                (document.body || document.documentElement).appendChild(notice);
            } catch (_) {}
        }

        function finish(err) {
            if (finished) return;
            finished = true;
            if (observer) {
                try { observer.disconnect(); } catch (_) {}
                observer = null;
            }
            if (timeoutId !== null) {
                clearTimeout(timeoutId);
                timeoutId = null;
            }
            if (err) showStartupError(err.message || err);
        }

        function createTrustedScript(source) {
            if (!window.trustedTypes) return source;
            try {
                const policy = window.trustedTypes.createPolicy("pg-keepalive-bootstrap", {
                    createScript: () => source
                });
                return policy.createScript("");
            } catch (_) {
                try {
                    if (window.trustedTypes.defaultPolicy && typeof window.trustedTypes.defaultPolicy.createScript === "function") {
                        return window.trustedTypes.defaultPolicy.createScript(source);
                    }
                } catch (_) {}
                return source;
            }
        }

        function tryInject() {
            if (finished) return true;
            const root = document.documentElement;
            if (!root) return false;
            if (root.hasAttribute(STARTED_ATTR)) {
                finish(null);
                return true;
            }
            const nonceEl = document.querySelector("script[nonce]");
            const nonce = nonceEl && (nonceEl.nonce || nonceEl.getAttribute("nonce"));
            if (!nonce) return false;

            const script = document.createElement("script");
            try {
                script.nonce = nonce;
                const source = "(" + runPgKeepAlive.toString() + ")(true);";
                script.textContent = createTrustedScript(source);
                (document.head || root).appendChild(script);
                if (!root.hasAttribute(STARTED_ATTR)) {
                    throw new Error("Page-World script did not execute");
                }
                finish(null);
            } catch (err) {
                finish(err);
            } finally {
                try { script.remove(); } catch (_) {}
            }
            return true;
        }

        if (!tryInject()) {
            observer = new MutationObserver(tryInject);
            observer.observe(document, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ["nonce"]
            });
            timeoutId = setTimeout(function () {
                finish(new Error("15 秒内未检测到页面 CSP nonce"));
            }, 15000);
        }
        return;
    }

    // =========================================================================
    // 2. Page-World Runtime
    // =========================================================================
    if (document.documentElement.hasAttribute(STARTED_ATTR)) return;
    document.documentElement.setAttribute(STARTED_ATTR, VERSION);

    const W = window;
    const CFG_STORAGE_KEY = "pg_keepalive_cfg_v1";
    const TPL_STORAGE_KEY = "pg_keepalive_chunk_tpl_v2";
    const CFG_SCHEMA_VERSION = 3;
    const TOKEN_PLACEHOLDER = "__PG_KA_TOKEN__";
    const DEFAULT_THINK_TOKEN = "\u2060\u200b"; // Word Joiner + Zero-Width Space
    const MAX_BACKPRESSURE_BYTES = 512 * 1024;
    const MAX_CHUNK_CAPTURE_CHARS = 32 * 1024;
    const MAX_LEADING_BUF_CHARS = 64;
    const MAX_UP_SAMPLES = 6;
    const MAX_DOWN_SAMPLES = 20;
    const MAX_HISTORY_ITEMS = 12;
    const MAX_WS_EVENTS = 12;
    const WS_PING_IDLE_MS = 25000; // Prevents Clash/airport 60s idle WS drop while waiting for TTFT

    const BUILTIN_CHUNK_TEMPLATE = {
        chunkJson: JSON.stringify([[[[[[null, TOKEN_PLACEHOLDER, null, null, null, null, null, null, null, null, null, null, 1]], "model"]]]]),
        textIdx: 1,
        flagIdx: 12,
        partLen: 13,
        depthFromCandidates: 4,
        learnedAt: 0,
        sourceModel: "builtin-verified-4h-4n-4a",
        builtin: true,
        manual: false
    };

    const DEFAULT_CFG = {
        cfgVersion: CFG_SCHEMA_VERSION,
        enabled: true,
        heartbeatIntervalMs: 30000,
        maxHeartbeats: 45,
        aggressiveFirstChunk: false,
        wsLinkKeepAlive: true,
        thinkToken: DEFAULT_THINK_TOKEN,
        debugLog: true,
        showWidget: true
    };

    const state = {
        cfg: loadCfg(),
        template: loadTemplate(),
        executorStartedBeforeUs: document.documentElement.hasAttribute("data-pg-executor-started"),
        wrappedOk: false,
        wsConnected: false,
        wsUrl: "",
        wsCount: 0,
        sockets: new Set(),
        socketMeta: new Map(),     // ws -> { lastTrafficAt, lastSubPingAt, registered, subTierKnown, subTier, origSend }
        activeSessions: new Map(), // requestId -> stream session
        activeNonStreamCount: 0,   // tracks active non-stream requests for WS link keepalive
        lastNonStreamModel: "",
        lastNonStreamAt: 0,
        tickerMode: "idle",        // "idle" | "main" | "worker"
        stats: {
            totalStreamRequests: 0,
            totalNonStreamRequests: 0,
            totalHeartbeats: 0,
            totalWsSubPings: 0,
            lastHeartbeatAt: 0,
            lastLearnedAt: 0
        },
        history: [],               // ring buffer of recent completed/failed requests (sanitized)
        wsEvents: [],              // ring buffer of WS open/registered/close/error events with close codes
        samples: {
            down: [],
            up: []
        },
        ui: null
    };

    function logInfo() {
        if (!state.cfg.debugLog) return;
        const args = ["[PG-KeepAlive]"].concat(Array.prototype.slice.call(arguments));
        try { console.info.apply(console, args); } catch (_) {}
    }

    function logWarn() {
        const args = ["[PG-KeepAlive]"].concat(Array.prototype.slice.call(arguments));
        try { console.warn.apply(console, args); } catch (_) {}
    }

    function clampInt(val, min, max, fallback) {
        const n = Number(val);
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, Math.round(n)));
    }

    function normalizeCfg(raw) {
        const src = raw && typeof raw === "object" ? Object.assign({}, raw) : {};
        if ((src.cfgVersion || 1) < 2) {
            if (src.heartbeatIntervalMs === 45000 && src.maxHeartbeats === 30) {
                src.heartbeatIntervalMs = DEFAULT_CFG.heartbeatIntervalMs;
                src.maxHeartbeats = DEFAULT_CFG.maxHeartbeats;
            }
        }
        return {
            cfgVersion: CFG_SCHEMA_VERSION,
            enabled: src.enabled !== false,
            heartbeatIntervalMs: clampInt(src.heartbeatIntervalMs, 15000, 90000, DEFAULT_CFG.heartbeatIntervalMs),
            maxHeartbeats: clampInt(src.maxHeartbeats, 0, 200, DEFAULT_CFG.maxHeartbeats),
            aggressiveFirstChunk: src.aggressiveFirstChunk === true,
            wsLinkKeepAlive: src.wsLinkKeepAlive !== false,
            thinkToken: typeof src.thinkToken === "string" && src.thinkToken.length > 0 ? src.thinkToken : DEFAULT_THINK_TOKEN,
            debugLog: src.debugLog !== false,
            showWidget: src.showWidget !== false
        };
    }

    function loadCfg() {
        try {
            const txt = W.localStorage.getItem(CFG_STORAGE_KEY);
            if (!txt) return normalizeCfg(DEFAULT_CFG);
            const parsed = JSON.parse(txt);
            const normalized = normalizeCfg(parsed);
            if (!parsed || (parsed.cfgVersion || 1) < CFG_SCHEMA_VERSION) {
                try { W.localStorage.setItem(CFG_STORAGE_KEY, JSON.stringify(normalized)); } catch (_) {}
            }
            return normalized;
        } catch (_) {
            return normalizeCfg(DEFAULT_CFG);
        }
    }

    function saveCfg() {
        try {
            W.localStorage.setItem(CFG_STORAGE_KEY, JSON.stringify(state.cfg));
        } catch (_) {}
    }

    function renderTemplateChunk(tplObj, token) {
        if (!tplObj || typeof tplObj.chunkJson !== "string") return null;
        if (!tplObj.chunkJson.includes(TOKEN_PLACEHOLDER)) return null;
        const escaped = JSON.stringify(String(token || DEFAULT_THINK_TOKEN)).slice(1, -1);
        const rendered = tplObj.chunkJson.split(TOKEN_PLACEHOLDER).join(escaped);
        try {
            const parsed = JSON.parse(rendered);
            if (!Array.isArray(parsed)) return null;
            return rendered;
        } catch (_) {
            return null;
        }
    }

    function loadTemplate() {
        try {
            const txt = W.localStorage.getItem(TPL_STORAGE_KEY);
            if (txt) {
                const parsed = JSON.parse(txt);
                if (parsed && renderTemplateChunk(parsed, DEFAULT_THINK_TOKEN)) {
                    return parsed;
                }
            }
        } catch (_) {}
        return Object.assign({}, BUILTIN_CHUNK_TEMPLATE);
    }

    function saveTemplate(tplObj) {
        state.template = tplObj || Object.assign({}, BUILTIN_CHUNK_TEMPLATE);
        state.stats.lastLearnedAt = Date.now();
        try {
            if (tplObj) {
                W.localStorage.setItem(TPL_STORAGE_KEY, JSON.stringify(tplObj));
            } else {
                W.localStorage.removeItem(TPL_STORAGE_KEY);
            }
        } catch (_) {}
        updateUi();
    }

    function pushBounded(arr, item, maxLen) {
        arr.push(item);
        if (arr.length > maxLen) arr.shift();
    }

    // Privacy-safe JSON string scrubber: replaces string literals >= 8 chars (except "model" & v1_ trace prefix) with "<STR:len>"
    function redactChunkText(raw) {
        if (typeof raw !== "string" || !raw) return "";
        let out = "";
        let inStr = false;
        let esc = false;
        let strBuf = "";
        for (let i = 0; i < raw.length; i++) {
            const ch = raw.charAt(i);
            if (!inStr) {
                if (ch === "\"") {
                    inStr = true;
                    esc = false;
                    strBuf = "";
                } else {
                    out += ch;
                }
            } else {
                if (esc) {
                    strBuf += ch;
                    esc = false;
                } else if (ch === "\\") {
                    strBuf += ch;
                    esc = true;
                } else if (ch === "\"") {
                    inStr = false;
                    if (strBuf.length < 8 || strBuf === "model") {
                        out += "\"" + strBuf + "\"";
                    } else if (strBuf.indexOf("v1_") === 0) {
                        out += "\"v1_<TRACE:" + strBuf.length + ">\"";
                    } else {
                        out += "\"<STR:" + strBuf.length + ">\"";
                    }
                } else {
                    strBuf += ch;
                }
            }
        }
        if (inStr) {
            out += "\"<UNCLOSED_STR:" + strBuf.length + ">";
        }
        return out;
    }

    // =========================================================================
    // 3. Shared Anti-Throttling Ticker (Web Worker + WS Link KeepAlive)
    // =========================================================================
    const ticker = (function createSharedTicker() {
        let running = false;
        let mainTimer = null;
        let worker = null;
        let workerUrl = "";
        let workerVerified = false;
        let workerDisabled = false;
        let workerWatchdog = null;

        function hasActiveWork() {
            return state.activeSessions.size > 0 || state.activeNonStreamCount > 0;
        }

        function runAllTicksSync() {
            if (!hasActiveWork()) {
                stop();
                return;
            }
            const now = Date.now();
            if ( typeof document !== "undefined" && document.hidden ) {
                state.activeSessions.forEach(function (s) { s.wasHidden = true; });
            }
            state.activeSessions.forEach(function (session) {
                onHeartbeatTickSync(session);
            });
            // WS link keepalive: if an active request (e.g. 4A waiting >25s for first chunk, or non-stream)
            // leaves the WebSocket completely silent, send gg.txt's idempotent `{type:"subscription"}` frame
            // so Clash / airport proxies with 60s WS idle timeout don't drop the socket (`ws_close 1006`).
            if (state.cfg.enabled && state.cfg.wsLinkKeepAlive) {
                state.socketMeta.forEach(function (meta, ws) {
                    if (!ws || ws.readyState !== 1 || !meta.registered || !meta.subTierKnown) return;
                    if (now - meta.lastTrafficAt < WS_PING_IDLE_MS) return;
                    if (now - meta.lastSubPingAt < WS_PING_IDLE_MS) return;
                    if (ws.bufferedAmount > MAX_BACKPRESSURE_BYTES) return;
                    try {
                        meta.origSend.call(ws, JSON.stringify({
                            type: "subscription",
                            subscriptionTier: meta.subTier
                        }));
                        meta.lastTrafficAt = now;
                        meta.lastSubPingAt = now;
                        state.stats.totalWsSubPings += 1;
                    } catch (_) {}
                });
            }
        }

        function stopMainTimer() {
            if (mainTimer !== null) {
                W.clearInterval(mainTimer);
                mainTimer = null;
            }
        }

        function startMainTimer() {
            if (mainTimer !== null) return;
            mainTimer = W.setInterval(runAllTicksSync, 1000);
            state.tickerMode = "main";
        }

        function destroyWorker() {
            if (workerWatchdog !== null) {
                W.clearTimeout(workerWatchdog);
                workerWatchdog = null;
            }
            if (worker) {
                try { worker.terminate(); } catch (_) {}
                worker = null;
            }
            if (workerUrl) {
                try { URL.revokeObjectURL(workerUrl); } catch (_) {}
                workerUrl = "";
            }
            workerVerified = false;
        }

        function tryStartWorker() {
            if (workerDisabled || worker || typeof W.Worker !== "function" || typeof W.Blob !== "function" || typeof W.URL === "undefined") {
                return;
            }
            try {
                const src = "setInterval(function(){postMessage(1);},1000);";
                const blob = new W.Blob([src], { type: "application/javascript" });
                workerUrl = W.URL.createObjectURL(blob);
                let targetUrl = workerUrl;
                if (W.trustedTypes) {
                    try {
                        const pol = W.trustedTypes.createPolicy("pg-keepalive-worker", {
                            createScriptURL: (u) => u
                        });
                        targetUrl = pol.createScriptURL(workerUrl);
                    } catch (_) {
                        workerDisabled = true;
                        destroyWorker();
                        return;
                    }
                }
                const w = new W.Worker(targetUrl);
                worker = w;
                w.onmessage = function () {
                    if (worker !== w || !running) return;
                    if (!workerVerified) {
                        workerVerified = true;
                        if (workerWatchdog !== null) {
                            W.clearTimeout(workerWatchdog);
                            workerWatchdog = null;
                        }
                        stopMainTimer();
                        state.tickerMode = "worker";
                        logInfo("已启用独立 Web Worker 计时器（完全免疫后台标签页降频）");
                        updateUi();
                    }
                    runAllTicksSync();
                };
                w.onerror = function () {
                    workerDisabled = true;
                    destroyWorker();
                    if (running) {
                        startMainTimer();
                        updateUi();
                    }
                };
                workerWatchdog = W.setTimeout(function () {
                    if (!workerVerified) {
                        workerDisabled = true;
                        destroyWorker();
                        if (running) {
                            startMainTimer();
                            updateUi();
                        }
                    }
                }, 2500);
            } catch (_) {
                workerDisabled = true;
                destroyWorker();
            }
        }

        function start() {
            if (running) return;
            running = true;
            startMainTimer();
            tryStartWorker();
            updateUi();
        }

        function stop() {
            if (!running) return;
            running = false;
            stopMainTimer();
            destroyWorker();
            state.tickerMode = "idle";
            updateUi();
        }

        function ensureRunning() {
            if (hasActiveWork()) {
                start();
            } else {
                stop();
            }
        }

        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
            document.addEventListener("visibilitychange", function () {
                if (document.hidden) {
                    state.activeSessions.forEach(function (s) { s.wasHidden = true; });
                } else if (hasActiveWork()) {
                    runAllTicksSync();
                }
            });
        }

        return {
            ensureRunning: ensureRunning,
            runNow: runAllTicksSync,
            stop: stop
        };
    })();

    // =========================================================================
    // 4. Auto-Learning MakerSuiteService Thought Chunk Template (at depth === 2)
    // =========================================================================
    function isPrimitive(v) {
        return v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean";
    }

    function inspectThoughtPart(part) {
        if (!Array.isArray(part) || part.length < 3 || part.length > 32) return null;
        for (let i = 0; i < part.length; i++) {
            if (!isPrimitive(part[i])) return null;
        }
        let textIdx = -1;
        if (typeof part[1] === "string" && part[1].length > 0 && part[0] === null) {
            textIdx = 1;
        } else if (typeof part[0] === "string" && part[0].length > 0 && (part[1] === null || part[1] === undefined)) {
            textIdx = 0;
        } else {
            return null;
        }
        let flagIdx = -1;
        for (let i = 2; i < part.length; i++) {
            const v = part[i];
            if (v === 1 || v === true) {
                flagIdx = i;
            } else if (v !== null && v !== 0 && v !== false && typeof v !== "string") {
                return null;
            }
        }
        if (flagIdx === -1) return null;
        return { textIdx: textIdx, flagIdx: flagIdx };
    }

    function findThoughtPartPath(node, maxDepth) {
        if (!Array.isArray(node) || maxDepth <= 0) return null;
        const hit = inspectThoughtPart(node);
        if (hit) {
            return { path: [], part: node, textIdx: hit.textIdx, flagIdx: hit.flagIdx };
        }
        for (let i = 0; i < node.length; i++) {
            if (!Array.isArray(node[i])) continue;
            const sub = findThoughtPartPath(node[i], maxDepth - 1);
            if (sub) {
                return {
                    path: [i].concat(sub.path),
                    part: sub.part,
                    textIdx: sub.textIdx,
                    flagIdx: sub.flagIdx
                };
            }
        }
        return null;
    }

    function buildCleanAncestorChain(node, path, cleanLeaf) {
        if (path.length === 0) return cleanLeaf;
        const targetIdx = path[0];
        const childClean = buildCleanAncestorChain(node[targetIdx], path.slice(1), cleanLeaf);
        const out = [];
        let maxIdx = targetIdx;
        for (let i = 0; i < node.length; i++) {
            if (node[i] === "model" && i > maxIdx) maxIdx = i;
        }
        for (let i = 0; i <= maxIdx; i++) {
            if (i === targetIdx) {
                out.push(childClean);
            } else if (node[i] === "model") {
                out.push("model");
            } else {
                out.push(null);
            }
        }
        return out;
    }

    function extractThoughtTemplateFromChunk(chunk, sourceModel) {
        if (!Array.isArray(chunk) || !Array.isArray(chunk[0])) return null;
        const found = findThoughtPartPath(chunk[0], 6);
        if (!found) return null;
        const cleanPart = found.part.map(function (v, idx) {
            if (idx === found.textIdx) return TOKEN_PLACEHOLDER;
            if (typeof v === "string") return null;
            return v;
        });
        const cleanCandidates = buildCleanAncestorChain(chunk[0], found.path, cleanPart);
        const templateChunk = [cleanCandidates];
        const chunkJson = JSON.stringify(templateChunk);
        const tplObj = {
            chunkJson: chunkJson,
            textIdx: found.textIdx,
            flagIdx: found.flagIdx,
            partLen: cleanPart.length,
            depthFromCandidates: found.path.length,
            learnedAt: Date.now(),
            sourceModel: String(sourceModel || ""),
            builtin: false,
            manual: false
        };
        if (renderTemplateChunk(tplObj, state.cfg.thinkToken)) {
            return tplObj;
        }
        return null;
    }

    function onCompleteStreamChunk(session, chunkStr) {
        if (state.template && state.template.manual) return;
        if (session.learnedTemplateThisSession) return;
        let parsed;
        try {
            parsed = JSON.parse(chunkStr);
        } catch (_) {
            return;
        }
        const tpl = extractThoughtTemplateFromChunk(parsed, session.model);
        if (!tpl) return;
        session.learnedTemplateThisSession = true;
        const changed = !state.template || state.template.builtin || state.template.chunkJson !== tpl.chunkJson;
        if (changed) {
            saveTemplate(tpl);
            logInfo(
                "已从真实流自动确认 thought 模板 (model=" + (tpl.sourceModel || "?") +
                ", textIdx=" + tpl.textIdx + ", flagIdx=" + tpl.flagIdx +
                ", partLen=" + tpl.partLen + "):",
                tpl.chunkJson
            );
        }
    }

    // =========================================================================
    // 5. Synchronous Incremental JSON Lexical State Machine
    // =========================================================================
    function advanceLexicalState(session, text) {
        if (!text || session.closed || session.nonArrayResponse) return;
        const needCapture = !(state.template && state.template.manual) && !session.learnedTemplateThisSession;

        for (let i = 0; i < text.length; i++) {
            const ch = text.charAt(i);

            if (!session.seenRootOpen) {
                if (ch === "[") {
                    session.seenRootOpen = true;
                    session.depth = 1;
                    session.hasBatch = false;
                    session.hasBatchTrailingComma = false;
                } else if (ch === "{") {
                    session.nonArrayResponse = true;
                    session.closed = true;
                    return;
                }
                continue;
            }

            if (session.closed) return;

            if (session.inString) {
                if (session.captureChunk) {
                    if (session.chunkBuf.length < MAX_CHUNK_CAPTURE_CHARS) {
                        session.chunkBuf += ch;
                    } else {
                        session.captureChunk = false;
                        session.chunkOverflow = true;
                        session.chunkBuf = "";
                    }
                }
                if (session.escaped) {
                    session.escaped = false;
                } else if (ch === "\\") {
                    session.escaped = true;
                } else if (ch === "\"") {
                    session.inString = false;
                }
                continue;
            }

            if (ch === "\"") {
                session.inString = true;
                session.escaped = false;
                if (session.depth === 2) {
                    session.hasChunk = true;
                    session.hasChunkTrailingComma = false;
                } else if (session.depth === 1) {
                    session.hasBatch = true;
                    session.hasBatchTrailingComma = false;
                } else if (session.captureChunk) {
                    if (session.chunkBuf.length < MAX_CHUNK_CAPTURE_CHARS) {
                        session.chunkBuf += ch;
                    } else {
                        session.captureChunk = false;
                        session.chunkOverflow = true;
                        session.chunkBuf = "";
                    }
                }
                continue;
            }

            if (ch === "[" || ch === "{") {
                if (session.depth === 1) {
                    session.seenBatchOpen = true;
                    session.hasBatchTrailingComma = false;
                    session.hasChunk = false;
                    session.hasChunkTrailingComma = false;
                } else if (session.depth === 2) {
                    session.hasChunkTrailingComma = false;
                    if (needCapture) {
                        session.captureChunk = true;
                        session.chunkOverflow = false;
                        session.chunkBuf = ch;
                    } else {
                        session.captureChunk = false;
                        session.chunkBuf = "";
                    }
                } else if (session.captureChunk) {
                    if (session.chunkBuf.length < MAX_CHUNK_CAPTURE_CHARS) {
                        session.chunkBuf += ch;
                    } else {
                        session.captureChunk = false;
                        session.chunkOverflow = true;
                        session.chunkBuf = "";
                    }
                }
                session.depth += 1;
                continue;
            }

            if (ch === "]" || ch === "}") {
                if (session.depth === 1) {
                    session.depth = 0;
                    session.closed = true;
                    session.captureChunk = false;
                    session.chunkBuf = "";
                    return;
                }
                session.depth -= 1;
                if (session.depth === 1) {
                    session.hasBatch = true;
                    session.hasBatchTrailingComma = false;
                    session.captureChunk = false;
                    session.chunkBuf = "";
                } else if (session.depth === 2) {
                    session.hasChunk = true;
                    session.hasChunkTrailingComma = false;
                    if (session.captureChunk) {
                        if (session.chunkBuf.length < MAX_CHUNK_CAPTURE_CHARS) {
                            session.chunkBuf += ch;
                        } else {
                            session.chunkOverflow = true;
                        }
                        const finishedChunk = session.chunkOverflow ? "" : session.chunkBuf;
                        session.captureChunk = false;
                        session.chunkBuf = "";
                        if (finishedChunk) {
                            onCompleteStreamChunk(session, finishedChunk);
                        }
                    }
                } else if (session.captureChunk) {
                    if (session.chunkBuf.length < MAX_CHUNK_CAPTURE_CHARS) {
                        session.chunkBuf += ch;
                    } else {
                        session.captureChunk = false;
                        session.chunkOverflow = true;
                        session.chunkBuf = "";
                    }
                }
                continue;
            }

            if (session.depth === 2) {
                if (ch === ",") {
                    session.hasChunkTrailingComma = true;
                } else if (ch !== " " && ch !== "\n" && ch !== "\r" && ch !== "\t") {
                    session.hasChunk = true;
                    session.hasChunkTrailingComma = false;
                }
            } else if (session.depth === 1) {
                if (ch === ",") {
                    session.hasBatchTrailingComma = true;
                } else if (ch !== " " && ch !== "\n" && ch !== "\r" && ch !== "\t") {
                    session.hasBatch = true;
                    session.hasBatchTrailingComma = false;
                }
            } else if (session.captureChunk) {
                if (session.chunkBuf.length < MAX_CHUNK_CAPTURE_CHARS) {
                    session.chunkBuf += ch;
                } else {
                    session.captureChunk = false;
                    session.chunkOverflow = true;
                    session.chunkBuf = "";
                }
            }
        }
    }

    function processRealChunkSync(session, chunkBody) {
        const now = Date.now();
        if (!session.hasRealChunk) {
            session.firstChunkAt = now;
        }
        session.hasRealChunk = true;
        session.realChunks += 1;
        session.realBytes += chunkBody.length;
        session.lastChunkAt = now;
        session.warnedMidChunk = false;

        if (!session.awaitingRealPrefix) {
            advanceLexicalState(session, chunkBody);
            return { forward: true, outBody: chunkBody };
        }

        let buf = session.leadingBuf + chunkBody;
        session.leadingBuf = "";

        if (session.syntheticOpened) {
            const trimmed = buf.replace(/^\s+/, "");
            if (!trimmed) {
                if (buf.length < MAX_LEADING_BUF_CHARS) {
                    session.leadingBuf = buf;
                    return { forward: false, outBody: "" };
                }
                session.awaitingRealPrefix = false;
                session.syntheticOpened = false;
                advanceLexicalState(session, buf);
                return { forward: true, outBody: buf };
            }
            if (")]}\'".startsWith(trimmed) && trimmed.length < 4) {
                session.leadingBuf = buf;
                return { forward: false, outBody: "" };
            }
            let afterGuard = trimmed;
            if (trimmed.startsWith(")]}\'")) {
                afterGuard = trimmed.slice(4).replace(/^\s+/, "");
                if (!afterGuard) {
                    session.leadingBuf = buf;
                    return { forward: false, outBody: "" };
                }
            }
            if (afterGuard.charAt(0) === "[") {
                const afterFirst = afterGuard.slice(1).replace(/^\s+/, "");
                if (!afterFirst) {
                    session.leadingBuf = afterGuard;
                    return { forward: false, outBody: "" };
                }
                if (afterFirst.charAt(0) === "[") {
                    session.syntheticOpened = false;
                    session.awaitingRealAfterOpen = true;
                    buf = afterFirst.slice(1);
                } else {
                    session.syntheticOpened = false;
                    session.awaitingRealPrefix = false;
                    session.awaitingRealAfterOpen = false;
                    session.nonArrayResponse = true;
                    session.closed = true;
                    return { forward: true, outBody: buf };
                }
            } else {
                session.syntheticOpened = false;
                session.awaitingRealPrefix = false;
                session.awaitingRealAfterOpen = false;
                session.nonArrayResponse = true;
                session.closed = true;
                return { forward: true, outBody: buf };
            }
        }

        if (session.awaitingRealAfterOpen) {
            const afterWs = buf.replace(/^\s+/, "");
            if (!afterWs) {
                if (buf.length < MAX_LEADING_BUF_CHARS) {
                    session.leadingBuf = buf;
                    return { forward: false, outBody: "" };
                }
                session.awaitingRealPrefix = false;
                session.awaitingRealAfterOpen = false;
                return { forward: true, outBody: buf };
            }
            session.awaitingRealPrefix = false;
            session.awaitingRealAfterOpen = false;
            const firstCh = afterWs.charAt(0);
            const outBody = (firstCh === "]" || firstCh === ",") ? buf : ("," + buf);
            advanceLexicalState(session, outBody);
            return { forward: true, outBody: outBody };
        }

        session.awaitingRealPrefix = false;
        advanceLexicalState(session, buf);
        return { forward: true, outBody: buf };
    }

    // =========================================================================
    // 6. Session Lifecycle, Blackbox History & Synchronous Heartbeat Injection
    // =========================================================================
    function createSession(requestId, model, ws, origSend) {
        const now = Date.now();
        return {
            requestId: requestId,
            model: model,
            ws: ws,
            origSend: origSend,
            startedAt: now,
            firstChunkAt: 0,
            lastChunkAt: now,
            hasRealChunk: false,
            realChunks: 0,
            realBytes: 0,
            seenRootOpen: false,
            seenBatchOpen: false,
            syntheticOpened: false,
            awaitingRealPrefix: false,
            awaitingRealAfterOpen: false,
            leadingBuf: "",
            nonArrayResponse: false,
            inString: false,
            escaped: false,
            depth: 0,
            hasBatch: false,
            hasBatchTrailingComma: false,
            hasChunk: false,
            hasChunkTrailingComma: false,
            closed: false,
            captureChunk: false,
            chunkOverflow: false,
            chunkBuf: "",
            learnedTemplateThisSession: false,
            injectedCount: 0,
            hbAtSec: [],
            skipReasons: {},
            wasHidden: typeof document !== "undefined" ? Boolean(document.hidden) : false,
            fuseTripped: false,
            warnedNoTemplate: false,
            warnedMidChunk: false
        };
    }

    function noteSkip(session, reasonKey) {
        session.skipReasons[reasonKey] = (session.skipReasons[reasonKey] || 0) + 1;
    }

    function destroySession(socketSessions, requestId, reason, extraInfo) {
        const session = socketSessions.get(requestId);
        if (!session) return;
        socketSessions.delete(requestId);
        state.activeSessions.delete(requestId);

        const now = Date.now();
        const durSec = Number(((now - session.startedAt) / 1000).toFixed(1));
        const firstSec = session.firstChunkAt ? Number(((session.firstChunkAt - session.startedAt) / 1000).toFixed(1)) : null;

        pushBounded(state.history, {
            id: requestId.slice(0, 12),
            stream: true,
            model: session.model,
            startedAtIso: new Date(session.startedAt).toISOString(),
            durationSec: durSec,
            firstChunkSec: firstSec,
            realChunks: session.realChunks,
            realBytes: session.realBytes,
            injectedCount: session.injectedCount,
            hbAtSec: session.hbAtSec.slice(0, 20),
            skipReasons: Object.assign({}, session.skipReasons),
            endReason: reason,
            detail: extraInfo || null,
            finalDepth: session.depth,
            wasHidden: session.wasHidden,
            tickerMode: state.tickerMode
        }, MAX_HISTORY_ITEMS);

        if (session.injectedCount > 0 || reason !== "stream_end") {
            logInfo(
                "结束会话 " + requestId.slice(0, 12) +
                " (" + reason + (extraInfo && extraInfo.code ? ":" + extraInfo.code : "") +
                "), 耗时 " + durSec + "s, 真实块 " + session.realChunks +
                ", 注入心跳 " + session.injectedCount + " 次"
            );
        }
        ticker.ensureRunning();
        updateUi();
    }

    function clearSocketSessions(socketSessions, nonStreamMap, reason, closeDetail) {
        const ids = Array.from(socketSessions.keys());
        for (let i = 0; i < ids.length; i++) {
            destroySession(socketSessions, ids[i], reason, closeDetail);
        }
        if (nonStreamMap && nonStreamMap.size > 0) {
            const now = Date.now();
            nonStreamMap.forEach(function (ns, rid) {
                state.activeNonStreamCount = Math.max(0, state.activeNonStreamCount - 1);
                pushBounded(state.history, {
                    id: rid.slice(0, 12),
                    stream: false,
                    model: ns.model,
                    startedAtIso: new Date(ns.startedAt).toISOString(),
                    durationSec: Number(((now - ns.startedAt) / 1000).toFixed(1)),
                    endReason: reason,
                    detail: closeDetail || null,
                    note: "非流式请求(心跳无法注入)"
                }, MAX_HISTORY_ITEMS);
            });
            nonStreamMap.clear();
            ticker.ensureRunning();
            updateUi();
        }
    }

    function onHeartbeatTickSync(session) {
        if (!state.cfg.enabled) return;
        if (session.closed || session.nonArrayResponse || session.fuseTripped) return;
        if (!session.ws || session.ws.readyState !== 1) return;

        if (state.cfg.maxHeartbeats > 0 && session.injectedCount >= state.cfg.maxHeartbeats) {
            session.fuseTripped = true;
            noteSkip(session, "fuse_capped");
            logWarn(
                "会话 " + session.requestId.slice(0, 12) +
                " 已达单轮最大心跳熔断上限 (" + state.cfg.maxHeartbeats + " 次)，停止继续注入"
            );
            updateUi();
            return;
        }

        const idleMs = Date.now() - session.lastChunkAt;
        if (idleMs < state.cfg.heartbeatIntervalMs) return;

        if (session.ws.bufferedAmount > MAX_BACKPRESSURE_BYTES) {
            noteSkip(session, "backpressure");
            logWarn("WebSocket 发送缓冲拥塞 (" + session.ws.bufferedAmount + " B)，跳过本拍心跳");
            return;
        }

        const hbChunk = renderTemplateChunk(state.template, state.cfg.thinkToken);
        if (!hbChunk) {
            noteSkip(session, "no_template");
            if (!session.warnedNoTemplate) {
                session.warnedNoTemplate = true;
                logWarn("心跳模板不可用，跳过本次注入");
                updateUi();
            }
            return;
        }

        let injectBody = "";
        let modeTag = "";

        if (session.seenBatchOpen && session.hasChunk && !session.inString && session.depth === 2) {
            injectBody = session.hasChunkTrailingComma ? (hbChunk + ",") : ("," + hbChunk);
            modeTag = "conservative-d2";
        } else if (session.seenRootOpen && session.hasBatch && !session.inString && session.depth === 1) {
            const hbBatch = "[" + hbChunk + "]";
            injectBody = session.hasBatchTrailingComma ? (hbBatch + ",") : ("," + hbBatch);
            modeTag = "conservative-d1";
        } else if (
            state.cfg.aggressiveFirstChunk &&
            !session.hasChunk &&
            !session.hasBatch &&
            !session.inString &&
            (session.depth === 0 || session.depth === 2)
        ) {
            if (!session.seenRootOpen) {
                injectBody = "[[" + hbChunk;
                session.seenRootOpen = true;
                session.seenBatchOpen = true;
                session.syntheticOpened = true;
                session.awaitingRealPrefix = true;
                session.awaitingRealAfterOpen = false;
                session.depth = 2;
                session.hasChunk = true;
                session.hasChunkTrailingComma = false;
                modeTag = "aggressive-open";
            } else {
                injectBody = hbChunk;
                session.awaitingRealPrefix = true;
                session.awaitingRealAfterOpen = true;
                session.hasChunk = true;
                session.hasChunkTrailingComma = false;
                modeTag = "aggressive-after-open";
            }
        } else {
            if (!session.hasRealChunk) {
                noteSkip(session, "waiting_first_chunk_conservative");
            } else {
                noteSkip(session, "mid_chunk_d" + session.depth + (session.inString ? "_str" : ""));
            }
            if (!session.warnedMidChunk) {
                session.warnedMidChunk = true;
                logWarn(
                    "会话 " + session.requestId.slice(0, 12) +
                    (session.hasRealChunk
                        ? (" 当前不在安全边界 (depth=" + session.depth + ", inString=" + session.inString + ")，安全跳过心跳")
                        : " 已超阈值但 Google 尚未返回首包（保守档不伪造首包；若 4A 无思考直出工具需保活可开启激进档）")
                );
            }
            return;
        }

        try {
            const wireMsg = JSON.stringify({
                type: "stream-chunk",
                requestId: session.requestId,
                chunkBody: injectBody
            });
            session.origSend.call(session.ws, wireMsg);
            const now = Date.now();
            session.lastChunkAt = now;
            session.injectedCount += 1;
            session.hbAtSec.push(Number(((now - session.startedAt) / 1000).toFixed(1)));
            const meta = state.socketMeta.get(session.ws);
            if (meta) meta.lastTrafficAt = now;
            state.stats.totalHeartbeats += 1;
            state.stats.lastHeartbeatAt = now;
            logInfo(
                "已注入第 " + session.injectedCount + "/" +
                (state.cfg.maxHeartbeats || "∞") + " 拍心跳 [" + modeTag + "/" + state.tickerMode + "] -> " +
                session.requestId.slice(0, 12) +
                " (静默 " + (idleMs / 1000).toFixed(1) + "s)"
            );
            updateUi();
        } catch (err) {
            noteSkip(session, "send_exception");
            logWarn("发送心跳失败:", err);
        }
    }

    // =========================================================================
    // 7. Bidirectional WebSocket Proxy (Target: /api/playground/ws only)
    // =========================================================================
    function isTargetWsUrl(urlStr) {
        return String(urlStr || "").includes("/api/playground/ws");
    }

    function attachProxyToSocket(ws, urlStr) {
        const socketSessions = new Map();
        const nonStreamSessions = new Map();
        const origSend = ws.send;
        const wsSeq = ++state.wsCount;
        state.wsUrl = urlStr;
        state.sockets.add(ws);

        const meta = {
            seq: wsSeq,
            openedAt: Date.now(),
            lastTrafficAt: Date.now(),
            lastSubPingAt: 0,
            registered: false,
            subTierKnown: false,
            subTier: null,
            origSend: origSend
        };
        state.socketMeta.set(ws, meta);

        pushBounded(state.wsEvents, {
            seq: wsSeq,
            tIso: new Date().toISOString(),
            event: "connect",
            hidden: typeof document !== "undefined" ? Boolean(document.hidden) : false
        }, MAX_WS_EVENTS);
        logInfo("已拦截目标 WebSocket 连接 (#" + wsSeq + "):", urlStr);

        ws.addEventListener("open", function () {
            meta.lastTrafficAt = Date.now();
            pushBounded(state.wsEvents, {
                seq: wsSeq,
                tIso: new Date().toISOString(),
                event: "open"
            }, MAX_WS_EVENTS);
        });

        ws.addEventListener("message", function (ev) {
            meta.lastTrafficAt = Date.now();
            let msg;
            try {
                if (typeof ev.data !== "string") return;
                msg = JSON.parse(ev.data);
            } catch (_) {
                return;
            }
            if (!msg || typeof msg !== "object") return;

            if (msg.type === "registered") {
                meta.registered = true;
                state.wsConnected = true;
                pushBounded(state.wsEvents, {
                    seq: wsSeq,
                    tIso: new Date().toISOString(),
                    event: "registered"
                }, MAX_WS_EVENTS);
                updateUi();
                return;
            }

            if (msg.type === "request") {
                const rid = String(msg.requestId || "").trim();
                const isStream = msg.stream === true;
                const model = String(msg.model || "");
                pushBounded(state.samples.down, {
                    tIso: new Date().toISOString(),
                    type: "request",
                    requestId: rid.slice(0, 12),
                    stream: isStream,
                    model: model
                }, MAX_DOWN_SAMPLES);
                if (!rid) return;

                if (!isStream) {
                    state.stats.totalNonStreamRequests += 1;
                    state.lastNonStreamModel = model;
                    state.lastNonStreamAt = Date.now();
                    if (!nonStreamSessions.has(rid)) {
                        state.activeNonStreamCount += 1;
                    }
                    nonStreamSessions.set(rid, { requestId: rid, model: model, startedAt: Date.now() });
                    logWarn(
                        "收到非流式请求 (model=" + model + ", id=" + rid.slice(0, 12) +
                        ")！非流式无法注入流心跳，若超过 125s 仍会被网关掐断。请在酒馆去掉『假流式-/抗截断-』模型前缀并开启流式传输！"
                    );
                    ticker.ensureRunning();
                    updateUi();
                    return;
                }

                destroySession(socketSessions, rid, "replaced");
                const session = createSession(rid, model, ws, origSend);
                socketSessions.set(rid, session);
                state.activeSessions.set(rid, session);
                state.stats.totalStreamRequests += 1;
                state.samples.up = [];
                ticker.ensureRunning();
                updateUi();
                return;
            }

            if (msg.type === "cancel") {
                const rid = String(msg.requestId || "").trim();
                pushBounded(state.samples.down, {
                    tIso: new Date().toISOString(),
                    type: "cancel",
                    requestId: rid.slice(0, 12)
                }, MAX_DOWN_SAMPLES);
                if (rid) {
                    if (nonStreamSessions.has(rid)) {
                        const ns = nonStreamSessions.get(rid);
                        nonStreamSessions.delete(rid);
                        state.activeNonStreamCount = Math.max(0, state.activeNonStreamCount - 1);
                        pushBounded(state.history, {
                            id: rid.slice(0, 12),
                            stream: false,
                            model: ns.model,
                            startedAtIso: new Date(ns.startedAt).toISOString(),
                            durationSec: Number(((Date.now() - ns.startedAt) / 1000).toFixed(1)),
                            endReason: "server_cancel",
                            note: "非流式请求被服务端取消(通常为125s超时)"
                        }, MAX_HISTORY_ITEMS);
                        ticker.ensureRunning();
                        updateUi();
                    }
                    destroySession(socketSessions, rid, "server_cancel");
                }
            }
        });

        ws.addEventListener("close", function (ev) {
            state.sockets.delete(ws);
            state.socketMeta.delete(ws);
            if (state.sockets.size === 0) state.wsConnected = false;
            const closeDetail = {
                code: ev && typeof ev.code === "number" ? ev.code : 0,
                reason: ev && ev.reason ? String(ev.reason).slice(0, 120) : "",
                wasClean: Boolean(ev && ev.wasClean),
                hidden: typeof document !== "undefined" ? Boolean(document.hidden) : false
            };
            pushBounded(state.wsEvents, Object.assign({
                seq: wsSeq,
                tIso: new Date().toISOString(),
                event: "close"
            }, closeDetail), MAX_WS_EVENTS);
            clearSocketSessions(socketSessions, nonStreamSessions, "ws_close", closeDetail);
        });

        ws.addEventListener("error", function () {
            pushBounded(state.wsEvents, {
                seq: wsSeq,
                tIso: new Date().toISOString(),
                event: "error",
                hidden: typeof document !== "undefined" ? Boolean(document.hidden) : false
            }, MAX_WS_EVENTS);
        });

        ws.send = function (data) {
            meta.lastTrafficAt = Date.now();
            if (typeof data !== "string") {
                return origSend.apply(this, arguments);
            }

            // Capture subscriptionTier from register/subscription frames for WS link keepalive
            if (data.indexOf("\"subscriptionTier\"") !== -1 && data.indexOf("\"requestId\"") === -1) {
                try {
                    const regObj = JSON.parse(data);
                    if (regObj && (regObj.type === "register" || regObj.type === "subscription") && "subscriptionTier" in regObj) {
                        meta.subTierKnown = true;
                        meta.subTier = regObj.subscriptionTier;
                    }
                } catch (_) {}
                return origSend.apply(this, arguments);
            }

            if (data.indexOf("\"requestId\"") === -1) {
                return origSend.apply(this, arguments);
            }

            let obj;
            try {
                obj = JSON.parse(data);
            } catch (_) {
                return origSend.apply(this, arguments);
            }

            const rid = obj && obj.requestId ? String(obj.requestId).trim() : "";
            if (!rid) {
                return origSend.apply(this, arguments);
            }

            // Finish tracking for non-stream requests
            if (nonStreamSessions.has(rid) && (obj.type === "response" || obj.type === "error")) {
                const ns = nonStreamSessions.get(rid);
                nonStreamSessions.delete(rid);
                state.activeNonStreamCount = Math.max(0, state.activeNonStreamCount - 1);
                pushBounded(state.history, {
                    id: rid.slice(0, 12),
                    stream: false,
                    model: ns.model,
                    startedAtIso: new Date(ns.startedAt).toISOString(),
                    durationSec: Number(((Date.now() - ns.startedAt) / 1000).toFixed(1)),
                    endReason: obj.type,
                    detail: obj.type === "error" ? {
                        status: obj.status,
                        code: obj.error && obj.error.code,
                        msg: obj.error && String(obj.error.message || "").slice(0, 160)
                    } : { status: obj.status },
                    note: "非流式请求"
                }, MAX_HISTORY_ITEMS);
                ticker.ensureRunning();
                updateUi();
                return origSend.call(this, data);
            }

            const session = socketSessions.get(rid);
            if (!session) {
                return origSend.apply(this, arguments);
            }

            if (obj.type === "stream-chunk") {
                const rawBody = typeof obj.chunkBody === "string" ? obj.chunkBody : "";
                const res = processRealChunkSync(session, rawBody);

                if (state.samples.up.length < MAX_UP_SAMPLES) {
                    state.samples.up.push({
                        tIso: new Date().toISOString(),
                        requestId: rid.slice(0, 12),
                        keys: Object.keys(obj),
                        len: rawBody.length,
                        skeletonPreview: redactChunkText(rawBody.slice(0, 500)),
                        skeletonTail: redactChunkText(rawBody.length > 140 ? rawBody.slice(-140) : rawBody),
                        lexAfter: {
                            seenRootOpen: session.seenRootOpen,
                            seenBatchOpen: session.seenBatchOpen,
                            depth: session.depth,
                            inString: session.inString,
                            hasChunk: session.hasChunk,
                            hasChunkTrailingComma: session.hasChunkTrailingComma,
                            closed: session.closed
                        }
                    });
                }

                if (!res.forward) return;
                if (res.outBody === rawBody) {
                    return origSend.call(this, data);
                }
                obj.chunkBody = res.outBody;
                return origSend.call(this, JSON.stringify(obj));
            }

            if (obj.type === "stream-end") {
                if (session.leadingBuf) {
                    try {
                        origSend.call(this, JSON.stringify({
                            type: "stream-chunk",
                            requestId: rid,
                            chunkBody: session.leadingBuf
                        }));
                    } catch (_) {}
                    session.leadingBuf = "";
                }
                if ((session.syntheticOpened || session.awaitingRealAfterOpen) && !session.closed) {
                    try {
                        origSend.call(this, JSON.stringify({
                            type: "stream-chunk",
                            requestId: rid,
                            chunkBody: "]]"
                        }));
                    } catch (_) {}
                    session.closed = true;
                }
                destroySession(socketSessions, rid, "stream_end", { status: obj.status });
                return origSend.call(this, data);
            }

            if (obj.type === "stream-error" || obj.type === "response" || obj.type === "error") {
                const errDetail = (obj.type === "stream-error" || obj.type === "error") ? {
                    status: obj.status,
                    code: obj.error && obj.error.code,
                    msg: obj.error && String(obj.error.message || "").slice(0, 180)
                } : { status: obj.status };
                destroySession(socketSessions, rid, obj.type, errDetail);
                return origSend.call(this, data);
            }

            return origSend.apply(this, arguments);
        };
    }

    function installWebSocketProxy() {
        const OrigWS = W.WebSocket;
        if (typeof OrigWS !== "function") {
            logWarn("当前环境缺少 window.WebSocket");
            return false;
        }
        if (OrigWS.__pgKeepAliveWrapped) {
            state.wrappedOk = true;
            return true;
        }

        function WrappedWebSocket(url, protocols) {
            const ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
            try {
                if (isTargetWsUrl(url)) {
                    attachProxyToSocket(ws, String(url));
                }
            } catch (err) {
                logWarn("代理目标 WebSocket 时发生异常（已安全放行原连接）:", err);
            }
            return ws;
        }

        WrappedWebSocket.prototype = OrigWS.prototype;
        Object.setPrototypeOf(WrappedWebSocket, OrigWS);
        try {
            WrappedWebSocket.CONNECTING = OrigWS.CONNECTING;
            WrappedWebSocket.OPEN = OrigWS.OPEN;
            WrappedWebSocket.CLOSING = OrigWS.CLOSING;
            WrappedWebSocket.CLOSED = OrigWS.CLOSED;
        } catch (_) {}

        Object.defineProperty(WrappedWebSocket, "__pgKeepAliveWrapped", {
            value: true,
            configurable: false,
            enumerable: false,
            writable: false
        });
        Object.defineProperty(WrappedWebSocket, "__pgKeepAliveOrig", {
            value: OrigWS,
            configurable: false,
            enumerable: false,
            writable: false
        });

        W.WebSocket = WrappedWebSocket;
        state.wrappedOk = W.WebSocket === WrappedWebSocket && W.WebSocket.__pgKeepAliveWrapped === true;
        return state.wrappedOk;
    }

    // =========================================================================
    // 8. Sanitized 1-Click Diagnostic Report & Clipboard Helper
    // =========================================================================
    function buildDiagnosticReport() {
        let executorKeepAlive = null;
        try {
            executorKeepAlive = W.localStorage.getItem("gogcli_pg_executor_keepalive");
        } catch (_) {}
        return {
            reportVersion: VERSION,
            exportedAtIso: new Date().toISOString(),
            ua: typeof navigator !== "undefined" ? navigator.userAgent : "",
            visibility: typeof document !== "undefined" ? document.visibilityState : "",
            executorKeepAliveSetting: executorKeepAlive,
            status: api.getStatus(),
            wsEvents: state.wsEvents.slice(),
            history: state.history.slice(),
            samples: api.dumpSamples()
        };
    }

    function copyTextFallback(text) {
        try {
            const ta = document.createElement("textarea");
            ta.value = text;
            ta.setAttribute("readonly", "readonly");
            ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
            (document.body || document.documentElement).appendChild(ta);
            ta.focus();
            ta.select();
            const ok = document.execCommand("copy");
            ta.remove();
            return Boolean(ok);
        } catch (_) {
            return false;
        }
    }

    function copyDiagnosticsToClipboard(onDone) {
        const json = JSON.stringify(buildDiagnosticReport(), null, 2);
        if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
            navigator.clipboard.writeText(json).then(function () {
                if (onDone) onDone(true, json);
            }, function () {
                const ok = copyTextFallback(json);
                if (onDone) onDone(ok, json);
            });
        } else {
            const ok = copyTextFallback(json);
            if (onDone) onDone(ok, json);
        }
        return json;
    }

    // =========================================================================
    // 9. Compact TrustedTypes-Safe Floating Badge & Settings Panel (Bottom-Left)
    // =========================================================================
    function el(tag, css, text) {
        const node = document.createElement(tag);
        if (css) node.style.cssText = css;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function mountUi() {
        if (!state.cfg.showWidget) return;
        if (state.ui || !document.body) return;

        const root = el("div", [
            "position:fixed",
            "left:14px",
            "bottom:14px",
            "z-index:2147483640",
            "font:12px/1.45 system-ui,-apple-system,Segoe UI,sans-serif",
            "color:#e5e7eb",
            "user-select:none"
        ].join(";"));
        root.id = "pg-keepalive-widget";

        const pill = el("button", [
            "display:flex",
            "align-items:center",
            "gap:6px",
            "padding:6px 10px",
            "border-radius:999px",
            "border:1px solid rgba(148,163,184,0.35)",
            "background:rgba(15,23,42,0.88)",
            "color:#f1f5f9",
            "cursor:pointer",
            "backdrop-filter:blur(6px)",
            "box-shadow:0 4px 14px rgba(0,0,0,0.28)",
            "font:12px/1.2 system-ui,-apple-system,sans-serif"
        ].join(";"));
        pill.type = "button";

        const dot = el("span", "width:8px;height:8px;border-radius:50%;background:#94a3b8;flex-shrink:0;");
        const pillText = el("span", "", "KeepAlive v" + VERSION);
        pill.appendChild(dot);
        pill.appendChild(pillText);

        const panel = el("div", [
            "display:none",
            "margin-bottom:8px",
            "width:312px",
            "padding:12px",
            "border-radius:10px",
            "border:1px solid rgba(148,163,184,0.3)",
            "background:rgba(15,23,42,0.95)",
            "color:#e2e8f0",
            "box-shadow:0 10px 30px rgba(0,0,0,0.42)",
            "backdrop-filter:blur(8px)"
        ].join(";"));

        const titleRow = el("div", "display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;padding-bottom:6px;border-bottom:1px solid rgba(148,163,184,0.2);");
        titleRow.appendChild(el("strong", "font-size:12px;color:#f8fafc;", "PG-KeepAlive 伴生防断流 v" + VERSION));
        const closeBtn = el("button", "border:none;background:transparent;color:#94a3b8;cursor:pointer;font-size:14px;padding:0 4px;", "×");
        closeBtn.type = "button";
        titleRow.appendChild(closeBtn);
        panel.appendChild(titleRow);

        const statusLine = el("div", "margin-bottom:4px;color:#cbd5e1;font-size:11px;word-break:break-all;");
        const tickerLine = el("div", "margin-bottom:4px;color:#94a3b8;font-size:11px;");
        const tplLine = el("div", "margin-bottom:8px;color:#86efac;font-size:11px;word-break:break-all;");
        const warnLine = el("div", "display:none;margin-bottom:8px;padding:6px 8px;border-radius:6px;background:rgba(245,158,11,0.16);border:1px solid rgba(245,158,11,0.45);color:#fde68a;font-size:11px;line-height:1.45;");
        panel.appendChild(statusLine);
        panel.appendChild(tickerLine);
        panel.appendChild(tplLine);
        panel.appendChild(warnLine);

        function makeToggleRow(labelText, checked, onChange) {
            const row = el("label", "display:flex;justify-content:space-between;align-items:center;margin:6px 0;cursor:pointer;");
            row.appendChild(el("span", "color:#e2e8f0;", labelText));
            const input = document.createElement("input");
            input.type = "checkbox";
            input.checked = checked;
            input.addEventListener("change", function () { onChange(input.checked); });
            row.appendChild(input);
            return { row: row, input: input };
        }

        function makeNumRow(labelText, value, min, max, onChange) {
            const row = el("label", "display:flex;justify-content:space-between;align-items:center;margin:6px 0;");
            row.appendChild(el("span", "color:#e2e8f0;", labelText));
            const input = document.createElement("input");
            input.type = "number";
            input.min = String(min);
            input.max = String(max);
            input.value = String(value);
            input.style.cssText = "width:68px;padding:2px 6px;border-radius:4px;border:1px solid rgba(148,163,184,0.35);background:#0f172a;color:#f8fafc;font-size:12px;text-align:right;";
            input.addEventListener("change", function () { onChange(input.value, input); });
            row.appendChild(input);
            return { row: row, input: input };
        }

        const enabledRow = makeToggleRow("启用心跳保活", state.cfg.enabled, function (v) {
            state.cfg.enabled = v;
            saveCfg();
            updateUi();
        });
        const intervalRow = makeNumRow("心跳间隔 (秒, 15-90)", Math.round(state.cfg.heartbeatIntervalMs / 1000), 15, 90, function (v, inp) {
            const sec = clampInt(v, 15, 90, 30);
            state.cfg.heartbeatIntervalMs = sec * 1000;
            inp.value = String(sec);
            saveCfg();
            updateUi();
        });
        const maxHbRow = makeNumRow("单轮熔断上限 (次, 0=不限)", state.cfg.maxHeartbeats, 0, 200, function (v, inp) {
            const cnt = clampInt(v, 0, 200, 45);
            state.cfg.maxHeartbeats = cnt;
            inp.value = String(cnt);
            saveCfg();
            updateUi();
        });
        const wsPingRow = makeToggleRow("WS 链路防梯子空闲断连", state.cfg.wsLinkKeepAlive, function (v) {
            state.cfg.wsLinkKeepAlive = v;
            saveCfg();
            updateUi();
        });
        const aggrRow = makeToggleRow("激进档 (4A无思考首块保活)", state.cfg.aggressiveFirstChunk, function (v) {
            state.cfg.aggressiveFirstChunk = v;
            saveCfg();
            updateUi();
        });

        panel.appendChild(enabledRow.row);
        panel.appendChild(intervalRow.row);
        panel.appendChild(maxHbRow.row);
        panel.appendChild(wsPingRow.row);
        panel.appendChild(aggrRow.row);

        const copyBtn = el("button", [
            "width:100%",
            "margin-top:8px",
            "padding:7px 10px",
            "border-radius:6px",
            "border:1px solid rgba(56,189,248,0.45)",
            "background:rgba(14,116,144,0.35)",
            "color:#e0f2fe",
            "cursor:pointer",
            "font-weight:600",
            "font-size:12px"
        ].join(";"), "📋 一键复制脱敏诊断报告（故障反馈用）");
        copyBtn.type = "button";
        copyBtn.addEventListener("click", function () {
            copyDiagnosticsToClipboard(function (ok, json) {
                if (ok) {
                    copyBtn.textContent = "✅ 已复制脱敏报告！可直接粘贴发送";
                    copyBtn.style.borderColor = "rgba(34,197,94,0.6)";
                } else {
                    console.log("[PG-KeepAlive] 脱敏诊断报告:\n" + json);
                    copyBtn.textContent = "⚠️ 剪贴板受限，已输出到 F12 控制台";
                }
                W.setTimeout(function () {
                    copyBtn.textContent = "📋 一键复制脱敏诊断报告（故障反馈用）";
                    copyBtn.style.borderColor = "rgba(56,189,248,0.45)";
                }, 3200);
            });
        });
        panel.appendChild(copyBtn);

        const btnRow = el("div", "display:flex;gap:6px;margin-top:6px;");
        const btnCss = "flex:1;padding:5px 8px;border-radius:6px;border:1px solid rgba(148,163,184,0.35);background:#1e293b;color:#e2e8f0;cursor:pointer;font-size:11px;";
        const dumpBtn = el("button", btnCss, "控制台打印报告");
        dumpBtn.type = "button";
        dumpBtn.addEventListener("click", function () {
            console.log("[PG-KeepAlive] 脱敏诊断报告:", buildDiagnosticReport());
        });
        const resetTplBtn = el("button", btnCss, "重置内置模板");
        resetTplBtn.type = "button";
        resetTplBtn.addEventListener("click", function () {
            api.clearTemplate();
        });
        btnRow.appendChild(dumpBtn);
        btnRow.appendChild(resetTplBtn);
        panel.appendChild(btnRow);

        let open = false;
        function togglePanel(next) {
            open = typeof next === "boolean" ? next : !open;
            panel.style.display = open ? "block" : "none";
        }
        pill.addEventListener("click", function () { togglePanel(); });
        closeBtn.addEventListener("click", function () { togglePanel(false); });

        root.appendChild(panel);
        root.appendChild(pill);
        document.body.appendChild(root);

        state.ui = {
            root: root,
            dot: dot,
            pillText: pillText,
            statusLine: statusLine,
            tickerLine: tickerLine,
            tplLine: tplLine,
            warnLine: warnLine,
            enabledInput: enabledRow.input,
            intervalInput: intervalRow.input,
            maxHbInput: maxHbRow.input,
            wsPingInput: wsPingRow.input,
            aggrInput: aggrRow.input
        };
        updateUi();
    }

    function updateUi() {
        if (!state.ui) return;
        const ui = state.ui;
        const activeCount = state.activeSessions.size;
        let maxActiveHb = 0;
        state.activeSessions.forEach(function (s) {
            if (s.injectedCount > maxActiveHb) maxActiveHb = s.injectedCount;
        });

        const recentNonStream = state.lastNonStreamAt > 0 && (Date.now() - state.lastNonStreamAt < 180000);

        let dotColor = "#94a3b8";
        let label = "KeepAlive";
        if (!state.wrappedOk) {
            dotColor = "#ef4444";
            label = "KeepAlive · 代理异常";
        } else if (!state.cfg.enabled) {
            dotColor = "#64748b";
            label = "KeepAlive · 已暂停";
        } else if (state.activeNonStreamCount > 0 || (recentNonStream && activeCount === 0)) {
            dotColor = "#f59e0b";
            label = "KeepAlive · ⚠️检测到非流式";
        } else if (activeCount > 0) {
            dotColor = "#22c55e";
            label = "KeepAlive · 活跃 " + activeCount + (maxActiveHb > 0 ? " (💓" + maxActiveHb + ")" : "");
        } else if (state.wsConnected || state.sockets.size > 0) {
            dotColor = "#38bdf8";
            label = "KeepAlive · 已就绪";
        } else {
            dotColor = "#94a3b8";
            label = "KeepAlive · 等待连接";
        }

        ui.dot.style.background = dotColor;
        ui.pillText.textContent = label;
        ui.statusLine.textContent =
            "WS: " + (state.sockets.size > 0 ? "已接管 (" + state.sockets.size + ")" : "未连接") +
            " | 流式: " + activeCount +
            " | 心跳: " + state.stats.totalHeartbeats +
            (state.stats.totalWsSubPings > 0 ? " | WS续连: " + state.stats.totalWsSubPings : "");

        const tickerLabel = state.tickerMode === "worker"
            ? "独立 Worker (免疫后台降频)"
            : (state.tickerMode === "main" ? "主线程 (30s 抗降频安全窗)" : "空闲休眠");
        ui.tickerLine.textContent = "计时器: " + tickerLabel;

        const tplSrc = state.template.manual ? "手动" : (state.template.builtin ? "内置实测模板" : "自动学习");
        ui.tplLine.textContent =
            "模板: " + tplSrc +
            " (textIdx=" + state.template.textIdx +
            ", flagIdx=" + state.template.flagIdx +
            ", len=" + state.template.partLen + ")";

        if (!state.wrappedOk) {
            ui.warnLine.style.display = "block";
            ui.warnLine.textContent = "警告：window.WebSocket 代理未激活，请检查油猴执行顺序后刷新页面。";
        } else if (state.activeNonStreamCount > 0 || recentNonStream) {
            ui.warnLine.style.display = "block";
            ui.warnLine.textContent = "检测到『非流式』请求 (" + (state.lastNonStreamModel || "?") + ")！非流式无法注入流心跳，超过 125s 仍会断连。请在酒馆去掉『假流式-/抗截断-』前缀并开启流式传输！";
        } else if (state.executorStartedBeforeUs && state.wsCount === 0) {
            ui.warnLine.style.display = "block";
            ui.warnLine.textContent = "提示：检测到 Playground Executor 先于本脚本启动。若点击连接后仍显示未接管，请将本脚本排到它前面并刷新。";
        } else {
            ui.warnLine.style.display = "none";
        }

        ui.enabledInput.checked = state.cfg.enabled;
        ui.intervalInput.value = String(Math.round(state.cfg.heartbeatIntervalMs / 1000));
        ui.maxHbInput.value = String(state.cfg.maxHeartbeats);
        ui.wsPingInput.checked = state.cfg.wsLinkKeepAlive;
        ui.aggrInput.checked = state.cfg.aggressiveFirstChunk;
    }

    // =========================================================================
    // 10. Public Console / Inspection API (+ Markdown-Safe Short Alias `pgkaCopy`)
    // =========================================================================
    const api = {
        version: VERSION,
        THINK_TOKEN: DEFAULT_THINK_TOKEN,
        getStatus: function () {
            const active = [];
            state.activeSessions.forEach(function (s) {
                active.push({
                    requestId: s.requestId.slice(0, 12),
                    model: s.model,
                    elapsedSec: Number(((Date.now() - s.startedAt) / 1000).toFixed(1)),
                    idleSec: Number(((Date.now() - s.lastChunkAt) / 1000).toFixed(1)),
                    realChunks: s.realChunks,
                    depth: s.depth,
                    inString: s.inString,
                    hasChunk: s.hasChunk,
                    hasChunkTrailingComma: s.hasChunkTrailingComma,
                    closed: s.closed,
                    injectedCount: s.injectedCount,
                    skipReasons: Object.assign({}, s.skipReasons),
                    wasHidden: s.wasHidden,
                    fuseTripped: s.fuseTripped
                });
            });
            return {
                version: VERSION,
                wrappedOk: state.wrappedOk,
                executorStartedBeforeUs: state.executorStartedBeforeUs,
                wsConnected: state.wsConnected,
                wsCount: state.wsCount,
                wsUrl: state.wsUrl,
                tickerMode: state.tickerMode,
                activeNonStreamCount: state.activeNonStreamCount,
                lastNonStreamModel: state.lastNonStreamModel,
                cfg: Object.assign({}, state.cfg),
                template: state.template ? Object.assign({}, state.template) : null,
                stats: Object.assign({}, state.stats),
                activeSessions: active
            };
        },
        getReport: buildDiagnosticReport,
        copyReport: function () {
            return copyDiagnosticsToClipboard(function (ok, json) {
                if (ok) {
                    console.info("[PG-KeepAlive] 脱敏诊断报告已复制到剪贴板（共 " + json.length + " 字符）");
                } else {
                    console.info("[PG-KeepAlive] 自动复制受限，请直接复制下方 JSON:\n" + json);
                }
            });
        },
        setConfig: function (partial) {
            state.cfg = normalizeCfg(Object.assign({}, state.cfg, partial || {}));
            saveCfg();
            if (state.cfg.showWidget && !state.ui) mountUi();
            if (!state.cfg.showWidget && state.ui) {
                try { state.ui.root.remove(); } catch (_) {}
                state.ui = null;
            }
            updateUi();
            return Object.assign({}, state.cfg);
        },
        setTemplate: function (input) {
            let parsed = input;
            if (typeof input === "string") {
                parsed = JSON.parse(input.trim().replace(/^\)\]\}'\s*/, ""));
            }
            const rawJson = JSON.stringify(parsed);
            if (rawJson.includes(TOKEN_PLACEHOLDER)) {
                const manualTpl = {
                    chunkJson: rawJson,
                    textIdx: -1,
                    flagIdx: -1,
                    partLen: -1,
                    depthFromCandidates: -1,
                    learnedAt: Date.now(),
                    sourceModel: "manual",
                    builtin: false,
                    manual: true
                };
                if (!renderTemplateChunk(manualTpl, state.cfg.thinkToken)) {
                    throw new Error("提供的模板无法渲染为合法 JSON 数组");
                }
                saveTemplate(manualTpl);
                logInfo("已手动锁定心跳模板:", manualTpl.chunkJson);
                return manualTpl;
            }
            const extracted = extractThoughtTemplateFromChunk(parsed, "manual-sample");
            if (!extracted) {
                throw new Error("未能从样本中识别到 thought part，请传入包含 __PG_KA_TOKEN__ 的完整 chunk JSON");
            }
            extracted.manual = true;
            saveTemplate(extracted);
            logInfo("已从样本提取并锁定心跳模板:", extracted.chunkJson);
            return extracted;
        },
        clearTemplate: function () {
            saveTemplate(null);
            logInfo("已重置为内置实测模板，下次带思考流式请求会自动校验更新");
        },
        dumpSamples: function () {
            return {
                down: state.samples.down.slice(),
                up: state.samples.up.slice()
            };
        },
        _internals: {
            advanceLexicalState: advanceLexicalState,
            processRealChunkSync: processRealChunkSync,
            extractThoughtTemplateFromChunk: extractThoughtTemplateFromChunk,
            renderTemplateChunk: renderTemplateChunk,
            redactChunkText: redactChunkText,
            onHeartbeatTickSync: onHeartbeatTickSync,
            createSession: createSession,
            runTickerNow: ticker.runNow
        }
    };

    W.__pgKeepAlive = api;
    // Chat-app Markdown-safe alias (no underscores, backslashes, or quotes!)
    W.pgkaCopy = function () {
        const json = api.copyReport();
        if (typeof W.copy === "function") {
            try { W.copy(json); } catch (_) {}
        }
        return "PG-KeepAlive 脱敏诊断报告已准备完毕 (" + json.length + " chars)";
    };

    // =========================================================================
    // 11. Boot & Self-Check
    // =========================================================================
    const ok = installWebSocketProxy();
    if (ok) {
        logInfo(
            "v" + VERSION + " 代理已激活，等待 /api/playground/ws 连接" +
            " (间隔=" + (state.cfg.heartbeatIntervalMs / 1000) + "s, 熔断=" +
            (state.cfg.maxHeartbeats || "不限") + "次, 诊断口令=pgkaCopy())"
        );
    } else {
        logWarn("启动自检失败：未能包裹 window.WebSocket！");
    }

    if (document.body) {
        mountUi();
    } else {
        document.addEventListener("DOMContentLoaded", mountUi, { once: true });
    }
})(false);
