/**
 * E231系1000番台 2段式LED仕様（文言・サイクル・タイミング・16ドット欧文フォント）自動検証
 * 実行: node ride/tools/verify-led.mjs
 */
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const Stations = require("../stations.js");
const Trajectory = require("../trajectory.js");
const Datasource = require("../datasource.js");
const LedSpec = require("../led-spec.js");
const LedFonts = require("../led-fonts.js");

const failures = [];
function assertEq(actual, expected, label) {
  if (actual !== expected) {
    failures.push(`${label}\n  expected: ${JSON.stringify(expected)}\n  actual:   ${JSON.stringify(actual)}`);
  }
}
function assert(cond, msg) {
  if (!cond) failures.push(msg);
}

// 1. 全21駅の整合性
assertEq(LedSpec.STATION_LED_META.length, Stations.STATIONS.length, "駅数一致");
Stations.STATIONS.forEach((st, i) => {
  const m = LedSpec.STATION_LED_META[i];
  assertEq(m.name, st.name, `駅名一致 [${i}]`);
  assertEq(m.code, `JT-${String(i + 1).padStart(2, "0")}`, `駅番号 [${i}]`);
  assert(m.kana && /^[ァ-ヴー]+$/.test(m.kana), `カタカナ形式 [${i}] ${m.kana}`);
  assert(m.en && m.en.length > 0, `英語表記 [${i}]`);
});

