const express = require("express");

if (typeof fetch !== "function") {
  console.error("[LOI] Can Node.js >= 18 de su dung fetch.");
  process.exit(1);
}

const app = express();
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(200);
  next();
});
app.use(express.json());
app.set("json spaces", 2);

const PORT = process.env.PORT || 3000;
const HOST = "0.0.0.0";

const SOURCE_API =
  process.env.SOURCE_API || "https://bcrsexy.onrender.com/api/baccarat";

const oppSide = (s) => (s === "BANKER" ? "PLAYER" : "BANKER");
const toLabel = (s) => (s === "BANKER" ? "Banker" : "Player");

function normalizeSide(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === "number") {
    if (val === 1) return "BANKER";
    if (val === 2) return "PLAYER";
    if (val === 0) return "TIE";
  }
  const str = String(val).trim().toUpperCase();
  if (["BANKER", "B", "CAI", "CÁI", "NHA CAI", "NHÀ CÁI"].includes(str)) {
    return "BANKER";
  }
  if (["PLAYER", "P", "CON", "NHA CON", "NHÀ CON"].includes(str)) {
    return "PLAYER";
  }
  if (["TIE", "T", "HOA", "HÒA", "DRAW"].includes(str)) {
    return "TIE";
  }
  return null;
}

function extractSideFromItem(item) {
  if (!item) return null;
  if (typeof item === "string" || typeof item === "number") {
    return normalizeSide(item);
  }
  if (typeof item === "object") {
    const candidates = [
      item.result,
      item.ket_qua,
      item.ketQua,
      item.kq,
      item.winner,
      item.side,
      item.outcome,
      item.value,
    ];
    for (const c of candidates) {
      const s = normalizeSide(c);
      if (s) return s;
    }
  }
  return null;
}

