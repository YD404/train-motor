#!/usr/bin/env node
/**
 * JR東日本 紙の時刻表形式CSV -> ODPT互換JSON変換ツール
 *
 * ride/data/lines.json の各路線定義（rawCsv）を読み取り、
 * ride/data/timetables/<lineId>.<calendarId>.json を生成する。
 * 路線を追加する場合は ride/data/lines.json に定義を追加して本スクリプトを実行する。
 *
 * 実行: node ride/tools/import-jreast-csv.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RIDE_DIR = path.resolve(__dirname, "..");
const LINES_PATH = path.join(RIDE_DIR, "data", "lines.json");

const ODPT_TRAIN_TYPE_MAP = {
  "普通": "odpt.TrainType:JR-East.Local",
  "各駅停車": "odpt.TrainType:JR-East.Local",
  "快速": "odpt.TrainType:JR-East.Rapid",
  "特別快速": "odpt.TrainType:JR-East.SpecialRapid",
  "通勤快速": "odpt.TrainType:JR-East.CommuterRapid",
  "特急": "odpt.TrainType:JR-East.LimitedExpress",
  "寝台特急": "odpt.TrainType:JR-East.LimitedExpress"
};

function parseCsv(text) {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (clean[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ""));
}

function canonicalStation(name, aliases) {
  const s = String(name || "").trim();
  return (aliases && aliases[s]) ? aliases[s] : s;
}

function parseTimeCell(raw) {
  const v = String(raw || "").trim();
  if (!v) return { kind: "empty" };
  if (v === "＝") return { kind: "terminal" };
  if (v === "・") return { kind: "notVia" };
  if (v === "レ" || v.startsWith("レ ") || v === "||") return { kind: "pass" };
  if (v === "┐" || v === "┘") return { kind: "couple" };

  const m1 = /^(\d{2}):(\d{2})$/.exec(v);
  if (m1) return { kind: "time", hm: `${m1[1]}:${m1[2]}` };

  // 時変セルの "0755 12月28・29日は..." 形式にも対応
  const m2 = /^(\d{2})(\d{2})\s+/.exec(v);
  if (m2) return { kind: "time", hm: `${m2[1]}:${m2[2]}` };

  return { kind: "other", raw: v };
}

function classifyOperation(note) {
  const s = String(note || "").trim();
  if (s.startsWith("時変")) return "timeChange";
  if (s.startsWith("◆") && !s.includes("運休")) return "extra";
  return "regular";
}

function parseEndpoint(raw, aliases) {
  const s = String(raw || "").trim();
  if (!s) return { station: "", time: null };
  const parts = s.split(/\s+/);
  return {
    station: canonicalStation(parts[0], aliases),
    time: parts[1] && /^\d{2}:\d{2}$/.test(parts[1]) ? parts[1] : null
  };
}

function parseDirectionCsv(csvPath, direction, lineId, calendarId, aliases) {
  const text = fs.readFileSync(csvPath, "utf8");
  const rows = parseCsv(text);
  if (!rows.length) return { stations: [], trains: [] };

  const colCount = Math.max(0, rows[0].length - 2);
  const metaRows = {};
  const stationRows = [];
  const stationOrder = [];
  const seenStation = new Set();

  for (const r of rows) {
    const label = (r[0] || "").trim();
    const sub = (r[1] || "").trim();
    if (sub === "着" || sub === "発") {
      const cname = canonicalStation(label, aliases);
      stationRows.push({ station: cname, kind: sub, values: r.slice(2) });
      if (!seenStation.has(cname)) {
        seenStation.add(cname);
        stationOrder.push(cname);
      }
    } else if (label) {
      metaRows[label] = r.slice(2);
    }
  }

  const trains = [];
  const odptRailDirection = direction === "down"
    ? "odpt.RailDirection:Outbound"
    : "odpt.RailDirection:Inbound";

  for (let c = 0; c < colCount; c++) {
    const trainNumber = String((metaRows["列車番号"] || [])[c] || "").trim();
    const trainType = String((metaRows["種別"] || [])[c] || "").trim() || "普通";
    const trainName = String((metaRows["列車名"] || [])[c] || "").trim() || trainType;
    const equipment = String((metaRows["設備"] || [])[c] || "").trim();
    const operationNote = String((metaRows["運転日"] || [])[c] || "").trim();
    const note = String((metaRows["記事"] || [])[c] || "").trim();
    const prevSection = String((metaRows["前の区間"] || [])[c] || "").trim();
    const nextSection = String((metaRows["次の区間"] || [])[c] || "").trim();
    const originMeta = parseEndpoint((metaRows["始発"] || [])[c], aliases);
    const destMeta = parseEndpoint((metaRows["終着"] || [])[c], aliases);

    const stops = [];
    let endedByTerminalMark = false;

    for (const sr of stationRows) {
      const cell = parseTimeCell(sr.values[c]);
      if (cell.kind === "terminal") {
        // 紙の時刻表の「＝」は直前駅が終着であることを示す
        if (stops.length > 0) {
          const last = stops[stops.length - 1];
          if (!last.a && last.d) {
            last.a = last.d;
            delete last.d;
          }
          endedByTerminalMark = true;
        }
        continue;
      }
      if (cell.kind !== "time") continue;

      let stop = stops.length && stops[stops.length - 1].s === sr.station
        ? stops[stops.length - 1]
        : null;
      if (!stop) {
        stop = { s: sr.station };
        stops.push(stop);
      }
      if (sr.kind === "着") {
        stop.a = cell.hm;
      } else {
        stop.d = cell.hm;
      }
    }

    if (stops.length === 0) continue;

    // 終着がCSV内で完結している場合（次の区間なし・終着欄空）、最後の「発」のみ表記を「着」へ正規化
    const lastStop = stops[stops.length - 1];
    if (!endedByTerminalMark && !nextSection && !destMeta.station && !lastStop.a && lastStop.d) {
      lastStop.a = lastStop.d;
      delete lastStop.d;
    }

    const firstStop = stops[0];
    const origin = originMeta.station || firstStop.s;
    const originTime = originMeta.time || firstStop.d || firstStop.a || null;
    const destination = destMeta.station || lastStop.s;
    const destinationTime = destMeta.time || lastStop.a || lastStop.d || null;

    const stopStationSet = new Set(stops.map((st) => st.s));
    const viaUenoTokyo = stopStationSet.has("上野") && stopStationSet.has("東京");

    const obj = {
      id: `${lineId}.${calendarId}.${direction}.${trainNumber || "t" + c}.${c}`,
      trainNumber,
      direction,
      odptRailDirection,
      trainType,
      odptTrainType: ODPT_TRAIN_TYPE_MAP[trainType] || "odpt.TrainType:JR-East.Local",
      trainName,
      origin,
      destination,
      operationKind: classifyOperation(operationNote),
      operationNote,
      viaUenoTokyo,
      stops
    };
    if (originTime) obj.originTime = originTime;
    if (destinationTime) obj.destinationTime = destinationTime;
    if (equipment) obj.equipment = equipment;
    if (note) obj.note = note;
    if (prevSection) obj.continuesFromPrev = true;
    if (nextSection) obj.continuesToNext = true;

    trains.push(obj);
  }

  return { stations: stationOrder, trains };
}

function main() {
  const catalog = JSON.parse(fs.readFileSync(LINES_PATH, "utf8"));
  const aliases = catalog.stationAliases || {};
  const outDir = path.join(RIDE_DIR, "data", "timetables");
  fs.mkdirSync(outDir, { recursive: true });

  for (const line of catalog.lines) {
    if (!line.rawCsv || !line.rawCsv.calendars) continue;

    let canonicalDownStations = [];

    for (const [calId, calCfg] of Object.entries(line.rawCsv.calendars)) {
      const downPath = path.join(RIDE_DIR, calCfg.down);
      const upPath = path.join(RIDE_DIR, calCfg.up);

      const downRes = parseDirectionCsv(downPath, "down", line.id, calId, aliases);
      const upRes = parseDirectionCsv(upPath, "up", line.id, calId, aliases);

      if (!canonicalDownStations.length && downRes.stations.length) {
        canonicalDownStations = downRes.stations;
      }

      const payload = {
        schemaVersion: "1.0",
        provider: "jreast-csv",
        railway: line.odptRailway,
        lineId: line.id,
        lineName: line.name,
        calendar: calCfg.odptCalendar,
        calendarId: calId,
        calendarLabel: calCfg.label,
        edition: line.rawCsv.edition || "",
        source: line.rawCsv.source || "",
        stations: downRes.stations,
        trains: [...downRes.trains, ...upRes.trains]
      };

      const targetRel = line.timetableSource &&
        line.timetableSource.calendars &&
        line.timetableSource.calendars[calId] &&
        line.timetableSource.calendars[calId].url
        ? line.timetableSource.calendars[calId].url
        : `data/timetables/${line.id}.${calId}.json`;
      const targetPath = path.join(RIDE_DIR, targetRel);
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(targetPath, JSON.stringify(payload), "utf8");

      const regularCount = payload.trains.filter((t) => t.operationKind === "regular").length;
      const sizeKb = (fs.statSync(targetPath).size / 1024).toFixed(1);
      console.log(
        `[OK] ${line.id} (${calId}): ${payload.trains.length} trains (regular ${regularCount}), ` +
        `${payload.stations.length} stations -> ${targetRel} (${sizeKb} KB)`
      );
    }

    if (canonicalDownStations.length) {
      line.allStations = canonicalDownStations;
    }
  }

  fs.writeFileSync(LINES_PATH, JSON.stringify(catalog, null, 2) + "\n", "utf8");
  console.log("[OK] Updated ride/data/lines.json");
}

main();