// 2. 実車確認済み文言の完全一致検証
{
  const tokaido = LedSpec.buildLineGuide(false);
  assertEq(tokaido.jp, "この電車は、東海道線です。", "路線案内(東海道線・日)");
  assertEq(tokaido.en, "This is a Tōkaidō line train.", "路線案内(東海道線・英)");

  const utl = LedSpec.buildLineGuide(true);
  assertEq(utl.jp, "この電車は、上野東京ライン、東海道線直通です。", "路線案内(上野東京ライン・日)");
  assertEq(utl.en, "This is an Ueno-Tōkyō line train via the Tōkaidō line.", "路線案内(上野東京ライン・英)");

  const yokosuka = LedSpec.buildLineGuide(false, "yokosuka");
  assertEq(yokosuka.jp, "この電車は、横須賀線です。", "路線案内(横須賀線・日)");
  assertEq(yokosuka.en, "This is a Yokosuka line train.", "路線案内(横須賀線・英)");

  // 実車確認済み・区間別路線案内切替
  const sslZushiRapidKoganei = LedSpec.buildLineGuide(false, "utsunomiya", {
    mode: "stop", hereName: "小金井", hereKm: -88.1, direction: "down",
    coreTag: "ssl", northTag: "utsunomiya", southTag: "yokosuka", typeLabel: "快速"
  });
  assertEq(
    sslZushiRapidKoganei.jp,
    "この電車は、湘南新宿ライン、横須賀線直通、快速です。横須賀線内は各駅に止まります。",
    "湘南新宿ライン快速 逗子行 小金井停車中(日)"
  );
  assertEq(
    sslZushiRapidKoganei.en,
    "This is a Shōnan-Shinjuku line rapid service train via the Yokosuka line. This train will be stopping at all stations on the Yokosuka line.",
    "湘南新宿ライン快速 逗子行 小金井停車中(英)"
  );
  assert(
    sslZushiRapidKoganei.jpRuns.some(r => r.text === "快速" && r.color === LedSpec.LED_RED) &&
    sslZushiRapidKoganei.enRuns.some(r => r.text === "rapid" && r.color === LedSpec.LED_RED),
    "快速は日英とも赤字表示"
  );

  const sslTokaidoAfterOfuna = LedSpec.buildLineGuide(false, "tokaido", {
    mode: "run", fromName: "大船", fromKm: 46.5, direction: "down",
    coreTag: "ssl", northTag: "takasaki", southTag: "tokaido", typeLabel: "快速"
  });
  assertEq(sslTokaidoAfterOfuna.jp, "この電車は、東海道線です。", "湘南新宿ライン快速 大船以南(日)");

  const sslTokaidoSpecialAfterOfuna = LedSpec.buildLineGuide(false, "tokaido", {
    mode: "run", fromName: "大船", fromKm: 46.5, direction: "down",
    coreTag: "ssl", northTag: "takasaki", southTag: "tokaido", typeLabel: "特別快速"
  });
  assertEq(sslTokaidoSpecialAfterOfuna.jp, "この電車は、東海道線、特別快速です。", "湘南新宿ライン特別快速 大船以南(日)");
  assert(
    sslTokaidoSpecialAfterOfuna.enRuns.some(r => r.text === "special rapid" && r.color === LedSpec.LED_RED),
    "特別快速は赤字表示"
  );

  const sslNorthAtOmiya = LedSpec.buildLineGuide(false, "utl", {
    mode: "stop", hereName: "大宮", hereKm: -30.3, direction: "up",
    coreTag: "ssl", northTag: "takasaki", southTag: "tokaido", typeLabel: "普通"
  });
  assertEq(sslNorthAtOmiya.jp, "この電車は、高崎線です。", "湘南新宿ライン北行 大宮停車後は高崎線");

  const utlDownBeforeTokyo = LedSpec.buildLineGuide(true, "utl", {
    mode: "stop", hereName: "上野", hereKm: -3.6, direction: "down",
    coreTag: "utl", northTag: "utsunomiya", southTag: "tokaido", typeLabel: "普通"
  });
  assertEq(utlDownBeforeTokyo.jp, "この電車は、上野東京ライン、東海道線直通です。", "上野東京ライン南行 上野停車中");

  const utlDownAtTokyo = LedSpec.buildLineGuide(true, "tokaido", {
    mode: "stop", hereName: "東京", hereKm: 0, direction: "down",
    coreTag: "utl", northTag: "utsunomiya", southTag: "tokaido", typeLabel: "普通"
  });
  assertEq(utlDownAtTokyo.jp, "この電車は、東海道線です。", "上野東京ライン南行 東京停車後に東海道線へ切替");

  const utlNorthAtOfuna = LedSpec.buildLineGuide(true, "tokaido", {
    mode: "stop", hereName: "大船", hereKm: 46.5, direction: "up",
    coreTag: "utl", northTag: "takasaki", southTag: "tokaido", typeLabel: "普通"
  });
  assertEq(utlNorthAtOfuna.jp, "この電車は、上野東京ライン、高崎線直通です。", "上野東京ライン北行 大船停車中(日)");
  assertEq(utlNorthAtOfuna.en, "This is an Ueno-Tōkyō line train via the Takasaki line.", "上野東京ライン北行 大船停車中(英)");

  const uenoTakasakiOnly = LedSpec.buildLineGuide(false, "utl", {
    mode: "run", fromName: "上野", fromKm: -3.6, direction: "up",
    coreTag: "utl", northTag: "takasaki", southTag: null, typeLabel: "普通"
  });
  assertEq(uenoTakasakiOnly.jp, "この電車は、高崎線です。", "上野発高崎線は上野〜尾久でも高崎線表示");

  const uenoUtsunomiyaOnly = LedSpec.buildLineGuide(false, "utl", {
    mode: "run", fromName: "上野", fromKm: -3.6, direction: "up",
    coreTag: "utl", northTag: "utsunomiya", southTag: null, typeLabel: "普通"
  });
  assertEq(uenoUtsunomiyaOnly.jp, "この電車は、宇都宮線です。", "上野発宇都宮線は上野〜大宮でも宇都宮線表示");

  // 境界駅の動的乗換案内（自系統除外）
  const akabaneUtlSouth = LedSpec.buildArrivalGuide("赤羽", { coreTag: "utl", direction: "down" });
  assertEq(
    akabaneUtlSouth.jp,
    "まもなく赤羽です。京浜東北線、湘南新宿ライン、埼京線はお乗り換えです。",
    "赤羽 UTL南行 乗換案内"
  );
  const akabaneSslSouth = LedSpec.buildArrivalGuide("赤羽", { coreTag: "ssl", direction: "down" });
  assertEq(
    akabaneSslSouth.jp,
    "まもなく赤羽です。京浜東北線、宇都宮線、上野東京ライン、埼京線はお乗り換えです。",
    "赤羽 SSL南行 乗換案内"
  );
  const akabaneNorth = LedSpec.buildArrivalGuide("赤羽", { coreTag: "utl", direction: "up" });
  assertEq(akabaneNorth.jp, "まもなく赤羽です。京浜東北線、埼京線はお乗り換えです。", "赤羽 北行 乗換案内");

  const ofunaSslZushi = LedSpec.buildArrivalGuide("大船", { coreTag: "ssl", southTag: "yokosuka" });
  assertEq(
    ofunaSslZushi.jp,
    "まもなく大船です。東海道線、根岸線、湘南モノレールはお乗り換えです。",
    "大船 SSL逗子系統 乗換案内"
  );

  const atamiForNumazu = LedSpec.buildArrivalGuide("熱海", { southTag: "tokaido", destName: "沼津" });
  assertEq(atamiForNumazu.jp, "まもなく熱海です。新幹線、伊東線はお乗り換えです。", "熱海 沼津行 乗換案内");

  const atamiForIto = LedSpec.buildArrivalGuide("熱海", { southTag: "ito", destName: "伊東" });
  assertEq(atamiForIto.jp, "まもなく熱海です。新幹線、東海道線 三島・沼津方面はお乗り換えです。", "熱海 伊東行 乗換案内");

  // 行先解決（中黒駅名・未登録駅誤爆防止）
  const manzaDest = LedSpec.resolveDestination("万座・鹿沢口", 0, false);
  assertEq(manzaDest.jp, "万座・鹿沢口", "万座・鹿沢口の中黒を保持");
  assertEq(manzaDest.en, "Manza-Kazawaguchi", "万座・鹿沢口の英語解決");
  const isesakiDest = LedSpec.resolveDestination("伊勢崎", 0, false);
  assertEq(isesakiDest.en, "Isesaki", "伊勢崎がTōkyōに化けない");

  // 東京（下り・次駅 新橋）
  const tokyo = LedSpec.buildArrivalGuide(0, { isTerminal: false, afterNextIdx: 1, afterNextIsTerminal: false });
  assertEq(
    tokyo.jp,
    "まもなく東京です。新幹線、山手線、京浜東北線、中央線、横須賀線、総武快速線、京葉線、地下鉄丸ノ内線はお乗り換えです。東京の次は新橋に停車いたします。",
    "東京到着前(日)"
  );
  assertEq(
    tokyo.en,
    "The next stop is Tōkyō. Please change here for the Shinkansen, the Yamanote line, the Keihin-Tōhoku line, the Chūō line, the Yokosuka line, the Sōbu line rapid service, the Keiyō line and the Marunouchi line. The stop after Tōkyō, will be Shimbashi.",
    "東京到着前(英)"
  );

  // 新橋（下り・次駅 品川）
  const shimbashi = LedSpec.buildArrivalGuide(1, { isTerminal: false, afterNextIdx: 2, afterNextIsTerminal: false });
  assertEq(
    shimbashi.jp,
    "まもなく新橋です。山手線、京浜東北線、地下鉄銀座線、都営地下鉄浅草線、ゆりかもめはお乗り換えです。新橋の次は品川に停車いたします。",
    "新橋到着前(日)"
  );
  assertEq(
    shimbashi.en,
    "The next stop is Shimbashi. Please change here for the Yamanote line, the Keihin-Tōhoku line, the Ginza line, the Asakusa line and the Yurikamome line. The stop after Shimbashi, will be Shinagawa.",
    "新橋到着前(英)"
  );

  // 品川（途中駅：下り・次駅 川崎）
  const shinagawaMid = LedSpec.buildArrivalGuide(2, { isTerminal: false, afterNextIdx: 3, afterNextIsTerminal: false });
  assertEq(
    shinagawaMid.jp,
    "まもなく品川です。新幹線、山手線、京浜東北線、横須賀線、京急線はお乗り換えです。品川の次は川崎に停車いたします。",
    "品川途中駅到着前(日)"
  );
  assertEq(
    shinagawaMid.en,
    "The next stop is Shinagawa. Please change here for the Shinkansen, the Yamanote line, the Keihin-Tōhoku line, the Yokosuka line and the Keikyū line. The stop after Shinagawa, will be Kawasaki.",
    "品川途中駅到着前(英)"
  );

  // 品川（終点）
  const shinagawaTerm = LedSpec.buildArrivalGuide(2, { isTerminal: true });
  assertEq(
    shinagawaTerm.jp,
    "まもなく終点品川です。新幹線、山手線、京浜東北線、横須賀線、京急線はお乗り換えです。",
    "品川終点到着前(日)"
  );
  assertEq(
    shinagawaTerm.en,
    "The next station is Shinagawa Terminal. Please change here for the Shinkansen, the Yamanote line, the Keihin-Tōhoku line, the Yokosuka line and the Keikyū line.",
    "品川終点到着前(英)"
  );

  // 川崎（下り・次駅 横浜）
  const kawasaki = LedSpec.buildArrivalGuide(3, { isTerminal: false, afterNextIdx: 4, afterNextIsTerminal: false });
  assertEq(
    kawasaki.jp,
    "まもなく川崎です。南武線はお乗り換えです。川崎の次は横浜に停車いたします。",
    "川崎到着前(日)"
  );
  assertEq(
    kawasaki.en,
    "The next stop is Kawasaki. Please change here for the Nambu line. The stop after Kawasaki, will be Yokohama.",
    "川崎到着前(英)"
  );

  // 大船（上り・次駅 戸塚）
  const ofuna = LedSpec.buildArrivalGuide(6, { isTerminal: false, afterNextIdx: 5, afterNextIsTerminal: false });
  assertEq(
    ofuna.jp,
    "まもなく大船です。横須賀線、根岸線、湘南モノレールはお乗り換えです。大船の次は戸塚に停車いたします。",
    "大船到着前(日)"
  );
  assertEq(
    ofuna.en,
    "The next stop is Ōfuna. Please change here for the Yokosuka line, the Negishi line and the Shōnan Monorail line. The stop after Ōfuna, will be Totsuka.",
    "大船到着前(英)"
  );

  // 湯河原（次駅が終点熱海 → 倉賀野と同様に次駅案内省略）
  const yugawaraBeforeTerm = LedSpec.buildArrivalGuide(19, { isTerminal: false, afterNextIdx: 20, afterNextIsTerminal: true });
  assertEq(yugawaraBeforeTerm.jp, "まもなく湯河原です。", "終点直前駅(日)");
  assertEq(yugawaraBeforeTerm.en, "The next stop is Yugawara.", "終点直前駅(英)");

  // 車内マナー・警戒強化・非常ブレーキ・VIS
  const manner = LedSpec.buildMannerGuide();
  assertEq(manner.jp, "車内では、携帯電話をマナーモードに設定の上、通話はご遠慮下さい。", "マナー(日)");
  assertEq(manner.en, "Please set your mobile phone to silent mode and refrain from talking on the phone.", "マナー(英)");

  const alert = LedSpec.buildAlertGuide();
  assertEq(
    alert.jp,
    "ただいまＪＲ東日本では、駅構内や車内の警戒を強化しております。駅構内や車内で不審物や気がかりなことがございましたら、お近くの駅係員、車掌または警備員までお知らせください。",
    "警戒強化(日)"
  );
  assertEq(alert.en, "JR East and the Police together are now on the alert.", "警戒強化(英)");

  const vis = LedSpec.buildVisInfo("東海道線", "Tōkaidō Line", "遅延", "Delay", "東海道線は遅れがでています。");
  assertEq(vis.heading, "【東海道線 遅延 Tōkaidō Line Delay】", "VIS見出し");

  const em = LedSpec.buildEmergencyNotice();
  assertEq(em.text, "急停車します", "非常ブレーキ文言");
  assertEq(em.runs[0].color, LedSpec.LED_RED, "非常ブレーキ赤色");
}