function extractSessionNumber(item) {
  if (!item || typeof item !== "object") return null;
  const raw =
    item["phien#"] ??
    item.phien ??
    item.session ??
    item.round ??
    item.id ??
    item.gameId ??
    null;
  if (raw === null || raw === undefined) return null;
  const n = Number(String(raw).replace(/^#/, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

function extractHistoryArray(obj) {
  if (!obj || typeof obj !== "object") return [];
  const keys = [
    "lich_su",
    "lichSu",
    "history",
    "results",
    "kq",
    "ket_qua",
    "ketQua",
    "roads",
    "beadRoad",
    "bigRoad",
    "sessions",
    "games",
    "list",
    "data",
  ];
  for (const k of keys) {
    if (Array.isArray(obj[k]) && obj[k].length > 0) {
      return obj[k];
    }
  }
  return [];
}

function normalizeTables(rawJson) {
  let rawTables = [];

  if (Array.isArray(rawJson)) {
    // Trường hợp mảng trực tiếp là danh sách bàn hoặc mảng lịch sử của 1 bàn
    const looksLikeTable = rawJson.some(
      (x) =>
        x &&
        typeof x === "object" &&
        (x.ban ||
          x.ban_ ||
          x.table ||
          x.tableName ||
          x.tableId ||
          x.room ||
          x.roomName ||
          extractHistoryArray(x).length > 0)
    );
    if (looksLikeTable) {
      rawTables = rawJson;
    } else {
      rawTables = [{ ban_: "Bàn 1", history: rawJson }];
    }
  } else if (rawJson && typeof rawJson === "object") {
    const containerKeys = ["tables", "rooms", "bans", "list", "data", "result"];
    for (const key of containerKeys) {
      if (Array.isArray(rawJson[key]) && rawJson[key].length > 0) {
        const first = rawJson[key][0];
        if (
          first &&
          typeof first === "object" &&
          (first.ban ||
            first.ban_ ||
            first.table ||
            first.tableName ||
            first.tableId ||
            first.room ||
            first.roomName ||
            extractHistoryArray(first).length > 0)
        ) {
          rawTables = rawJson[key];
          break;
        }
      }
    }

    // Trường hợp object map theo tên bàn: { "Ban A": [...], "Ban B": [...] }
    if (rawTables.length === 0) {
      const entries = Object.entries(rawJson).filter(([, v]) => Array.isArray(v));
      if (entries.length > 0) {
        rawTables = entries.map(([name, arr]) => ({ ban_: name, history: arr }));
      }
    }

    // Trường hợp object đơn chứa lịch sử 1 bàn
    if (rawTables.length === 0) {
      const hist = extractHistoryArray(rawJson);
      if (hist.length > 0) {
        rawTables = [rawJson];
      }
    }
  }

  return rawTables.map((t, idx) => {
    const banName = String(
      (t && (t.ban_ || t.ban || t.tableName || t.table || t.roomName || t.room || t.name || t.id)) ||
        `Bàn ${idx + 1}`
    );

    const rawHist = Array.isArray(t) ? t : extractHistoryArray(t);
    const parsedSides = rawHist
      .map(extractSideFromItem)
      .filter((s) => s === "BANKER" || s === "PLAYER" || s === "TIE");

    const lastSessionNum =
      Array.isArray(rawHist) && rawHist.length > 0
        ? extractSessionNumber(rawHist[rawHist.length - 1])
        : null;
    const explicitNext =
      t && typeof t === "object"
        ? extractSessionNumber({
            phien: t["phien#"] ?? t.phien ?? t.nextPhien ?? t.nextSession,
          })
        : null;

    const nextPhien =
      explicitNext || (lastSessionNum ? lastSessionNum + 1 : parsedSides.length + 1);

    return {
      ban_: banName,
      phien#: nextPhien,
      lich_su: parsedSides,
    };
  });
}

function predictBaccaratTable(sidesWithTie) {
  const cleanLichSu = Array.isArray(sidesWithTie) ? sidesWithTie : [];
  // Lọc bỏ TIE để tính nhịp cầu Banker / Player chính xác
  const bp = cleanLichSu.filter((x) => x === "BANKER" || x === "PLAYER");

  if (bp.length === 0) {
    return {
      cau_: "Chưa có dữ liệu lịch sử",
      du_doan: "Banker",
      _ti_le: "50%",
    };
  }

  const n = bp.length;
  const last = bp[n - 1];
  const rev = oppSide(last);

  let scoreBanker = 0;
  let scorePlayer = 0;
  const notes = [];

  const add = (side, pts) => {
    if (side === "BANKER") scoreBanker += pts;
    else scorePlayer += pts;
  };

  // 1. Tính chuỗi bệt hiện tại của B hoặc P
  let streak = 1;
  for (let i = n - 1; i > 0; i--) {
    if (bp[i] === bp[i - 1]) streak++;
    else break;
  }

  if (streak >= 4) {
    // Bệt >= 4: bẻ nhẹ đón nhịp gãy nhưng không đè quá gắt
    add(rev, 1.15 + Math.min(0.6, (streak - 4) * 0.12));
    notes.push(`Bệt ${toLabel(last)} x${streak} -> đón ${toLabel(rev)}`);
  } else if (streak === 1 && n >= 4) {
    // Kiểm tra cầu nhảy 1-1 gần nhất
    let altCount = 0;
    const start = Math.max(1, n - 6);
    for (let i = start; i < n; i++) {
      if (bp[i] !== bp[i - 1]) altCount++;
    }
    if (altCount >= 4) {
      add(rev, 1.25);
      notes.push(`Cầu nhảy 1-1 (${altCount} nhịp) -> ${toLabel(rev)}`);
    }
  }

  // 2. Tỷ lệ 12 ván gần nhất
  const recent12 = bp.slice(-12);
  const b12 = recent12.filter((x) => x === "BANKER").length;
  const p12 = recent12.length - b12;
  const diff12 = Math.abs(b12 - p12);
  if (recent12.length >= 6) {
    const balanceSide = b12 > p12 ? "PLAYER" : p12 > b12 ? "BANKER" : rev;
    add(balanceSide, 0.45 + diff12 * 0.08);
    notes.push(`12P: ${b12}B/${p12}P`);
  }

  // 3. Đối sánh mẫu 3 ván gần nhất trong toàn bộ lịch sử bàn
  if (n >= 12) {
    const patternLen = 3;
    const targetPat = bp.slice(-patternLen).join("-");
    let afterBanker = 0;
    let afterPlayer = 0;

    for (let i = 0; i <= n - patternLen - 1; i++) {
      const pat = bp.slice(i, i + patternLen).join("-");
      if (pat === targetPat) {
        const nextVal = bp[i + patternLen];
        if (nextVal === "BANKER") afterBanker++;
        else if (nextVal === "PLAYER") afterPlayer++;
      }
    }

    const totalMatch = afterBanker + afterPlayer;
    if (totalMatch >= 3) {
      if (afterBanker > afterPlayer) {
        add("BANKER", 0.9 * (afterBanker / totalMatch));
        notes.push(`Mẫu ${targetPat}: ${afterBanker}/${totalMatch}B`);
      } else if (afterPlayer > afterBanker) {
        add("PLAYER", 0.9 * (afterPlayer / totalMatch));
        notes.push(`Mẫu ${targetPat}: ${afterPlayer}/${totalMatch}P`);
      }
    }
  }

  // Nếu chưa có tag nào nổi bật, ghi nhịp hiện tại
  if (notes.length === 0) {
    notes.push(
      streak > 1
        ? `Theo nhịp ${toLabel(last)} x${streak}`
        : `Nhịp hiện tại: ${toLabel(last)}`
    );
  }

  const pick = scoreBanker >= scorePlayer ? "BANKER" : "PLAYER";
  const spread = Math.abs(scoreBanker - scorePlayer);
  const sumScore = Math.max(0.2, scoreBanker + scorePlayer);
  const confidence = Math.min(80, Math.max(53, Math.round(54 + (spread / sumScore) * 38)));

  return {
    cau_: notes.slice(0, 2).join(" | "),
    du_doan: toLabel(pick),
    _ti_le: `${confidence}%`,
  };
}

let cachedTables = [];
let lastUpdated = null;
let lastError = null;
let isSyncing = false;

async function syncBaccaratPredictions() {
  if (isSyncing) return;
  isSyncing = true;
  try {
    const resp = await fetch(SOURCE_API, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
        Accept: "application/json",
      },
      signal: AbortSignal ? AbortSignal.timeout(8000) : undefined,
    });

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} khi goi API nguon`);
    }

    const rawJson = await resp.json();
    const tables = normalizeTables(rawJson);

    cachedTables = tables.map((t) => {
      const pred = predictBaccaratTable(t.lich_su);
      return {
        ban_: t.ban_,
        phien#: t.phien#,
        lich_su: t.lich_su,
        cau_: pred.cau_,
        du_doan: pred.du_doan,
        _ti_le: pred._ti_le,
      };
    });

    lastUpdated = new Date().toISOString();
    lastError = null;
  } catch (err) {
    lastError = err.message || String(err);
    console.error("[Baccarat Sync Error]", lastError);
  } finally {
    isSyncing = false;
  }
}

app.get("/", (req, res) => {
  res.json(cachedTables);
});

app.get("/api/predict", (req, res) => {
  const banQuery = String(req.query.ban || "").trim().toLowerCase();
  if (banQuery) {
    const found = cachedTables.find(
      (item) => String(item.ban_).toLowerCase() === banQuery
    );
    return res.json(found || null);
  }
  res.json(cachedTables);
});

app.get("/health", (req, res) => {
  res.json({
    ok: true,
    source: SOURCE_API,
    tablesCount: cachedTables.length,
    lastUpdated,
    lastError,
  });
});

app.listen(PORT, HOST, () => {
  console.log(`[Baccarat Predictor] Running on http://${HOST}:${PORT}`);
  syncBaccaratPredictions();
  setInterval(syncBaccaratPredictions, 4000);
});
