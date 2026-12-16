/**
 * 東海道線（東京〜熱海）駅データ
 *
 * 営業キロ出典: 東海道線 (JR東日本) 駅一覧（東京起点、2026-12-16確認）
 *   https://ja.wikipedia.org/wiki/%E6%9D%B1%E6%B5%B7%E9%81%93%E7%B7%9A_(JR%E6%9D%B1%E6%97%A5%E6%9C%AC)
 *   きっぷナビ 東海道本線の営業キロ（JR時刻表2025年10月号準拠）でも小田原以西を確認
 *   https://kippu-navi.com/data/lines/%E6%9D%B1%E6%B5%B7%E9%81%93%E6%9C%AC%E7%B7%9A
 * 区間最高速度: 東京〜戸塚 110 / 戸塚〜小田原 120 / 小田原〜熱海 110 km/h（計画4.1）
 */
(function (root) {
  "use strict";

  var STATIONS = [
    { name: "東京", km: 0.0 },
    { name: "新橋", km: 1.9 },
    { name: "品川", km: 6.8 },
    { name: "川崎", km: 18.2 },
    { name: "横浜", km: 28.8 },
    { name: "戸塚", km: 40.9 },
    { name: "大船", km: 46.5 },
    { name: "藤沢", km: 51.1 },
    { name: "辻堂", km: 54.8 },
    { name: "茅ヶ崎", km: 58.6 },
    { name: "平塚", km: 63.8 },
    { name: "大磯", km: 67.8 },
    { name: "二宮", km: 73.1 },
    { name: "国府津", km: 77.7 },
    { name: "鴨宮", km: 80.8 },
    { name: "小田原", km: 83.9 },
    { name: "早川", km: 86.0 },
    { name: "根府川", km: 90.4 },
    { name: "真鶴", km: 95.8 },
    { name: "湯河原", km: 99.1 },
    { name: "熱海", km: 104.6 }
  ];

  // 駅index i と i+1 の間の最高速度 km/h
  function segmentLimitKmh(i) {
    var totsuka = 5, odawara = 15;
    if (i < totsuka) return 110;          // 東京〜戸塚
    if (i < odawara) return 120;          // 戸塚〜小田原
    return 110;                           // 小田原〜熱海
  }

  // 駅index a〜b（順不同）を走るブロックの上限速度 = 経由区間の最小値
  function blockLimitKmh(a, b) {
    var lo = Math.min(a, b), hi = Math.max(a, b), lim = Infinity;
    for (var i = lo; i < hi; i++) lim = Math.min(lim, segmentLimitKmh(i));
    return lim === Infinity ? 110 : lim;
  }

  // キロ程 -> 駅indexの連続値（等間隔表示の縦位置補間用）
  function stationFloatFromKm(km) {
    if (km <= STATIONS[0].km) return 0;
    var last = STATIONS.length - 1;
    if (km >= STATIONS[last].km) return last;
    for (var i = 0; i < last; i++) {
      if (km <= STATIONS[i + 1].km) {
        var span = STATIONS[i + 1].km - STATIONS[i].km;
        return i + (km - STATIONS[i].km) / span;
      }
    }
    return last;
  }

  var api = {
    STATIONS: STATIONS,
    segmentLimitKmh: segmentLimitKmh,
    blockLimitKmh: blockLimitKmh,
    stationFloatFromKm: stationFloatFromKm
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RideStations = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