// 3. 上段表示サイクル検証
function runsText(runs) { return (runs || []).map(r => r.text).join(""); }
{
  const dest = LedSpec.resolveDestination("熱海", 20);

  // 停車中（2種類交互・カタカナなし・英語は上段2段積みで全体中央配置）
  const stop0 = LedSpec.buildTopDisplay("stop", { stationIdx: 2, nextIdx: 3, dest, cycleSlot: 0 });
  const stop1 = LedSpec.buildTopDisplay("stop", { stationIdx: 2, nextIdx: 3, dest, cycleSlot: 1 });
  const stop2 = LedSpec.buildTopDisplay("stop", { stationIdx: 2, nextIdx: 3, dest, cycleSlot: 2 });
  assertEq(runsText(stop0.topRuns), "品 川", "停車中 slot0");
  assertEq(runsText(stop1.topRuns), "Shinagawa", "停車中 slot1 上段");
  assertEq(runsText(stop1.subLineRuns), "(JT-03)", "停車中 slot1 駅番号");
  assertEq(stop1.layout, "center_stacked", "停車中 slot1 上段2段積み");
  assertEq(stop1.inTopStack, true, "停車中 slot1 ナンバリング上段内配置");
  assertEq(stop1.numberingAlign, "center", "停車中 slot1 ナンバリングは全体中央");
  assertEq(runsText(stop2.topRuns), "品 川", "停車中 2周期確認");

  // 走行中（5種類順 + 実車写真準拠レイアウト検証）
  const expectedRun = [
    ["次は 鴨宮", ""],
    ["Next Kamonomiya", "(JT-15)"],
    ["次は カモノミヤ", ""],
    ["熱海行", ""],
    ["For Atami", ""]
  ];
  for (let s = 0; s < 5; s++) {
    const r = LedSpec.buildTopDisplay("run", { stationIdx: 13, nextIdx: 14, dest, cycleSlot: s });
    assertEq(runsText(r.topRuns), expectedRun[s][0], `走行中 slot${s} 上段`);
    assertEq(runsText(r.subLineRuns), expectedRun[s][1], `走行中 slot${s} 駅番号`);
  }

  // 画像1〜5の差異検証（大船・宇都宮行）
  {
    const destUts = LedSpec.resolveDestination("宇都宮", 0, true);
    const nextJp = LedSpec.buildTopDisplay("run", { stationIdx: 5, nextIdx: 6, dest: destUts, cycleSlot: 0 });
    const nextEn = LedSpec.buildTopDisplay("run", { stationIdx: 5, nextIdx: 6, dest: destUts, cycleSlot: 1 });
    const nextKana = LedSpec.buildTopDisplay("run", { stationIdx: 5, nextIdx: 6, dest: destUts, cycleSlot: 2 });
    const forJp = LedSpec.buildTopDisplay("run", { stationIdx: 5, nextIdx: 6, dest: destUts, cycleSlot: 3 });
    const forEn = LedSpec.buildTopDisplay("run", { stationIdx: 5, nextIdx: 6, dest: destUts, cycleSlot: 4 });

    assertEq(nextJp.layout, "split", "漢字次駅は左右分割レイアウト");
    assertEq(nextJp.spec.prefixGlyph, "tsugiha_full", "漢字次駅の「次は」はフルサイズ");
    assertEq(nextJp.spec.letterGapPx, 16, "2文字漢字駅名(大船)は1文字分の広い字間");

    assertEq(nextKana.layout, "split", "カタカナ次駅は左右分割レイアウト");
    assertEq(nextKana.spec.prefixGlyph, "tsugiha_compact", "カタカナ次駅の「次は」は縮小半角サイズ");
    assertEq(nextKana.spec.mainStyle, "kana_half", "カタカナ次駅は半角カタカナ専用ビットマップ");
    assert(nextKana.spec.areaStartX < nextJp.spec.areaStartX, "カタカナ次駅は漢字より駅名領域が広い");
    assertEq(nextKana.spec.letterGapPx, 10, "4文字カタカナ駅名(オオフナ)の均等字間");

    assertEq(nextEn.layout, "split_stacked", "英語次駅(駅番号あり)は上段2段積み");
    assertEq(nextEn.inTopStack, true, "英語次駅のナンバリングは上段内配置(スクロール中も表示)");
    assertEq(nextEn.numberingAlign, "right_area", "英語次駅のナンバリングは右側駅名エリア中央(Ōfuna真下)");
    assert(nextEn.spec.areaStartX > stop1.spec.areaStartX, "走行中Nextのナンバリングは停車中より右寄り");

    assertEq(forJp.spec.kind, "for_jp", "行先漢字は専用レイアウト");
    assertEq(forJp.spec.suffixGlyph, "yuki_small", "行先漢字の「行」は小ぶり専用グリフ");
    assertEq(forJp.spec.letterGapPx, 8, "3文字行先(宇都宮)の字間");

    assertEq(forEn.spec.kind, "for_en", "行先英語は専用レイアウト");
    assert(forEn.spec.prefixGapPx >= 8, "行先英語はForと行先名の間に広めの空白");

    // 駅番号なし駅（高崎）は上段2段積みにしない
    const nextEnNoCode = LedSpec.buildTopDisplay("run", { stationName: "倉賀野", nextName: "高崎", dest: destUts, cycleSlot: 1 });
    assertEq(nextEnNoCode.layout, "split", "駅番号なし駅の英語次駅は1行左右分割");
    assertEq(nextEnNoCode.inTopStack, false, "駅番号なし駅は上段2段積みしない");

    // 2文字駅名（東京）の空白調整
    const stopTokyoJp = LedSpec.buildTopDisplay("stop", { stationName: "東京", nextName: "新橋", dest, cycleSlot: 0 });
    assertEq(runsText(stopTokyoJp.topRuns), "東 京", "東京駅 停車中漢字は空白調整あり");

    // 自治医大（宇都宮線）：上段フル表記2行折り返し・下段スクロール Univ. 省略
    const jichiStopEn = LedSpec.buildTopDisplay("stop", { stationName: "自治医大", nextName: "石橋", dest: destUts, cycleSlot: 1 });
    assertEq(jichiStopEn.layout, "center_stacked", "自治医大 停車中英語は2行折り返し");
    assertEq(runsText(jichiStopEn.topRuns), "Jichi Medical", "自治医大 停車中 1行目");
    assertEq(runsText(jichiStopEn.subLineRuns), "University", "自治医大 停車中 2行目");

    const jichiRunEn = LedSpec.buildTopDisplay("run", { stationName: "小金井", nextName: "自治医大", dest: destUts, cycleSlot: 1 });
    assertEq(jichiRunEn.layout, "split_stacked", "自治医大 走行中英語は2行折り返し");
    assertEq(runsText(jichiRunEn.topRuns), "Next Jichi Medical", "自治医大 走行中 1行目");
    assertEq(runsText(jichiRunEn.subLineRuns), "University", "自治医大 走行中 2行目");

    const jichiSoonEn = LedSpec.buildTopDisplay("approach", {
      stationName: "小金井", nextName: "自治医大", dest: destUts, isThisSideDoor: true, isScrollActive: true, approachElapsedSec: 10.2
    });
    assertEq(jichiSoonEn.layout, "center_stacked", "自治医大 到着前英語は2行折り返し");
    assertEq(runsText(jichiSoonEn.topRuns), "Jichi Medical", "自治医大 到着前 1行目");
    assertEq(runsText(jichiSoonEn.subLineRuns), "University soon", "自治医大 到着前 2行目");

    const jichiArr = LedSpec.buildArrivalGuide("自治医大", { isTerminal: false, afterNextName: "石橋", afterNextIsTerminal: false });
    assertEq(
      jichiArr.en,
      "The next stop is Jichi Medical Univ. The stop after Jichi Medical Univ., will be Ishibashi.",
      "自治医大 下段スクロール省略表記（ピリオド重複なし）"
    );
    const beforeJichiArr = LedSpec.buildArrivalGuide("小金井", { isTerminal: false, afterNextName: "自治医大", afterNextIsTerminal: false });
    assertEq(
      beforeJichiArr.en,
      "The next stop is Koganei. The stop after Koganei, will be Jichi Medical Univ.",
      "自治医大の次駅案内でも Univ. 省略表記（ピリオド重複なし）"
    );

    // さいたま新都心（宇都宮線・高崎線）：単語途中2行折り返し＋JU-06
    const saitamaRunEn = LedSpec.buildTopDisplay("run", { stationName: "浦和", nextName: "さいたま新都心", dest: destUts, cycleSlot: 1 });
    assertEq(saitamaRunEn.layout, "split_stacked", "さいたま新都心 走行中英語は2行折り返し");
    assertEq(runsText(saitamaRunEn.topRuns), "Next Saitama-Shin", "さいたま新都心 走行中 1行目");
    assertEq(runsText(saitamaRunEn.subLineRuns), "toshin(JU-06)", "さいたま新都心 走行中 2行目");

    const saitamaSoonEn = LedSpec.buildTopDisplay("approach", {
      stationName: "浦和", nextName: "さいたま新都心", dest: destUts, isThisSideDoor: true, isScrollActive: true, approachElapsedSec: 10.2
    });
    assertEq(saitamaSoonEn.layout, "center_stacked", "さいたま新都心 到着前英語は2行折り返し");
    assertEq(runsText(saitamaSoonEn.topRuns), "Saitama-Shinto", "さいたま新都心 到着前 1行目");
    assertEq(runsText(saitamaSoonEn.subLineRuns), "shin(JU-06)soon", "さいたま新都心 到着前 2行目");

    // 高崎問屋町（上越線）：単語途中2行折り返し
    const tonyaRunEn = LedSpec.buildTopDisplay("run", { stationName: "高崎", nextName: "高崎問屋町", dest: destUts, cycleSlot: 1 });
    assertEq(tonyaRunEn.layout, "split_stacked", "高崎問屋町 走行中英語は2行折り返し");
    assertEq(runsText(tonyaRunEn.topRuns), "Next Takasakito", "高崎問屋町 走行中 1行目");
    assertEq(runsText(tonyaRunEn.subLineRuns), "nyamachi", "高崎問屋町 走行中 2行目");

    const tonyaSoonEn = LedSpec.buildTopDisplay("approach", {
      stationName: "高崎", nextName: "高崎問屋町", dest: destUts, isThisSideDoor: true, isScrollActive: true, approachElapsedSec: 10.2
    });
    assertEq(tonyaSoonEn.layout, "center_stacked", "高崎問屋町 到着前英語は2行折り返し");
    assertEq(runsText(tonyaSoonEn.topRuns), "Takasakito", "高崎問屋町 到着前 1行目");
    assertEq(runsText(tonyaSoonEn.subLineRuns), "nyamachi soon", "高崎問屋町 到着前 2行目");

    // 上野東京ライン 東京駅での JU-01 ⇄ JT-01 切り替え
    const utlToTokaidoApproach = LedSpec.buildTopDisplay("approach", {
      stationName: "上野", nextName: "東京", fromStationName: "上野", lineHint: "utl", dest,
      isThisSideDoor: true, isScrollActive: true, approachElapsedSec: 10.2
    });
    assertEq(runsText(utlToTokaidoApproach.subLineRuns), "(JU-01) soon", "上野→東京直通 到着前は (JU-01) soon");

    const utlToTokaidoStop = LedSpec.buildTopDisplay("stop", {
      stationName: "東京", nextName: "新橋", lineHint: "tokaido", dest, cycleSlot: 1
    });
    assertEq(runsText(utlToTokaidoStop.subLineRuns), "(JT-01)", "上野→東京直通 東京停車後は (JT-01) へ切替");

    const tokaidoToUtlApproach = LedSpec.buildTopDisplay("approach", {
      stationName: "新橋", nextName: "東京", fromStationName: "新橋", lineHint: "tokaido", dest: destUts,
      isThisSideDoor: true, isScrollActive: true, approachElapsedSec: 10.2
    });
    assertEq(runsText(tokaidoToUtlApproach.subLineRuns), "(JT-01) soon", "新橋→東京直通 到着前は (JT-01) soon");

    const tokaidoToUtlStop = LedSpec.buildTopDisplay("stop", {
      stationName: "東京", nextName: "上野", lineHint: "utl", dest: destUts, cycleSlot: 1
    });
    assertEq(runsText(tokaidoToUtlStop.subLineRuns), "(JU-01)", "新橋→東京直通 東京停車後は (JU-01) へ切替");

    // 湘南新宿ライン JS 駅ナンバリング切替（大宮〜大船・逗子）
    for (const [stName, expectedCode] of [
      ["大宮", "(JS-24)"],
      ["浦和", "(JS-23)"],
      ["赤羽", "(JS-22)"],
      ["横浜", "(JS-13)"],
      ["戸塚", "(JS-10)"],
      ["大船", "(JS-09)"],
      ["北鎌倉", "(JS-08)"],
      ["鎌倉", "(JS-07)"],
      ["逗子", "(JS-06)"],
      ["藤沢", "(JT-08)"]
    ]) {
      const sslStop = LedSpec.buildTopDisplay("stop", {
        stationName: stName, nextName: stName, coreTag: "ssl", dest, cycleSlot: 1
      });
      assertEq(runsText(sslStop.subLineRuns), expectedCode, `湘南新宿ライン ${stName} 駅番号 ${expectedCode}`);
    }

    // 東鷲宮（宇都宮線）：2行折り返し
    const washiRunEn = LedSpec.buildTopDisplay("run", { stationName: "久喜", nextName: "東鷲宮", dest: destUts, cycleSlot: 1 });
    assertEq(washiRunEn.layout, "split_stacked", "東鷲宮 走行中英語は2行折り返し");
    assertEq(runsText(washiRunEn.topRuns), "Next Higashi-", "東鷲宮 走行中 1行目");
    assertEq(runsText(washiRunEn.subLineRuns), "Washinomiya", "東鷲宮 走行中 2行目");

    // 伊東線 宇佐美（JT-25）
    const usamiRunEn = LedSpec.buildTopDisplay("run", { stationName: "網代", nextName: "宇佐美", dest: LedSpec.resolveDestination("伊東", 20), cycleSlot: 1 });
    assertEq(runsText(usamiRunEn.topRuns), "Next Usami", "伊東線 宇佐美 走行中英語");
    assertEq(runsText(usamiRunEn.subLineRuns), "(JT-25)", "伊東線 宇佐美 駅番号 (JT-25)");
  }

  // タイミング定数確認（60Hzディスプレイ同期・下段無表示・モード遷移ブランク）
  assertEq(LedSpec.TIMING.TOP_SLOT_MS, 3000, "通常走行中の上段切替間隔は3000ms");
  assertEq(LedSpec.TIMING.APPROACH_TOP_SLOT_MS, 5000, "駅到着前の上段切替間隔は5000ms");
  assertEq(LedSpec.TIMING.APPROACH_DOOR_INTRO_SEC, 5.0, "駅到着前の開扉案内先行は5.0秒");
  assertEq(LedSpec.TIMING.MODE_TRANSITION_BLANK_MS, 1500, "モード切替時の上下段無表示は1500ms");
  assertEq(LedSpec.TIMING.SCROLL_REFRESH_HZ, 60, "下段スクロール基準リフレッシュレートは60Hz");
  assertEq(LedSpec.TIMING.SCROLL_PX_PER_SEC, 60, "下段スクロール速度は60ドット/秒");
  assert(
    Array.isArray(LedSpec.TIMING.SCROLL_RUN_IDLE_MS_LIST) &&
    LedSpec.TIMING.SCROLL_RUN_IDLE_MS_LIST.length >= 3 &&
    LedSpec.TIMING.SCROLL_RUN_IDLE_MS_LIST.every(ms => ms >= 6000 && ms <= 25000),
    "走行中スクロール合間の下段無表示時間は実車範囲（数秒〜20秒前後）"
  );

  // 到着前（切替直後はドア案内先行5秒 → まもなく ○○ 5秒 → ○○ soon 5秒、カタカナなし）
  const appIntroThis = LedSpec.buildTopDisplay("approach", {
    stationIdx: 1, nextIdx: 2, dest, isThisSideDoor: true, isScrollActive: false, approachElapsedSec: 0.5
  });
  assertEq(runsText(appIntroThis.topRuns), "こちら側のドアが開きます", "到着前 開始直後(こちら側)");
  assertEq(appIntroThis.suppressBottom, true, "開扉方向案内中は下段無表示(初回)");
  assertEq(LedSpec.isApproachDoorSlot("approach", 0.5), true, "isApproachDoorSlot(初回)");

  const appIntroOpp = LedSpec.buildTopDisplay("approach", {
    stationIdx: 1, nextIdx: 2, dest, isThisSideDoor: false, isScrollActive: false, approachElapsedSec: 4.5
  });
  assertEq(runsText(appIntroOpp.topRuns), "反対側のドアが開きます", "到着前 開始直後(反対側)");
  assertEq(appIntroOpp.suppressBottom, true, "開扉方向案内中は下段無表示(反対側)");

  const appSoonJp = LedSpec.buildTopDisplay("approach", {
    stationIdx: 1, nextIdx: 2, dest, isThisSideDoor: true, isScrollActive: true, approachElapsedSec: 5.1
  });
  assertEq(runsText(appSoonJp.topRuns), "まもなく 品川", "到着前 まもなく表示");
  assertEq(appSoonJp.suppressBottom, false, "まもなく表示中は下段表示許可");
  assertEq(LedSpec.isApproachDoorSlot("approach", 5.1), false, "isApproachDoorSlot(まもなく)");

  const appSoonJpHold = LedSpec.buildTopDisplay("approach", {
    stationIdx: 1, nextIdx: 2, dest, isThisSideDoor: true, isScrollActive: true, approachElapsedSec: 9.8
  });
  assertEq(runsText(appSoonJpHold.topRuns), "まもなく 品川", "到着前 まもなく維持(5秒間隔)");

  const appSoonEnScroll = LedSpec.buildTopDisplay("approach", {
    stationIdx: 1, nextIdx: 2, dest, isThisSideDoor: true, isScrollActive: true, approachElapsedSec: 10.2
  });
  assertEq(runsText(appSoonEnScroll.topRuns), "Shinagawa", "到着前 英語(駅番号あり・スクロール中も上段2段積み)");
  assertEq(runsText(appSoonEnScroll.subLineRuns), "(JT-03) soon", "到着前 英語(駅番号あり・上段2行目)");
  assertEq(appSoonEnScroll.layout, "center_stacked", "到着前 英語(駅番号あり・全体中央2段積み)");
  assertEq(appSoonEnScroll.inTopStack, true, "到着前 英語(上段内配置)");
  assertEq(appSoonEnScroll.suppressBottom, false, "英語到着前表示中は下段表示許可");

  const appSoonEnNoCode = LedSpec.buildTopDisplay("approach", {
    stationName: "倉賀野", nextName: "高崎", dest, isThisSideDoor: true, isScrollActive: true, approachElapsedSec: 10.2
  });
  assertEq(runsText(appSoonEnNoCode.topRuns), "Takasaki soon", "到着前 英語(駅番号なしは1行表示)");
  assertEq(appSoonEnNoCode.inTopStack, false, "到着前 英語(駅番号なしは上段2段積みしない)");

  const appDoorAgain = LedSpec.buildTopDisplay("approach", {
    stationIdx: 1, nextIdx: 2, dest, isThisSideDoor: true, isScrollActive: true, approachElapsedSec: 15.2
  });
  assertEq(runsText(appDoorAgain.topRuns), "こちら側のドアが開きます", "到着前 ドア案内再表示(15秒経過)");
  assertEq(appDoorAgain.suppressBottom, true, "開扉方向案内中は2回目以降も下段無表示");
  assertEq(LedSpec.isApproachDoorSlot("approach", 15.2), true, "isApproachDoorSlot(2回目)");

  // 表示モード切替時の上下段無表示判定
  assertEq(LedSpec.shouldBlankOnModeTransition("run", "approach"), true, "通常走行→到着前で無表示");
  assertEq(LedSpec.shouldBlankOnModeTransition("run", "terminal"), true, "通常走行→終点到着前で無表示");
  assertEq(LedSpec.shouldBlankOnModeTransition("approach", "stop"), true, "到着前→停車で無表示");
  assertEq(LedSpec.shouldBlankOnModeTransition("stop", "run"), true, "停車→走行で無表示");
  assertEq(LedSpec.shouldBlankOnModeTransition("run", "emergency"), false, "非常ブレーキ時は無表示を挟まない");
  assertEq(LedSpec.shouldBlankOnModeTransition("run", "run"), false, "同一モード継続では無表示にしない");
  assertEq(LedSpec.shouldBlankOnModeTransition("", "run"), false, "初期表示時は無表示にしない");

  // 60Hzディスプレイ同期スクロール検証（ジッター耐性・120Hz・30Hz）
  {
    let off = -105;
    let carry = 0;
    const jitterDts = [16.2, 17.1, 16.4, 16.9, 15.8, 17.5, 16.6, 16.7, 16.1, 17.2];
    for (let i = 0; i < jitterDts.length; i++) {
      const r = LedSpec.advanceScrollOffset(off, carry, jitterDts[i], 60);
      assertEq(r.movedPx, 1, `60Hzジッター検証[${i}] dt=${jitterDts[i]}ms は厳密に1ドット送り`);
      off = r.offsetPx;
      carry = r.stepCarryMs;
    }
    assertEq(off, -95, "60Hz 10フレームでちょうど10ドット移動");

    let off120 = 0;
    let carry120 = 0;
    let moved120 = 0;
    for (let i = 0; i < 20; i++) {
      const r = LedSpec.advanceScrollOffset(off120, carry120, 8.33, 60);
      off120 = r.offsetPx;
      carry120 = r.stepCarryMs;
      moved120 += r.movedPx;
    }
    assertEq(moved120, 10, "120Hz 20フレームでちょうど10ドット移動（60ドット/秒維持）");

    const r30 = LedSpec.advanceScrollOffset(0, 0, 33.33, 60);
    assertEq(r30.movedPx, 2, "30Hz 1フレームで2ドット移動（60ドット/秒維持）");
  }
}

// 4. タイミング検証（実ダイヤ代表列車＋全実列車の行先解決検証）
{
  const path = require("node:path");
  const RIDE_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
  const catalog = await Datasource.loadCatalog("data/lines.json", RIDE_DIR);
  const weekdaySrc = await Datasource.loadLineSource(catalog, { calendarId: "weekday", baseDir: RIDE_DIR });
  const holidaySrc = await Datasource.loadLineSource(catalog, { calendarId: "holiday", baseDir: RIDE_DIR });

  // 実ダイヤの全列車で行先解決と英字幅が128px以内に収まることを確認
  const allReal = [...weekdaySrc.preparedTrains, ...holidaySrc.preparedTrains];
  for (const pt of allReal) {
    const lastIdx = pt.blocks[pt.blocks.length - 1].toStation;
    const d = LedSpec.resolveDestination(pt.destinationLabel, lastIdx, pt.viaUenoTokyo);
    const w = LedFonts.measureBitmapText(`For ${d.en}`, "morio");
    assert(w <= 128, `実列車行先幅超過: ${pt.id} (${pt.destinationLabel} -> For ${d.en}) = ${w}px`);
  }

  const downLocal = weekdaySrc.preparedTrains.find(t => t.direction === "down" && t.typeLabel === "普通" && t.blocks.length >= 15);
  const upLocal = weekdaySrc.preparedTrains.find(t => t.direction === "up" && t.typeLabel === "普通" && t.blocks.length >= 15);
  const checkTrains = [downLocal, upLocal].filter(Boolean);
  let checkedBlocks = 0;
  for (const prep of checkTrains) {
    const lastStopIdx = prep.blocks[prep.blocks.length - 1].toStation;
    for (let bi = 0; bi < prep.blocks.length; bi++) {
      const blk = prep.blocks[bi];
      const stopSec = blk.arrSec - (blk.profile.earlyWaitSec || 0);
      let firstApproachSec = null;
      let firstMamonakuSec = null;
      for (let t = Math.ceil(blk.depSec); t < stopSec; t += 0.5) {
        const st = Trajectory.stateAt(prep, t);
        if (!st.active || st.phase === "停車") continue;
        const mi = LedSpec.determineLedMode(st, blk, t, lastStopIdx);
        if ((mi.mode === "approach" || mi.mode === "terminal") && firstApproachSec == null) {
          firstApproachSec = t;
        }
        if ((mi.mode === "approach" || mi.mode === "terminal") &&
            mi.approachElapsedSec >= LedSpec.TIMING.APPROACH_DOOR_INTRO_SEC &&
            firstMamonakuSec == null) {
          firstMamonakuSec = t;
        }
      }
      const leadDoor = stopSec - firstApproachSec;
      const leadMamonaku = stopSec - firstMamonakuSec;
      assert(leadDoor >= 35 && leadDoor <= 42,
        `${prep.id} block ${bi}: 開扉案内開始が停止 ${leadDoor.toFixed(1)}秒前（想定35〜42秒）`);
      assert(leadMamonaku >= 30 && leadMamonaku <= 45,
        `${prep.id} block ${bi}: まもなく開始が停止 ${leadMamonaku.toFixed(1)}秒前（実測30〜45秒）`);
      checkedBlocks++;
    }
  }
  console.log(`タイミング検証ブロック数: ${checkedBlocks} / 実列車行先検証数: ${allReal.length}（全チェック通過）`);
}

// 5. ビットマップフォント検証（16ドット欧文・8ドット2段積み・半角カタカナ・専用固定ラベル）
{
  for (const style of ["morio", "sony"]) {
    const glyphs = LedFonts.FONTS[style].glyphs;
    for (const [ch, rows] of Object.entries(glyphs)) {
      assertEq(rows.length, 16, `${style} '${ch}' 高さ16`);
      const w = rows[0].length;
      assert(w > 0, `${style} '${ch}' 幅>0`);
      for (let y = 0; y < 16; y++) {
        assertEq(rows[y].length, w, `${style} '${ch}' row ${y} 幅一致`);
      }
    }
  }

  // COMPACT_8（上段2段積み用8ドット）形状検証
  for (const [ch, rows] of Object.entries(LedFonts.COMPACT_8)) {
    assertEq(rows.length, 8, `compact8 '${ch}' 高さ8`);
    const w = rows[0].length;
    assert(w > 0, `compact8 '${ch}' 幅>0`);
    for (let y = 0; y < 8; y++) {
      assertEq(rows[y].length, w, `compact8 '${ch}' row ${y} 幅一致`);
    }
  }

  // KANA_HALF（半角カタカナ）形状検証
  for (const [ch, rows] of Object.entries(LedFonts.KANA_HALF)) {
    assertEq(rows.length, 16, `kana_half '${ch}' 高さ16`);
    const w = rows[0].length;
    assert(w > 0, `kana_half '${ch}' 幅>0`);
    for (let y = 0; y < 16; y++) {
      assertEq(rows[y].length, w, `kana_half '${ch}' row ${y} 幅一致`);
    }
  }

  // SPECIAL_GLYPHS（フルサイズ次は / 縮小次は / 小ぶり行）形状・幅差検証
  for (const [name, rows] of Object.entries(LedFonts.SPECIAL_GLYPHS)) {
    assertEq(rows.length, 16, `special '${name}' 高さ16`);
    const w = rows[0].length;
    assert(w > 0, `special '${name}' 幅>0`);
    for (let y = 0; y < 16; y++) {
      assertEq(rows[y].length, w, `special '${name}' row ${y} 幅一致`);
    }
  }
  assert(
    LedFonts.measureSpecialGlyph("tsugiha_compact") < LedFonts.measureSpecialGlyph("tsugiha_full"),
    "カタカナ用「次は」は漢字用「次は」より横幅が小さい"
  );
  assertEq(LedFonts.measureSpecialGlyph("tsugiha_full"), 32, "漢字用「次は」幅32px");
  assertEq(LedFonts.measureSpecialGlyph("tsugiha_compact"), 18, "カタカナ用「次は」幅18px");
  assertEq(LedFonts.measureSpecialGlyph("yuki_small"), 13, "行先用「行」幅13px");

  // 全駅・全案内英文に登場する文字がすべて MORIO_FIXED / SONY_SCROLL に含まれ、
  // 駅名・駅番号の英字は COMPACT_8、全駅カタカナは KANA_HALF に網羅されること
  const allEnglishStrings = [
    LedSpec.buildLineGuide(false).en,
    LedSpec.buildLineGuide(true).en,
    LedSpec.buildLineGuide(true, "takasaki").en,
    LedSpec.buildLineGuide(true, "utsunomiya").en,
    LedSpec.buildLineGuide(false, "ito").en,
    LedSpec.buildLineGuide(false, "yokosuka").en,
    LedSpec.buildLineGuide(false, "izukyu").en,
    LedSpec.buildLineGuide(false, "utsunomiya", {
      mode: "stop", hereName: "小金井", hereKm: -88.1, direction: "down",
      coreTag: "ssl", northTag: "utsunomiya", southTag: "yokosuka", typeLabel: "快速"
    }).en,
    LedSpec.buildLineGuide(false, "tokaido", {
      mode: "run", fromName: "大船", fromKm: 46.5, direction: "down",
      coreTag: "ssl", northTag: "takasaki", southTag: "tokaido", typeLabel: "特別快速"
    }).en,
    LedSpec.buildLineGuide(true, "tokaido", {
      mode: "stop", hereName: "大船", hereKm: 46.5, direction: "up",
      coreTag: "utl", northTag: "takasaki", southTag: "tokaido", typeLabel: "普通"
    }).en,
    LedSpec.buildLineGuide(true, "tokaido", {
      mode: "stop", hereName: "大船", hereKm: 46.5, direction: "up",
      coreTag: "utl", northTag: "utsunomiya", southTag: "tokaido", typeLabel: "普通"
    }).en,
    LedSpec.buildMannerGuide().en,
    LedSpec.buildAlertGuide().en,
    "Tōkaidō Line Delay"
  ];
  const allCompact8Strings = ["Next", "soon"];
  const allKanaStrings = [];
  for (const [exName, em] of Object.entries(LedSpec.EXTRA_STATION_LED_META || {})) {
    allEnglishStrings.push(em.en, `Next ${em.en}`, `For ${em.en}`, `${em.en} soon`);
    if (em.enScroll) allEnglishStrings.push(em.enScroll);
    allCompact8Strings.push(em.en);
    allKanaStrings.push(em.kana);
    const runLines = em.enRunLines || em.enLines;
    const soonLines = em.enSoonLines || em.enLines;
    if (runLines) {
      allCompact8Strings.push(runLines[0], em.code ? `${runLines[1]}(${em.code})` : runLines[1]);
      assert(LedFonts.measureCompact8Text(runLines[0]) <= 98, `COMPACT_8 折り返し1行目幅超過: "${runLines[0]}"`);
      const line2Run = em.code ? `${runLines[1]}(${em.code})` : runLines[1];
      assert(LedFonts.measureCompact8Text(line2Run) <= 98, `COMPACT_8 折り返し2行目幅超過: "${line2Run}"`);
    }
    if (soonLines) {
      allCompact8Strings.push(soonLines[0], em.code ? `${soonLines[1]}(${em.code})soon` : `${soonLines[1]} soon`);
      assert(LedFonts.measureCompact8Text(soonLines[0]) <= 124, `COMPACT_8 到着前折り返し1行目幅超過: "${soonLines[0]}"`);
      const line2Soon = em.code ? `${soonLines[1]}(${em.code})soon` : `${soonLines[1]} soon`;
      assert(LedFonts.measureCompact8Text(line2Soon) <= 124, `COMPACT_8 到着前折り返し2行目幅超過: "${line2Soon}"`);
    }
    if (em.code) {
      allEnglishStrings.push(`(${em.code})`, `(${em.code}) soon`);
      allCompact8Strings.push(`(${em.code})`, `(${em.code}) soon`);
      if (!runLines) {
        const cw = LedFonts.measureCompact8Text(em.en);
        assert(cw <= 98, `COMPACT_8 右エリア幅超過: "${em.en}" = ${cw}px > 98px`);
      }
    }
    const kw = LedFonts.measureKanaHalfText(em.kana, 1);
    assert(kw <= 102, `KANA_HALF 右エリア幅超過: "${em.kana}" = ${kw}px > 102px`);
    allEnglishStrings.push(LedSpec.buildArrivalGuide(exName, { isTerminal: false }).en);
    allEnglishStrings.push(LedSpec.buildArrivalGuide(exName, { isTerminal: true }).en);
  }
  for (let i = 0; i < LedSpec.STATION_LED_META.length; i++) {
    const m = LedSpec.STATION_LED_META[i];
    allEnglishStrings.push(m.en, `(${m.code})`, `Next ${m.en}`, `For ${m.en}`, `${m.en} soon`, `(${m.code}) soon`);
    allCompact8Strings.push(m.en, `(${m.code})`, `(${m.code}) soon`);
    allKanaStrings.push(m.kana);
    const nextI = i + 1 < LedSpec.STATION_LED_META.length ? i + 1 : null;
    allEnglishStrings.push(LedSpec.buildArrivalGuide(i, { isTerminal: false, afterNextIdx: nextI, afterNextIsTerminal: false }).en);
    allEnglishStrings.push(LedSpec.buildArrivalGuide(i, { isTerminal: true }).en);

    // 上段128px・上段2段積み右エリア98px・カタカナ右エリア102pxに収まることを検証
    for (const s of [m.en, `Next ${m.en}`, `For ${m.en}`, `${m.en} soon`]) {
      const w = LedFonts.measureBitmapText(s, "morio");
      assert(w <= 128, `上段幅超過: "${s}" = ${w}px > 128px`);
    }
    assert(LedFonts.measureCompact8Text(m.en) <= 98, `COMPACT_8 駅名幅超過: "${m.en}"`);
    assert(LedFonts.measureCompact8Text(`(${m.code})`) <= 98, `COMPACT_8 駅番号幅超過: "(${m.code})"`);
    assert(LedFonts.measureCompact8Text(`(${m.code}) soon`) <= 124, `COMPACT_8 soon幅超過: "(${m.code}) soon"`);
    assert(LedFonts.measureKanaHalfText(m.kana, 1) <= 102, `KANA_HALF 幅超過: "${m.kana}"`);
  }
  for (const [destJp, destEn] of Object.entries(LedSpec.DEST_EN_MAP)) {
    const destLines = LedSpec.DEST_EN_LINES && LedSpec.DEST_EN_LINES[destJp];
    if (destLines && destLines.length >= 2) {
      allCompact8Strings.push(`For ${destLines[0]}`, destLines[1]);
      const w1 = LedFonts.measureCompact8Text(`For ${destLines[0]}`);
      const w2 = LedFonts.measureCompact8Text(destLines[1]);
      assert(w1 <= 124 && w2 <= 124, `行先上段2行幅超過: "${destJp}" = ${w1}px / ${w2}px > 124px`);
    } else {
      allEnglishStrings.push(`For ${destEn}`);
      const w = LedFonts.measureBitmapText(`For ${destEn}`, "morio");
      assert(w <= 128, `行先上段幅超過: "For ${destEn}" = ${w}px > 128px`);
    }
  }

  const missingMorio = new Set();
  const missingSony = new Set();
  const missingCompact8 = new Set();
  const missingKana = new Set();
  for (const str of allEnglishStrings) {
    for (const ch of str) {
      if (!LedFonts.hasBitmapGlyph(ch, "morio")) missingMorio.add(ch);
      if (!LedFonts.hasBitmapGlyph(ch, "sony")) missingSony.add(ch);
    }
  }
  for (const str of allCompact8Strings) {
    for (const ch of str) {
      if (!LedFonts.hasBitmapGlyph(ch, "compact8")) missingCompact8.add(ch);
    }
  }
  for (const str of allKanaStrings) {
    for (const ch of str) {
      if (!LedFonts.hasKanaHalfGlyph(ch)) missingKana.add(ch);
    }
  }
  assertEq(missingMorio.size, 0, `MORIO_FIXED 未定義文字: ${[...missingMorio].join("")}`);
  assertEq(missingSony.size, 0, `SONY_SCROLL 未定義文字: ${[...missingSony].join("")}`);
  assertEq(missingCompact8.size, 0, `COMPACT_8 未定義文字: ${[...missingCompact8].join("")}`);
  assertEq(missingKana.size, 0, `KANA_HALF 未定義文字: ${[...missingKana].join("")}`);

  // 明朝細線保持二値化の単体確認（細い横画 alpha=110 を残し、周辺 alpha=60 を落とす）
  const w = 5, h = 5;
  const rgba = new Uint8Array(w * h * 4);
  for (let x = 0; x < w; x++) {
    rgba[(1 * w + x) * 4 + 3] = 50;
    rgba[(2 * w + x) * 4 + 3] = 110; // 細い横画ピーク
    rgba[(3 * w + x) * 4 + 3] = 50;
  }
  const mask = LedFonts.binarizeMincho16(rgba, w, h);
  assertEq(mask[2 * w + 2], 1, "binarizeMincho16 細い横画保持");
  assertEq(mask[1 * w + 2], 0, "binarizeMincho16 低アルファ除去");

  // 縦画の1ドットズレ防止（上下の強い核に引かれ、中間タイ行でも同じ列に揃う）
  {
    const vw = 5, vh = 6;
    const vRgba = new Uint8Array(vw * vh * 4);
    const setA = (x, y, a) => { vRgba[(y * vw + x) * 4 + 3] = a; };
    for (let y = 0; y < vh; y++) {
      if (y === 2 || y === 3) {
        setA(1, y, 128);
        setA(2, y, 128);
      } else {
        setA(1, y, 220);
        setA(2, y, 60);
      }
    }
    const dotMask = LedFonts.binarizeDot16(vRgba, vw, vh);
    const minchoMask = LedFonts.binarizeMincho16(vRgba, vw, vh);
    for (let y = 0; y < vh; y++) {
      assertEq(dotMask[y * vw + 1], 1, `binarizeDot16 縦画列揃い y=${y}`);
      assertEq(dotMask[y * vw + 2], 0, `binarizeDot16 縦画2ドット化防止 y=${y}`);
      assertEq(minchoMask[y * vw + 1], 1, `binarizeMincho16 縦画列揃い y=${y}`);
      assertEq(minchoMask[y * vw + 2], 0, `binarizeMincho16 縦画2ドット化防止 y=${y}`);
    }
  }

  // 2ピクセル同値プラトーで1ドットのみ点灯することを確認
  {
    const pw = 5, ph = 5;
    const pRgba = new Uint8Array(pw * ph * 4);
    for (let y = 1; y <= 3; y++) {
      pRgba[(y * pw + 1) * 4 + 3] = 130;
      pRgba[(y * pw + 2) * 4 + 3] = 130;
    }
    const pMask = LedFonts.binarizeDot16(pRgba, pw, ph);
    assertEq(pMask[2 * pw + 1] + pMask[2 * pw + 2], 1, "binarizeDot16 同値プラトー単線化");
  }

  // 横圧縮時の左右隙間バランス保持と孤立縦画保持の確認（「川」相当の3本線）
  {
    const kw = 13;
    const kBuf = new Uint8Array(kw * 16);
    for (let y = 0; y < 15; y++) {
      kBuf[y * kw + 1] = 1;
      kBuf[y * kw + 6] = 1;
      kBuf[y * kw + 11] = 1;
    }
    const shrunk = LedFonts.shrinkHorizontalPreservingStrokes(kBuf, kw, 9);
    assertEq(shrunk.width, 9, "shrinkHorizontalPreservingStrokes 指定幅縮小");
    const row5 = [];
    for (let x = 0; x < shrunk.width; x++) {
      if (shrunk.data[5 * shrunk.width + x]) row5.push(x);
    }
    assertEq(row5.length, 3, "shrinkHorizontalPreservingStrokes 3本縦線保持");
    if (row5.length === 3) {
      const gap1 = row5[1] - row5[0] - 1;
      const gap2 = row5[2] - row5[1] - 1;
      assert(Math.abs(gap1 - gap2) <= 1, `shrinkHorizontalPreservingStrokes 隙間均等 (${gap1} vs ${gap2})`);
    }
  }
}

console.log("=== E231系1000番台 車内LED 自動検証 ===");
if (failures.length) {
  console.error(`失敗: ${failures.length} 件`);
  for (const f of failures) console.error("  - " + f);
  process.exit(1);
}
console.log("違反: 0 件（文言・サイクル・タイミング・16ドットフォント全チェック通過）");
