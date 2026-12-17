/**
 * 東海道線 E231系1000番台 車内2段式LED 文言・表示サイクル・タイミング仕様
 *
 * ブラウザ（window.RideLedSpec）と Node（module.exports）の両方で利用可能。
 */
(function (root) {
  "use strict";

  var LED_GREEN = 1;
  var LED_AMBER = 2;
  var LED_RED = 3;

  // 表示・切替タイミング定数
  var TIMING = {
    // 実車映像では停止の約30〜45秒前に「まもなく ○○」へ切替（横浜32秒 / 倉賀野42秒 / 国府津44秒）
    // 切替直前に上下段無表示（1.5秒）→ 開扉側案内（約5秒・下段無表示）→「まもなく ○○」＋下段スクロールへ移行する
    LED_APPROACH_LEAD_SEC: 40,
    MODE_TRANSITION_BLANK_MS: 1500,
    APPROACH_DOOR_INTRO_SEC: 5.0,
    MIN_ELAPSED_FROM_DEP_SEC: 12,
    // 通常走行中・停車中: 約3秒間隔（走行中は5表示1サイクルで約15秒）
    TOP_SLOT_MS: 3000,
    // 駅到着前: 各表示（ドア案内・まもなく ○○・○○ soon）約4〜6秒間隔（中央値5秒）
    APPROACH_TOP_SLOT_MS: 5000,
    // 下段スクロール: 60Hzディスプレイ同期（1フレーム1ドット移動＝60ドット/秒）
    SCROLL_REFRESH_HZ: 60,
    SCROLL_PX_PER_SEC: 60,
    SCROLL_GAP_PX: 40,
    // 和文→英文の短い間（ms）
    SCROLL_LANG_GAP_MS: 1000,
    // 停車中・到着前などの1周終了後の無表示時間（ms）
    SCROLL_PAUSE_MS: 6000,
    // 走行中の各種案内（路線案内・マナー啓発・警戒強化）1周終了後の下段無表示時間（ms）
    // 実車映像（数秒〜20秒前後）に合わせて案内ごとに休止区間を設ける
    SCROLL_RUN_IDLE_MS_LIST: [12000, 16000, 18000],
    // 将来の自動放送実装向け参照値（実車観測値、現在は未使用）
    AUTO_ANNOUNCE_REF: {
      jpLeadSec: 57,
      jpRangeSec: [50, 65],
      enLeadSec: 44,
      enRangeSec: [38, 51],
      ledRangeSec: [30, 45]
    }
  };

  // 東海道線21駅（東京〜熱海）の正規化データ
  // 順番は RideStations.STATIONS（0:東京 〜 20:熱海）と一致する
  var STATION_LED_META = [
    {
      code: "JT-01",
      name: "東京",
      stopJp: "東 京",
      kana: "トウキョウ",
      en: "Tōkyō",
      major: true,
      downExit: "left",
      upExit: "right",
      transfersJp: ["新幹線", "山手線", "京浜東北線", "中央線", "横須賀線", "総武快速線", "京葉線", "地下鉄丸ノ内線"],
      transfersEn: ["the Shinkansen", "the Yamanote line", "the Keihin-Tōhoku line", "the Chūō line", "the Yokosuka line", "the Sōbu line rapid service", "the Keiyō line", "the Marunouchi line"]
    },
    {
      code: "JT-02",
      name: "新橋",
      stopJp: "新 橋",
      kana: "シンバシ",
      en: "Shimbashi",
      major: false,
      downExit: "right",
      upExit: "right",
      transfersJp: ["山手線", "京浜東北線", "地下鉄銀座線", "都営地下鉄浅草線", "ゆりかもめ"],
      transfersEn: ["the Yamanote line", "the Keihin-Tōhoku line", "the Ginza line", "the Asakusa line", "the Yurikamome line"]
    },
    {
      code: "JT-03",
      name: "品川",
      stopJp: "品 川",
      kana: "シナガワ",
      en: "Shinagawa",
      major: true,
      downExit: "right",
      upExit: "left",
      transfersJp: ["新幹線", "山手線", "京浜東北線", "横須賀線", "京急線"],
      transfersEn: ["the Shinkansen", "the Yamanote line", "the Keihin-Tōhoku line", "the Yokosuka line", "the Keikyū line"]
    },
    {
      code: "JT-04",
      name: "川崎",
      stopJp: "川 崎",
      kana: "カワサキ",
      en: "Kawasaki",
      major: true,
      downExit: "right",
      upExit: "left",
      transfersJp: ["南武線"],
      transfersEn: ["the Nambu line"]
    },
    {
      code: "JT-05",
      name: "横浜",
      stopJp: "横 浜",
      kana: "ヨコハマ",
      en: "Yokohama",
      major: true,
      downExit: "right",
      upExit: "left",
      transfersJp: ["京浜東北線", "根岸線", "横須賀線", "横浜線", "横浜市営地下鉄ブルーライン", "東急東横線", "みなとみらい線", "京急線", "相鉄線"],
      transfersEn: ["the Keihin-Tōhoku line", "the Negishi line", "the Yokosuka line", "the Yokohama line", "the Yokohama Municipal Subway Blue line", "the Tōkyū Tōyoko line", "the Minatomirai line", "the Keikyū line", "the Sōtetsu line"]
    },
    {
      code: "JT-06",
      name: "戸塚",
      stopJp: "戸 塚",
      kana: "トツカ",
      en: "Totsuka",
      major: true,
      downExit: "right",
      upExit: "left",
      transfersJp: ["横須賀線", "横浜市営地下鉄ブルーライン"],
      transfersEn: ["the Yokosuka line", "the Yokohama Municipal Subway Blue line"]
    },
    {
      code: "JT-07",
      name: "大船",
      stopJp: "大 船",
      kana: "オオフナ",
      en: "Ōfuna",
      major: true,
      downExit: "right",
      upExit: "left",
      transfersJp: ["横須賀線", "根岸線", "湘南モノレール"],
      transfersEn: ["the Yokosuka line", "the Negishi line", "the Shōnan Monorail line"]
    },
    {
      code: "JT-08",
      name: "藤沢",
      stopJp: "藤 沢",
      kana: "フジサワ",
      en: "Fujisawa",
      major: true,
      downExit: "right",
      upExit: "left",
      transfersJp: ["小田急江ノ島線", "江ノ島電鉄線"],
      transfersEn: ["the Odakyū Enoshima line", "the Enoshima Electric Railway line"]
    },
    {
      code: "JT-09",
      name: "辻堂",
      stopJp: "辻 堂",
      kana: "ツジドウ",
      en: "Tsujidō",
      major: false,
      downExit: "right",
      upExit: "left",
      transfersJp: [],
      transfersEn: []
    },
    {
      code: "JT-10",
      name: "茅ヶ崎",
      stopJp: "茅ヶ崎",
      kana: "チガサキ",
      en: "Chigasaki",
      major: true,
      downExit: "right",
      upExit: "left",
      transfersJp: ["相模線"],
      transfersEn: ["the Sagami line"]
    },
    {
      code: "JT-11",
      name: "平塚",
      stopJp: "平 塚",
      kana: "ヒラツカ",
      en: "Hiratsuka",
      major: true,
      downExit: "right",
      upExit: "left",
      transfersJp: [],
      transfersEn: []
    },
    {
      code: "JT-12",
      name: "大磯",
      stopJp: "大 磯",
      kana: "オオイソ",
      en: "Ōiso",
      major: false,
      downExit: "right",
      upExit: "left",
      transfersJp: [],
      transfersEn: []
    },
    {
      code: "JT-13",
      name: "二宮",
      stopJp: "二 宮",
      kana: "ニノミヤ",
      en: "Ninomiya",
      major: false,
      downExit: "right",
      upExit: "left",
      transfersJp: [],
      transfersEn: []
    },
    {
      code: "JT-14",
      name: "国府津",
      stopJp: "国府津",
      kana: "コウヅ",
      en: "Kōzu",
      major: true,
      downExit: "right",
      upExit: "left",
      transfersJp: ["御殿場線"],
      transfersEn: ["the Gotemba line"]
    },
    {
      code: "JT-15",
      name: "鴨宮",
      stopJp: "鴨 宮",
      kana: "カモノミヤ",
      en: "Kamonomiya",
      major: false,
      downExit: "right",
      upExit: "left",
      transfersJp: [],
      transfersEn: []
    },
    {
      code: "JT-16",
      name: "小田原",
      stopJp: "小田原",
      kana: "オダワラ",
      en: "Odawara",
      major: true,
      downExit: "right",
      upExit: "left",
      transfersJp: ["新幹線", "小田急線", "箱根登山線", "大雄山線"],
      transfersEn: ["the Shinkansen", "the Odakyū line", "the Hakone Tozan line", "the Daiyūzan line"]
    },
    {
      code: "JT-17",
      name: "早川",
      stopJp: "早 川",
      kana: "ハヤカワ",
      en: "Hayakawa",
      major: false,
      downExit: "right",
      upExit: "left",
      transfersJp: [],
      transfersEn: []
    },
    {
      code: "JT-18",
      name: "根府川",
      stopJp: "根府川",
      kana: "ネブカワ",
      en: "Nebukawa",
      major: false,
      downExit: "right",
      upExit: "left",
      transfersJp: [],
      transfersEn: []
    },
    {
      code: "JT-19",
      name: "真鶴",
      stopJp: "真 鶴",
      kana: "マナヅル",
      en: "Manazuru",
      major: false,
      downExit: "right",
      upExit: "left",
      transfersJp: [],
      transfersEn: []
    },
    {
      code: "JT-20",
      name: "湯河原",
      stopJp: "湯河原",
      kana: "ユガワラ",
      en: "Yugawara",
      major: false,
      downExit: "right",
      upExit: "left",
      transfersJp: [],
      transfersEn: []
    },
    {
      code: "JT-21",
      name: "熱海",
      stopJp: "熱 海",
      kana: "アタミ",
      en: "Atami",
      major: true,
      downExit: "left",
      upExit: "right",
      transfersJp: ["新幹線", "伊東線", "東海道線 三島・沼津方面"],
      transfersEn: ["the Shinkansen", "the Itō line", "the Tōkaidō line for Mishima and Numazu"]
    }
  ];

  // 地図外直通区間（上野東京ライン・高崎線・宇都宮線・伊東線・伊豆急行線・沼津・新宿等）の駅メタデータ
  var EXTRA_STATION_LED_META = {
    "上野": { code: "JU-02", name: "上野", stopJp: "上 野", kana: "ウエノ", en: "Ueno", major: true, downExit: "left", upExit: "right", transfersJp: ["新幹線", "山手線", "京浜東北線", "常磐線", "地下鉄銀座線", "地下鉄日比谷線"], transfersEn: ["the Shinkansen", "the Yamanote line", "the Keihin-Tōhoku line", "the Jōban line", "the Ginza line", "the Hibiya line"] },
    "尾久": { code: "JU-03", name: "尾久", stopJp: "尾 久", kana: "オク", en: "Oku", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "赤羽": { code: "JU-04", name: "赤羽", stopJp: "赤 羽", kana: "アカバネ", en: "Akabane", major: true, downExit: "right", upExit: "left", transfersJp: ["京浜東北線", "埼京線", "湘南新宿ライン"], transfersEn: ["the Keihin-Tōhoku line", "the Saikyō line", "the Shōnan-Shinjuku line"] },
    "浦和": { code: "JU-05", name: "浦和", stopJp: "浦 和", kana: "ウラワ", en: "Urawa", major: true, downExit: "right", upExit: "left", transfersJp: ["京浜東北線"], transfersEn: ["the Keihin-Tōhoku line"] },
    "さいたま新都心": { code: "JU-06", name: "さいたま新都心", stopJp: "さいたま新都心", kana: "サイタマシントシン", en: "Saitama-Shintoshin", enRunLines: ["Saitama-Shin", "toshin"], enSoonLines: ["Saitama-Shinto", "shin"], major: false, downExit: "right", upExit: "left", transfersJp: ["京浜東北線"], transfersEn: ["the Keihin-Tōhoku line"] },
    "大宮": { code: "JU-07", name: "大宮", stopJp: "大 宮", kana: "オオミヤ", en: "Ōmiya", major: true, downExit: "right", upExit: "left", transfersJp: ["新幹線", "京浜東北線", "高崎線", "宇都宮線", "埼京線", "川越線", "東武アーバンパークライン", "ニューシャトル"], transfersEn: ["the Shinkansen", "the Keihin-Tōhoku line", "the Takasaki line", "the Utsunomiya line", "the Saikyō line", "the Kawagoe line", "the Tōbu Urban Park line", "the New Shuttle"] },
    "宮原": { code: "", name: "宮原", stopJp: "宮 原", kana: "ミヤハラ", en: "Miyahara", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "上尾": { code: "", name: "上尾", stopJp: "上 尾", kana: "アゲオ", en: "Ageo", major: true, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "北上尾": { code: "", name: "北上尾", stopJp: "北上尾", kana: "キタアゲオ", en: "Kita-Ageo", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "桶川": { code: "", name: "桶川", stopJp: "桶 川", kana: "オケガワ", en: "Okegawa", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "北本": { code: "", name: "北本", stopJp: "北 本", kana: "キタモト", en: "Kitamoto", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "鴻巣": { code: "", name: "鴻巣", stopJp: "鴻 巣", kana: "コウノス", en: "Kōnosu", major: true, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "北鴻巣": { code: "", name: "北鴻巣", stopJp: "北鴻巣", kana: "キタコウノス", en: "Kita-Kōnosu", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "吹上": { code: "", name: "吹上", stopJp: "吹 上", kana: "フキアゲ", en: "Fukiage", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "行田": { code: "", name: "行田", stopJp: "行 田", kana: "ギョウダ", en: "Gyōda", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "熊谷": { code: "", name: "熊谷", stopJp: "熊 谷", kana: "クマガヤ", en: "Kumagaya", major: true, downExit: "right", upExit: "left", transfersJp: ["新幹線", "秩父鉄道線"], transfersEn: ["the Shinkansen", "the Chichibu Railway line"] },
    "籠原": { code: "", name: "籠原", stopJp: "籠 原", kana: "カゴハラ", en: "Kagohara", major: true, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "深谷": { code: "", name: "深谷", stopJp: "深 谷", kana: "フカヤ", en: "Fukaya", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "岡部": { code: "", name: "岡部", stopJp: "岡 部", kana: "オカベ", en: "Okabe", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "本庄": { code: "", name: "本庄", stopJp: "本 庄", kana: "ホンジョウ", en: "Honjō", major: true, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "神保原": { code: "", name: "神保原", stopJp: "神保原", kana: "ジンボハラ", en: "Jimbohara", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "新町": { code: "", name: "新町", stopJp: "新 町", kana: "シンマチ", en: "Shimmachi", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "倉賀野": { code: "", name: "倉賀野", stopJp: "倉賀野", kana: "クラガノ", en: "Kuragano", major: false, downExit: "right", upExit: "left", transfersJp: ["八高線"], transfersEn: ["the Hachikō line"] },
    "高崎": { code: "", name: "高崎", stopJp: "高 崎", kana: "タカサキ", en: "Takasaki", major: true, downExit: "right", upExit: "left", transfersJp: ["新幹線", "上越線", "両毛線", "吾妻線", "信越線", "八高線", "上信電鉄線"], transfersEn: ["the Shinkansen", "the Jōetsu line", "the Ryōmō line", "the Agatsuma line", "the Shin-etsu line", "the Hachikō line", "the Jōshin line"] },
    "高崎問屋町": { code: "", name: "高崎問屋町", stopJp: "高崎問屋町", kana: "タカサキトンヤマチ", en: "Takasakitonyamachi", enLines: ["Takasakito", "nyamachi"], major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "井野": { code: "", name: "井野", stopJp: "井 野", kana: "イノ", en: "Ino", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "新前橋": { code: "", name: "新前橋", stopJp: "新前橋", kana: "シンマエバシ", en: "Shin-Maebashi", major: true, downExit: "right", upExit: "left", transfersJp: ["上越線", "吾妻線"], transfersEn: ["the Jōetsu line", "the Agatsuma line"] },
    "前橋": { code: "", name: "前橋", stopJp: "前 橋", kana: "マエバシ", en: "Maebashi", major: true, downExit: "left", upExit: "right", transfersJp: ["両毛線"], transfersEn: ["the Ryōmō line"] },
    "群馬総社": { code: "", name: "群馬総社", stopJp: "群馬総社", kana: "グンマソウジャ", en: "Gumma-Sōja", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "八木原": { code: "", name: "八木原", stopJp: "八木原", kana: "ヤギハラ", en: "Yagihara", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "渋川": { code: "", name: "渋川", stopJp: "渋 川", kana: "シブカワ", en: "Shibukawa", major: true, downExit: "right", upExit: "left", transfersJp: ["吾妻線"], transfersEn: ["the Agatsuma line"] },
    "敷島": { code: "", name: "敷島", stopJp: "敷 島", kana: "シキシマ", en: "Shikishima", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "津久田": { code: "", name: "津久田", stopJp: "津久田", kana: "ツクダ", en: "Tsukuda", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "岩本": { code: "", name: "岩本", stopJp: "岩 本", kana: "イワモト", en: "Iwamoto", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "沼田": { code: "", name: "沼田", stopJp: "沼 田", kana: "ヌマタ", en: "Numata", major: true, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "後閑": { code: "", name: "後閑", stopJp: "後 閑", kana: "ゴカン", en: "Gokan", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "上牧": { code: "", name: "上牧", stopJp: "上 牧", kana: "カミモク", en: "Kamimoku", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "水上": { code: "", name: "水上", stopJp: "水 上", kana: "ミナカミ", en: "Minakami", major: true, downExit: "left", upExit: "right", transfersJp: ["上越線長岡方面"], transfersEn: ["the Jōetsu line for Nagaoka"] },
    "土呂": { code: "", name: "土呂", stopJp: "土 呂", kana: "トロ", en: "Toro", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "東大宮": { code: "", name: "東大宮", stopJp: "東大宮", kana: "ヒガシオオミヤ", en: "Higashi-Ōmiya", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "蓮田": { code: "", name: "蓮田", stopJp: "蓮 田", kana: "ハスダ", en: "Hasuda", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "白岡": { code: "", name: "白岡", stopJp: "白 岡", kana: "シラオカ", en: "Shiraoka", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "新白岡": { code: "", name: "新白岡", stopJp: "新白岡", kana: "シンシラオカ", en: "Shin-Shiraoka", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "久喜": { code: "", name: "久喜", stopJp: "久 喜", kana: "クキ", en: "Kuki", major: true, downExit: "left", upExit: "left", transfersJp: ["東武伊勢崎線"], transfersEn: ["the Tōbu Isesaki line"] },
    "東鷲宮": { code: "", name: "東鷲宮", stopJp: "東鷲宮", kana: "ヒガシワシノミヤ", en: "Higashi-Washinomiya", enLines: ["Higashi-", "Washinomiya"], major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "栗橋": { code: "", name: "栗橋", stopJp: "栗 橋", kana: "クリハシ", en: "Kurihashi", major: false, downExit: "left", upExit: "left", transfersJp: ["東武日光線"], transfersEn: ["the Tōbu Nikkō line"] },
    "古河": { code: "", name: "古河", stopJp: "古 河", kana: "コガ", en: "Koga", major: true, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "野木": { code: "", name: "野木", stopJp: "野 木", kana: "ノギ", en: "Nogi", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "間々田": { code: "", name: "間々田", stopJp: "間々田", kana: "ママダ", en: "Mamada", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "小山": { code: "", name: "小山", stopJp: "小 山", kana: "オヤマ", en: "Oyama", major: true, downExit: "right", upExit: "left", transfersJp: ["新幹線", "両毛線", "水戸線"], transfersEn: ["the Shinkansen", "the Ryōmō line", "the Mito line"] },
    "小金井": { code: "", name: "小金井", stopJp: "小金井", kana: "コガネイ", en: "Koganei", major: true, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "自治医大": { code: "", name: "自治医大", stopJp: "自治医大", kana: "ジチイダイ", en: "Jichi Medical University", enScroll: "Jichi Medical Univ.", enLines: ["Jichi Medical", "University"], major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "石橋": { code: "", name: "石橋", stopJp: "石 橋", kana: "イシバシ", en: "Ishibashi", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "雀宮": { code: "", name: "雀宮", stopJp: "雀 宮", kana: "スズメノミヤ", en: "Suzumenomiya", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "宇都宮": { code: "", name: "宇都宮", stopJp: "宇都宮", kana: "ウツノミヤ", en: "Utsunomiya", major: true, downExit: "right", upExit: "left", transfersJp: ["新幹線", "日光線", "ライトライン"], transfersEn: ["the Shinkansen", "the Nikkō line", "the Lightline"] },
    "岡本": { code: "", name: "岡本", stopJp: "岡 本", kana: "オカモト", en: "Okamoto", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "宝積寺": { code: "", name: "宝積寺", stopJp: "宝積寺", kana: "ホウシャクジ", en: "Hōshakuji", major: true, downExit: "right", upExit: "left", transfersJp: ["烏山線"], transfersEn: ["the Karasuyama line"] },
    "氏家": { code: "", name: "氏家", stopJp: "氏 家", kana: "ウジイエ", en: "Ujiie", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "蒲須坂": { code: "", name: "蒲須坂", stopJp: "蒲須坂", kana: "カマスサカ", en: "Kamasusaka", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "片岡": { code: "", name: "片岡", stopJp: "片 岡", kana: "カタオカ", en: "Kataoka", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "矢板": { code: "", name: "矢板", stopJp: "矢 板", kana: "ヤイタ", en: "Yaita", major: true, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "野崎": { code: "", name: "野崎", stopJp: "野 崎", kana: "ノザキ", en: "Nozaki", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "西那須野": { code: "", name: "西那須野", stopJp: "西那須野", kana: "ニシナスノ", en: "Nishi-Nasuno", major: true, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "那須塩原": { code: "", name: "那須塩原", stopJp: "那須塩原", kana: "ナスシオバラ", en: "Nasushiobara", major: true, downExit: "left", upExit: "left", transfersJp: ["新幹線"], transfersEn: ["the Shinkansen"] },
    "黒磯": { code: "", name: "黒磯", stopJp: "黒 磯", kana: "クロイソ", en: "Kuroiso", major: true, downExit: "left", upExit: "right", transfersJp: ["東北本線白河方面"], transfersEn: ["the Tōhoku line for Shirakawa"] },
    "来宮": { code: "JT-22", name: "来宮", stopJp: "来 宮", kana: "キノミヤ", en: "Kinomiya", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "伊豆多賀": { code: "JT-23", name: "伊豆多賀", stopJp: "伊豆多賀", kana: "イズタガ", en: "Izu-Taga", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "網代": { code: "JT-24", name: "網代", stopJp: "網 代", kana: "アジロ", en: "Ajiro", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "宇佐美": { code: "JT-25", name: "宇佐美", stopJp: "宇佐美", kana: "ウサミ", en: "Usami", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "伊東": { code: "JT-26", name: "伊東", stopJp: "伊 東", kana: "イトウ", en: "Itō", major: true, downExit: "left", upExit: "right", transfersJp: ["伊豆急行線"], transfersEn: ["the Izukyū line"] },
    "南伊東": { code: "IZ-02", name: "南伊東", stopJp: "南伊東", kana: "ミナミイトウ", en: "Minami-Itō", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "川奈": { code: "IZ-03", name: "川奈", stopJp: "川 奈", kana: "カワナ", en: "Kawana", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "富戸": { code: "IZ-04", name: "富戸", stopJp: "富 戸", kana: "フト", en: "Futo", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "城ケ崎海岸": { code: "IZ-05", name: "城ケ崎海岸", stopJp: "城ケ崎海岸", kana: "ジョウガサキカイガン", en: "Jōgasaki-Kaigan", major: false, downExit: "left", upExit: "right", transfersJp: [], transfersEn: [] },
    "伊豆高原": { code: "IZ-06", name: "伊豆高原", stopJp: "伊豆高原", kana: "イズコウゲン", en: "Izu-Kōgen", major: true, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "伊豆大川": { code: "IZ-07", name: "伊豆大川", stopJp: "伊豆大川", kana: "イズオオカワ", en: "Izu-Ōkawa", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "伊豆北川": { code: "IZ-08", name: "伊豆北川", stopJp: "伊豆北川", kana: "イズホッカワ", en: "Izu-Hokkawa", major: false, downExit: "left", upExit: "right", transfersJp: [], transfersEn: [] },
    "伊豆熱川": { code: "IZ-09", name: "伊豆熱川", stopJp: "伊豆熱川", kana: "イズアタガワ", en: "Izu-Atagawa", major: true, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "片瀬白田": { code: "IZ-10", name: "片瀬白田", stopJp: "片瀬白田", kana: "カタセシラタ", en: "Katase-Shirata", major: false, downExit: "left", upExit: "right", transfersJp: [], transfersEn: [] },
    "伊豆稲取": { code: "IZ-11", name: "伊豆稲取", stopJp: "伊豆稲取", kana: "イズイナトリ", en: "Izu-Inatori", major: true, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "今井浜海岸": { code: "IZ-12", name: "今井浜海岸", stopJp: "今井浜海岸", kana: "イマイハマカイガン", en: "Imaihama-Kaigan", major: false, downExit: "left", upExit: "right", transfersJp: [], transfersEn: [] },
    "河津": { code: "IZ-13", name: "河津", stopJp: "河 津", kana: "カワヅ", en: "Kawazu", major: true, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "稲梓": { code: "IZ-14", name: "稲梓", stopJp: "稲 梓", kana: "イナズサ", en: "Inazusa", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "蓮台寺": { code: "IZ-15", name: "蓮台寺", stopJp: "蓮台寺", kana: "レンダイジ", en: "Rendaiji", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "伊豆急下田": { code: "IZ-16", name: "伊豆急下田", stopJp: "伊豆急下田", kana: "イズキュウシモダ", en: "Izukyū-Shimoda", major: true, downExit: "left", upExit: "right", transfersJp: [], transfersEn: [] },
    // 函南〜沼津（JR東海区間：CA-01〜CA-03）は実車E231系LED映像で沼津(CA-03)確認済み
    "函南": { code: "CA-01", name: "函南", stopJp: "函 南", kana: "カンナミ", en: "Kannami", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "三島": { code: "CA-02", name: "三島", stopJp: "三 島", kana: "ミシマ", en: "Mishima", major: true, downExit: "right", upExit: "left", transfersJp: ["新幹線", "伊豆箱根鉄道線"], transfersEn: ["the Shinkansen", "the Izuhakone-Tetsudō line"] },
    "沼津": { code: "CA-03", name: "沼津", stopJp: "沼 津", kana: "ヌマヅ", en: "Numazu", major: true, downExit: "left", upExit: "right", transfersJp: ["東海道線 富士・静岡方面", "御殿場線"], transfersEn: ["the Tōkaidō line for Fuji and Shizuoka", "the Gotemba line"] },
    "池袋": { code: "JS-21", name: "池袋", stopJp: "池 袋", kana: "イケブクロ", en: "Ikebukuro", major: true, downExit: "right", upExit: "left", transfersJp: ["山手線", "埼京線", "東武東上線", "西武池袋線", "地下鉄丸ノ内線", "地下鉄有楽町線", "地下鉄副都心線"], transfersEn: ["the Yamanote line", "the Saikyō line", "the Tōbu-Tōjō line", "the Seibu-Ikebukuro line", "the Marunouchi subway line", "the Yūrakuchō subway line", "the Fukutoshin subway line"] },
    "新宿": { code: "JS-20", name: "新宿", stopJp: "新 宿", kana: "シンジュク", en: "Shinjuku", major: true, downExit: "right", upExit: "left", transfersJp: ["山手線", "中央線", "小田急線", "京王線", "地下鉄丸ノ内線", "都営地下鉄新宿線", "都営地下鉄大江戸線"], transfersEn: ["the Yamanote line", "the Chūō line", "the Odakyū line", "the Keiō line", "the Marunouchi subway line", "the Shinjuku subway line", "the Ōedo subway line"] },
    "渋谷": { code: "JS-19", name: "渋谷", stopJp: "渋 谷", kana: "シブヤ", en: "Shibuya", major: true, downExit: "right", upExit: "left", transfersJp: ["山手線", "東急東横線", "東急田園都市線", "京王井の頭線", "地下鉄銀座線", "地下鉄半蔵門線", "地下鉄副都心線"], transfersEn: ["the Yamanote line", "the Tōkyū-Tōyoko line", "the Tōkyū-Den-En-Toshi line", "the Keiō-Inokashira line", "the Ginza subway line", "the Hanzōmon subway line", "the Fukutoshin subway line"] },
    "恵比寿": { code: "JS-18", name: "恵比寿", stopJp: "恵比寿", kana: "エビス", en: "Ebisu", major: false, downExit: "right", upExit: "left", transfersJp: ["山手線", "地下鉄日比谷線"], transfersEn: ["the Yamanote line", "the Hibiya subway line"] },
    "大崎": { code: "JS-17", name: "大崎", stopJp: "大 崎", kana: "オオサキ", en: "Ōsaki", major: true, downExit: "right", upExit: "left", transfersJp: ["山手線", "東京臨海高速鉄道りんかい線"], transfersEn: ["the Yamanote line", "the Tōkyō-Rinkai-Kōsoku-Tetsudō-Rinkai line"] },
    "武蔵小杉": { code: "JS-15", name: "武蔵小杉", stopJp: "武蔵小杉", kana: "ムサシコスギ", en: "Musashi-Kosugi", major: true, downExit: "right", upExit: "left", transfersJp: ["南武線", "相鉄線 羽沢横浜国大方面", "東急東横線", "東急目黒線"], transfersEn: ["the Nambu line", "the Sōtetsu line for Hazawa Yokohama-kokudai", "the Tōkyū-Tōyoko line", "the Tōkyū-Meguro line"] },
    "北鎌倉": { code: "JO-08", name: "北鎌倉", stopJp: "北鎌倉", kana: "キタカマクラ", en: "Kita-Kamakura", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "鎌倉": { code: "JO-07", name: "鎌倉", stopJp: "鎌 倉", kana: "カマクラ", en: "Kamakura", major: true, downExit: "right", upExit: "left", transfersJp: ["江ノ島電鉄線"], transfersEn: ["the Enoshima-Dentetsu line"] },
    "逗子": { code: "JO-06", name: "逗子", stopJp: "逗 子", kana: "ズシ", en: "Zushi", major: true, downExit: "left", upExit: "right", transfersJp: ["横須賀線 横須賀・久里浜方面"], transfersEn: ["the Yokosuka line for Yokosuka and Kurihama"] },
    "東逗子": { code: "JO-05", name: "東逗子", stopJp: "東逗子", kana: "ヒガシズシ", en: "Higashi-Zushi", major: false, downExit: "left", upExit: "left", transfersJp: [], transfersEn: [] },
    "田浦": { code: "JO-04", name: "田浦", stopJp: "田 浦", kana: "タウラ", en: "Taura", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "横須賀": { code: "JO-03", name: "横須賀", stopJp: "横須賀", kana: "ヨコスカ", en: "Yokosuka", major: true, downExit: "left", upExit: "right", transfersJp: [], transfersEn: [] },
    "衣笠": { code: "JO-02", name: "衣笠", stopJp: "衣 笠", kana: "キヌガサ", en: "Kinugasa", major: false, downExit: "right", upExit: "left", transfersJp: [], transfersEn: [] },
    "久里浜": { code: "JO-01", name: "久里浜", stopJp: "久里浜", kana: "クリハマ", en: "Kurihama", major: true, downExit: "left", upExit: "right", transfersJp: [], transfersEn: [] },
    "出雲市": { code: "", name: "出雲市", stopJp: "出雲市", kana: "イズモシ", en: "Izumoshi", major: true, downExit: "left", upExit: "right", transfersJp: [], transfersEn: [] },
    "高松": { code: "", name: "高松", stopJp: "高 松", kana: "タカマツ", en: "Takamatsu", major: true, downExit: "left", upExit: "right", transfersJp: [], transfersEn: [] }
  };

  var STATION_LED_META_BY_NAME = Object.create(null);
  for (var _si = 0; _si < STATION_LED_META.length; _si++) {
    STATION_LED_META_BY_NAME[STATION_LED_META[_si].name] = STATION_LED_META[_si];
  }

  function getStationMeta(ref) {
    if (ref == null) return STATION_LED_META[0];
    if (typeof ref === "number") {
      return STATION_LED_META[ref] || STATION_LED_META[0];
    }
    var name = String(ref).trim();
    if (STATION_LED_META_BY_NAME[name]) return STATION_LED_META_BY_NAME[name];
    if (EXTRA_STATION_LED_META[name]) return EXTRA_STATION_LED_META[name];
    var stopJp = name.length === 2 ? (name[0] + " " + name[1]) : name;
    var en = DEST_EN_MAP[name] || name;
    return {
      code: "",
      name: name,
      stopJp: stopJp,
      kana: name,
      en: en,
      major: false,
      downExit: "right",
      upExit: "left",
      transfersJp: [],
      transfersEn: []
    };
  }

  // 東海道線外を含む主な行先の英字表記（長音記号付き）
  var DEST_EN_MAP = {
    "東京": "Tōkyō",
    "品川": "Shinagawa",
    "横浜": "Yokohama",
    "大船": "Ōfuna",
    "二宮": "Ninomiya",
    "平塚": "Hiratsuka",
    "国府津": "Kōzu",
    "小田原": "Odawara",
    "熱海": "Atami",
    "沼津": "Numazu",
    "伊東": "Itō",
    "伊豆高原": "Izu-Kōgen",
    "伊豆急下田": "Izukyū-Shimoda",
    "修善寺": "Shuzenji",
    "出雲市": "Izumoshi",
    "高松": "Takamatsu",
    "上野": "Ueno",
    "赤羽": "Akabane",
    "浦和": "Urawa",
    "大宮": "Ōmiya",
    "鴻巣": "Kōnosu",
    "深谷": "Fukaya",
    "本庄": "Honjō",
    "渋川": "Shibukawa",
    "水上": "Minakami",
    "小金井": "Koganei",
    "宇都宮": "Utsunomiya",
    "黒磯": "Kuroiso",
    "古河": "Koga",
    "久喜": "Kuki",
    "栗橋": "Kurihashi",
    "小山": "Oyama",
    "熊谷": "Kumagaya",
    "籠原": "Kagohara",
    "高崎": "Takasaki",
    "新前橋": "Shin-Maebashi",
    "前橋": "Maebashi",
    "新宿": "Shinjuku",
    "池袋": "Ikebukuro",
    "鎌倉": "Kamakura",
    "逗子": "Zushi",
    "横須賀": "Yokosuka",
    "久里浜": "Kurihama",
    "高尾": "Takao",
    "日立": "Hitachi",
    "烏山": "Karasuyama",
    "日光": "Nikkō",
    "東武日光": "Tōbu-Nikkō",
    "鬼怒川温泉": "Kinugawa-onsen",
    "大前": "Ōmae",
    "伊勢崎": "Isesaki",
    "桐生": "Kiryū",
    "長野原草津口": "Naganohara-Kusatsuguchi",
    "万座・鹿沢口": "Manza-Kazawaguchi",
    "吉川美南": "Yoshikawaminami",
    "足利": "Ashikaga",
    "成田": "Narita",
    "西船橋": "Nishi-Funabashi",
    "勝田": "Katsuta",
    "十日町": "Tōkamachi"
  };

  var DEST_EN_LINES = {
    "長野原草津口": ["Naganohara-", "Kusatsuguchi"],
    "万座・鹿沢口": ["Manza-", "Kazawaguchi"]
  };

  function resolveDestination(destinationLabel, lastStopIdx, explicitViaUenoTokyo) {
    var raw = String(destinationLabel || "").trim();
    var viaUenoTokyo = (typeof explicitViaUenoTokyo === "boolean")
      ? explicitViaUenoTokyo
      : /大宮|上野|宇都宮|高崎|籠原|小金井|古河|前橋|新前橋/.test(raw);
    var stripped = raw.replace(/方面$/, "").replace(/行き?$/, "").trim();
    var clean = (stripped && !DEST_EN_MAP[stripped] && !EXTRA_STATION_LED_META[stripped])
      ? stripped.replace(/・.*$/, "").trim()
      : stripped;
    if (!clean && lastStopIdx != null && STATION_LED_META[lastStopIdx]) {
      clean = STATION_LED_META[lastStopIdx].name;
    }
    var en = DEST_EN_MAP[clean];
    if (!en && EXTRA_STATION_LED_META[clean]) {
      en = EXTRA_STATION_LED_META[clean].en;
    }
    if (!en) {
      for (var i = 0; i < STATION_LED_META.length; i++) {
        if (STATION_LED_META[i].name === clean) {
          en = STATION_LED_META[i].en;
          break;
        }
      }
    }
    return {
      jp: clean || "熱海",
      en: en || clean || "Atami",
      viaUenoTokyo: viaUenoTokyo
    };
  }

  // 乗換案内テキスト（和文・英文）
  function formatTransfersJp(list) {
    if (!list || !list.length) return "";
    return list.join("、") + "はお乗り換えです。";
  }

  function formatTransfersEn(list) {
    if (!list || !list.length) return "";
    if (list.length === 1) {
      return "Please change here for " + list[0] + ".";
    }
    return "Please change here for " + list.slice(0, -1).join(", ") + " and " + list[list.length - 1] + ".";
  }

  var LINE_DEFS = {
    tokaido: { jp: "東海道線", en: "Tōkaidō line" },
    utl: { jp: "上野東京ライン", en: "Ueno-Tōkyō line" },
    ssl: { jp: "湘南新宿ライン", en: "Shōnan-Shinjuku line" },
    takasaki: { jp: "高崎線", en: "Takasaki line" },
    utsunomiya: { jp: "宇都宮線", en: "Utsunomiya line" },
    yokosuka: { jp: "横須賀線", en: "Yokosuka line" },
    ito: { jp: "伊東線", en: "Itō line" },
    izukyu: { jp: "伊豆急行線", en: "Izukyū line" }
  };

  var UTL_NORTH_SWITCH_KM = -30.3;
  var SSL_SOUTH_SWITCH_KM = 46.5;
  var ITO_START_KM = 104.6;
  var IZUKYU_START_KM = 121.5;

  function resolveRapidKind(typeLabel) {
    if (typeLabel === "特別快速") return { jp: "特別快速", en: "special rapid" };
    if (typeLabel === "快速") return { jp: "快速", en: "rapid" };
    return null;
  }

  function formatLineGuide(spec) {
    var baseJp = spec.baseJp;
    var baseEn = spec.baseEn;
    var viaJp = spec.viaJp || "";
    var viaEn = spec.viaEn || "";
    var rapid = spec.rapid || null;
    var extraJp = spec.extraJp || "";
    var extraEn = spec.extraEn || "";

    var jpHighlight = viaJp ? (baseJp + "、" + viaJp) : baseJp;
    var jpParts = ["この電車は、", jpHighlight];
    var jpRuns = [
      { text: "この電車は、", color: LED_GREEN },
      { text: jpHighlight, color: LED_AMBER }
    ];
    if (rapid) {
      jpParts.push("、", rapid.jp);
      jpRuns.push({ text: "、", color: LED_GREEN });
      jpRuns.push({ text: rapid.jp, color: LED_RED });
    }
    jpParts.push("です。");
    jpRuns.push({ text: "です。", color: LED_GREEN });
    if (extraJp) {
      jpParts.push(extraJp);
      jpRuns.push({ text: extraJp, color: LED_GREEN });
    }

    var article = /^[AEIOU]/i.test(baseEn) ? "an " : "a ";
    var enParts = ["This is ", article, baseEn];
    var enRuns = [
      { text: "This is " + article, color: LED_GREEN },
      { text: baseEn, color: LED_AMBER }
    ];
    if (rapid) {
      enParts.push(" ", rapid.en, " service");
      enRuns.push({ text: " ", color: LED_GREEN });
      enRuns.push({ text: rapid.en, color: LED_RED });
      enRuns.push({ text: " service", color: LED_GREEN });
    }
    enParts.push(" train");
    enRuns.push({ text: " train", color: LED_GREEN });
    if (viaEn) {
      enParts.push(" via the ", viaEn);
      enRuns.push({ text: " via the ", color: LED_GREEN });
      enRuns.push({ text: viaEn, color: LED_AMBER });
    }
    enParts.push(".");
    enRuns.push({ text: ".", color: LED_GREEN });
    if (extraEn) {
      enParts.push(" ", extraEn);
      enRuns.push({ text: " " + extraEn, color: LED_GREEN });
    }

    return {
      jp: jpParts.join(""),
      en: enParts.join(""),
      jpRuns: jpRuns,
      enRuns: enRuns
    };
  }

  function resolveContextualLineGuideSpec(viaUenoTokyo, lineHint, opts) {
    var isStop = opts.mode === "stop";
    var refName = isStop ? opts.hereName : opts.fromName;
    var refKm = isStop ? opts.hereKm : opts.fromKm;
    var dir = opts.direction;
    var core = opts.coreTag;
    var north = opts.northTag;
    var south = opts.southTag;
    var typeLabel = opts.typeLabel || "普通";
    var rawHint = opts.rawLineHint || lineHint || null;
    var viaUTL = (typeof viaUenoTokyo === "boolean") ? viaUenoTokyo : !!opts.viaUenoTokyo;
    var rapid = resolveRapidKind(typeLabel);

    if (rawHint === "izukyu" || (refKm != null && refKm > IZUKYU_START_KM + 0.05) ||
        (isStop && refName === "伊東" && dir === "down" && south === "izukyu")) {
      return { baseJp: LINE_DEFS.izukyu.jp, baseEn: LINE_DEFS.izukyu.en };
    }
    if (rawHint === "ito" || (refKm != null && refKm > ITO_START_KM + 0.05 && (south === "ito" || south === "izukyu")) ||
        (isStop && refName === "熱海" && dir === "down" && (south === "ito" || south === "izukyu"))) {
      return { baseJp: LINE_DEFS.ito.jp, baseEn: LINE_DEFS.ito.en };
    }

    if (core === "ssl") {
      if (dir === "down") {
        if (refKm == null || refKm < SSL_SOUTH_SWITCH_KM - 0.05) {
          var viaYoko = (south === "yokosuka");
          var yokoRapidLocal = viaYoko && typeLabel === "快速";
          return {
            baseJp: LINE_DEFS.ssl.jp,
            baseEn: LINE_DEFS.ssl.en,
            viaJp: viaYoko ? "横須賀線直通" : "東海道線直通",
            viaEn: viaYoko ? LINE_DEFS.yokosuka.en : LINE_DEFS.tokaido.en,
            rapid: rapid,
            extraJp: yokoRapidLocal ? "横須賀線内は各駅に止まります。" : "",
            extraEn: yokoRapidLocal ? "This train will be stopping at all stations on the Yokosuka line." : ""
          };
        }
        if (south === "yokosuka") {
          return { baseJp: LINE_DEFS.yokosuka.jp, baseEn: LINE_DEFS.yokosuka.en };
        }
        return {
          baseJp: LINE_DEFS.tokaido.jp,
          baseEn: LINE_DEFS.tokaido.en,
          rapid: typeLabel === "特別快速" ? rapid : null
        };
      }

      if (refKm == null || refKm > UTL_NORTH_SWITCH_KM + 0.05) {
        var northDef = north && LINE_DEFS[north] ? LINE_DEFS[north] : null;
        if (northDef) {
          var utsRapidNorth = north === "utsunomiya" && typeLabel === "快速";
          return {
            baseJp: LINE_DEFS.ssl.jp,
            baseEn: LINE_DEFS.ssl.en,
            viaJp: northDef.jp + "直通",
            viaEn: northDef.en,
            rapid: utsRapidNorth ? null : rapid,
            extraJp: utsRapidNorth ? "宇都宮線は快速で運転します。" : "",
            extraEn: utsRapidNorth ? "This train will run as a rapid service on the Utsunomiya line." : ""
          };
        }
        return { baseJp: LINE_DEFS.ssl.jp, baseEn: LINE_DEFS.ssl.en, rapid: rapid };
      }
      if (north && LINE_DEFS[north]) {
        var keepNorthRapid = (north === "utsunomiya" && typeLabel === "快速") ||
          (north === "takasaki" && typeLabel === "特別快速");
        return {
          baseJp: LINE_DEFS[north].jp,
          baseEn: LINE_DEFS[north].en,
          rapid: keepNorthRapid ? rapid : null
        };
      }
      return { baseJp: LINE_DEFS.ssl.jp, baseEn: LINE_DEFS.ssl.en };
    }

    if (viaUTL) {
      if (dir === "down") {
        if (refKm == null || refKm < -0.05) {
          return {
            baseJp: LINE_DEFS.utl.jp,
            baseEn: LINE_DEFS.utl.en,
            viaJp: "東海道線直通",
            viaEn: LINE_DEFS.tokaido.en,
            rapid: rapid
          };
        }
        return { baseJp: LINE_DEFS.tokaido.jp, baseEn: LINE_DEFS.tokaido.en, rapid: rapid };
      }
      if (refKm == null || refKm > UTL_NORTH_SWITCH_KM + 0.05) {
        var northUtlDef = north && LINE_DEFS[north] ? LINE_DEFS[north] : null;
        return {
          baseJp: LINE_DEFS.utl.jp,
          baseEn: LINE_DEFS.utl.en,
          viaJp: northUtlDef ? (northUtlDef.jp + "直通") : "",
          viaEn: northUtlDef ? northUtlDef.en : "",
          rapid: rapid
        };
      }
      if (north && LINE_DEFS[north]) {
        return { baseJp: LINE_DEFS[north].jp, baseEn: LINE_DEFS[north].en, rapid: rapid };
      }
      return { baseJp: LINE_DEFS.utl.jp, baseEn: LINE_DEFS.utl.en, rapid: rapid };
    }

    if (north && LINE_DEFS[north] && (refKm == null || refKm <= 0.05)) {
      return { baseJp: LINE_DEFS[north].jp, baseEn: LINE_DEFS[north].en, rapid: rapid };
    }
    if (rawHint && LINE_DEFS[rawHint] && rawHint !== "utl") {
      return { baseJp: LINE_DEFS[rawHint].jp, baseEn: LINE_DEFS[rawHint].en, rapid: rapid };
    }
    if (south === "yokosuka") {
      return { baseJp: LINE_DEFS.yokosuka.jp, baseEn: LINE_DEFS.yokosuka.en };
    }
    return { baseJp: LINE_DEFS.tokaido.jp, baseEn: LINE_DEFS.tokaido.en, rapid: rapid };
  }

  // 路線案内（停車中・発車後）
  function buildLineGuide(viaUenoTokyo, lineHint, guideOpts) {
    if (guideOpts && typeof guideOpts === "object") {
      return formatLineGuide(resolveContextualLineGuideSpec(viaUenoTokyo, lineHint, guideOpts));
    }
    if (lineHint && LINE_DEFS[lineHint] && lineHint !== "tokaido" && lineHint !== "utl") {
      return formatLineGuide({ baseJp: LINE_DEFS[lineHint].jp, baseEn: LINE_DEFS[lineHint].en });
    }
    if (viaUenoTokyo) {
      return formatLineGuide({
        baseJp: LINE_DEFS.utl.jp,
        baseEn: LINE_DEFS.utl.en,
        viaJp: "東海道線直通",
        viaEn: LINE_DEFS.tokaido.en
      });
    }
    return formatLineGuide({ baseJp: LINE_DEFS.tokaido.jp, baseEn: LINE_DEFS.tokaido.en });
  }

  function resolveStationTransfers(meta, opts) {
    var jp = meta.transfersJp || [];
    var en = meta.transfersEn || [];
    if (!opts || (!opts.coreTag && !opts.direction && !opts.northTag && !opts.southTag && !opts.destName && !opts.originName)) {
      return { jp: jp, en: en };
    }
    if (meta.name === "赤羽") {
      if (opts.direction === "up") {
        return {
          jp: ["京浜東北線", "埼京線"],
          en: ["the Keihin-Tōhoku line", "the Saikyō line"]
        };
      }
      if (opts.coreTag === "ssl") {
        return {
          jp: ["京浜東北線", "宇都宮線", "上野東京ライン", "埼京線"],
          en: ["the Keihin-Tōhoku line", "the Utsunomiya line", "the Ueno-Tōkyō line", "the Saikyō line"]
        };
      }
      return {
        jp: ["京浜東北線", "湘南新宿ライン", "埼京線"],
        en: ["the Keihin-Tōhoku line", "the Shōnan-Shinjuku line", "the Saikyō line"]
      };
    }
    if (meta.name === "大船") {
      if (opts.coreTag === "ssl" && opts.southTag === "yokosuka") {
        return {
          jp: ["東海道線", "根岸線", "湘南モノレール"],
          en: ["the Tōkaidō line", "the Negishi line", "the Shōnan Monorail line"]
        };
      }
      return { jp: jp, en: en };
    }
    if (meta.name === "熱海") {
      if (opts.southTag === "ito" || opts.southTag === "izukyu" || opts.destName === "伊東" || opts.destName === "伊豆急下田" || opts.destName === "伊豆高原") {
        return {
          jp: ["新幹線", "東海道線 三島・沼津方面"],
          en: ["the Shinkansen", "the Tōkaidō line for Mishima and Numazu"]
        };
      }
      if (opts.destName === "沼津" || opts.originName === "沼津") {
        return {
          jp: ["新幹線", "伊東線"],
          en: ["the Shinkansen", "the Itō line"]
        };
      }
      return { jp: jp, en: en };
    }
    if (meta.name === "大宮") {
      var omitJp = opts.northTag === "utsunomiya" ? "宇都宮線" : (opts.northTag === "takasaki" ? "高崎線" : "");
      if (!omitJp) return { jp: jp, en: en };
      var omitEn = opts.northTag === "utsunomiya" ? "the Utsunomiya line" : "the Takasaki line";
      return {
        jp: jp.filter(function (x) { return x !== omitJp; }),
        en: en.filter(function (x) { return x !== omitEn; })
      };
    }
    return { jp: jp, en: en };
  }

  // 到着前案内（中間駅・終着駅）
  function buildArrivalGuide(stationRef, opts) {
    opts = opts || {};
    var meta = getStationMeta(stationRef);
    var transfers = resolveStationTransfers(meta, opts);
    var isTerminal = !!opts.isTerminal;
    var afterNextRef = opts.afterNextName != null ? opts.afterNextName : opts.afterNextIdx;
    var afterNextIsTerminal = !!opts.afterNextIsTerminal;
    var afterMeta = afterNextRef != null ? getStationMeta(afterNextRef) : null;
    // 実車（倉賀野→終点高崎など）と同様に、次駅が終着駅のときは「○○の次は〜」を省略する
    var includeAfterNext = !isTerminal && !!afterMeta && !afterNextIsTerminal;

    var jpParts = [];
    var jpRuns = [];
    if (isTerminal) {
      jpParts.push("まもなく終点" + meta.name + "です。");
      jpRuns.push({ text: "まもなく", color: LED_GREEN });
      jpRuns.push({ text: "終点", color: LED_RED });
      jpRuns.push({ text: meta.name, color: LED_AMBER });
      jpRuns.push({ text: "です。", color: LED_GREEN });
    } else {
      jpParts.push("まもなく" + meta.name + "です。");
      jpRuns.push({ text: "まもなく", color: LED_GREEN });
      jpRuns.push({ text: meta.name, color: LED_AMBER });
      jpRuns.push({ text: "です。", color: LED_GREEN });
    }

    if (transfers.jp.length) {
      var trJp = formatTransfersJp(transfers.jp);
      jpParts.push(trJp);
      jpRuns.push({ text: transfers.jp.join("、"), color: LED_AMBER });
      jpRuns.push({ text: "はお乗り換えです。", color: LED_GREEN });
    }

    if (includeAfterNext) {
      jpParts.push(meta.name + "の次は" + afterMeta.name + "に停車いたします。");
      jpRuns.push({ text: meta.name, color: LED_AMBER });
      jpRuns.push({ text: "の次は", color: LED_GREEN });
      jpRuns.push({ text: afterMeta.name, color: LED_AMBER });
      jpRuns.push({ text: "に停車いたします。", color: LED_GREEN });
    }

    var enParts = [];
    var enRuns = [];
    var scrollEn = meta.enScroll || meta.en;
    var scrollEnEndDot = scrollEn.charAt(scrollEn.length - 1) === "." ? "" : ".";
    if (isTerminal) {
      enParts.push("The next station is " + scrollEn + " Terminal.");
      enRuns.push({ text: "The next station is ", color: LED_GREEN });
      enRuns.push({ text: scrollEn, color: LED_AMBER });
      enRuns.push({ text: " Terminal.", color: LED_GREEN });
    } else {
      enParts.push("The next stop is " + scrollEn + scrollEnEndDot);
      enRuns.push({ text: "The next stop is ", color: LED_GREEN });
      enRuns.push({ text: scrollEn, color: LED_AMBER });
      if (scrollEnEndDot) {
        enRuns.push({ text: scrollEnEndDot, color: LED_GREEN });
      }
    }

    if (transfers.en.length) {
      var trEn = formatTransfersEn(transfers.en);
      enParts.push(trEn);
      enRuns.push({ text: " Please change here for ", color: LED_GREEN });
      if (transfers.en.length === 1) {
        enRuns.push({ text: transfers.en[0], color: LED_AMBER });
      } else {
        enRuns.push({ text: transfers.en.slice(0, -1).join(", "), color: LED_AMBER });
        enRuns.push({ text: " and ", color: LED_GREEN });
        enRuns.push({ text: transfers.en[transfers.en.length - 1], color: LED_AMBER });
      }
      enRuns.push({ text: ".", color: LED_GREEN });
    }

    if (includeAfterNext) {
      var afterScrollEn = afterMeta.enScroll || afterMeta.en;
      var afterEndDot = afterScrollEn.charAt(afterScrollEn.length - 1) === "." ? "" : ".";
      enParts.push("The stop after " + scrollEn + ", will be " + afterScrollEn + afterEndDot);
      enRuns.push({ text: " The stop after ", color: LED_GREEN });
      enRuns.push({ text: scrollEn, color: LED_AMBER });
      enRuns.push({ text: ", will be ", color: LED_GREEN });
      enRuns.push({ text: afterScrollEn, color: LED_AMBER });
      if (afterEndDot) {
        enRuns.push({ text: afterEndDot, color: LED_GREEN });
      }
    }

    return {
      jp: jpParts.join(""),
      en: enParts.join(" "),
      jpRuns: jpRuns,
      enRuns: enRuns
    };
  }

  // 車内マナー（携帯電話）
  function buildMannerGuide() {
    var jp = "車内では、携帯電話をマナーモードに設定の上、通話はご遠慮下さい。";
    var en = "Please set your mobile phone to silent mode and refrain from talking on the phone.";
    return {
      jp: jp,
      en: en,
      jpRuns: [{ text: jp, color: LED_GREEN }],
      enRuns: [{ text: en, color: LED_GREEN }]
    };
  }

  // 警戒強化・不審物案内
  function buildAlertGuide() {
    var jp = "ただいまＪＲ東日本では、駅構内や車内の警戒を強化しております。駅構内や車内で不審物や気がかりなことがございましたら、お近くの駅係員、車掌または警備員までお知らせください。";
    var en = "JR East and the Police together are now on the alert.";
    return {
      jp: jp,
      en: en,
      jpRuns: [{ text: jp, color: LED_AMBER }],
      enRuns: [{ text: en, color: LED_AMBER }]
    };
  }

  // 列車運行情報（VIS提供時）の表示設定定数（実車未確認項目を1箇所で切替可能にする）
  var VIS_CONFIG = {
    bodyColor: LED_AMBER,
    headingSpace: "\u3000",
    afterBlankMs: 1200,
    interruptBlankMs: 450,
    multiMode: "separate",
    maxItems: 5
  };

  // 列車運行情報（VIS提供時）フォーマット
  // 「【<路線名> <状況> <英語路線名> <英語状況>】　<日本語本文>」（英語本文なし）
  function buildVisInfo(lineJp, lineEn, eventJp, eventEn, detailJp, opts) {
    var o = opts || {};
    var headingParts = [lineJp, eventJp, lineEn, eventEn].filter(function (s) {
      return s != null && String(s).trim() !== "";
    });
    var heading = "【" + headingParts.join(" ") + "】";
    var space = o.headingSpace != null ? o.headingSpace : VIS_CONFIG.headingSpace;
    var bodyColor = o.bodyColor != null ? o.bodyColor : VIS_CONFIG.bodyColor;
    var cleanDetail = detailJp ? String(detailJp).trim() : "";
    var full = heading + (cleanDetail ? (space + cleanDetail) : "");
    var runs = [{ text: heading, color: LED_RED }];
    if (cleanDetail) {
      runs.push({ text: space + cleanDetail, color: bodyColor });
    }
    return {
      heading: heading,
      detailJp: cleanDetail,
      text: full,
      runs: runs,
      waitAfterMs: o.waitAfterMs != null ? o.waitAfterMs : VIS_CONFIG.afterBlankMs
    };
  }

  // 非常ブレーキ取扱時
  function buildEmergencyNotice() {
    return {
      text: "急停車します",
      runs: [{ text: "急停車します", color: LED_RED }]
    };
  }

  // 表示モード判定（停止までの残り時間ベースで30〜45秒前に到着前表示へ切替）
  function determineLedMode(ridingState, curBlock, tSec, lastStopIdx) {
    if (!ridingState) {
      return { mode: "idle", remainToStopSec: Infinity, approachElapsedSec: 0, isTerminal: false };
    }
    if (ridingState.emergencyBrake || ridingState.accKmhS <= -4.5) {
      return { mode: "emergency", remainToStopSec: 0, approachElapsedSec: 0, isTerminal: false };
    }
    if (ridingState.phase === "停車") {
      return { mode: "stop", remainToStopSec: 0, approachElapsedSec: 0, isTerminal: ridingState.dwellStation === lastStopIdx };
    }

    var actualStopSec = curBlock
      ? (curBlock.arrSec - (curBlock.profile && curBlock.profile.earlyWaitSec ? curBlock.profile.earlyWaitSec : 0))
      : ridingState.nextArrivalSec;
    var remainToStopSec = Math.max(0, actualStopSec - tSec);
    var elapsedFromDepSec = curBlock ? (tSec - curBlock.depSec) : 999;
    var isTerminal = (ridingState.nextStopStation === lastStopIdx);

    if (remainToStopSec <= TIMING.LED_APPROACH_LEAD_SEC && elapsedFromDepSec >= TIMING.MIN_ELAPSED_FROM_DEP_SEC) {
      return {
        mode: isTerminal ? "terminal" : "approach",
        remainToStopSec: remainToStopSec,
        approachElapsedSec: TIMING.LED_APPROACH_LEAD_SEC - remainToStopSec,
        isTerminal: isTerminal
      };
    }

    return {
      mode: "run",
      remainToStopSec: remainToStopSec,
      approachElapsedSec: 0,
      isTerminal: isTerminal
    };
  }

  // 駅到着前サイクルのスロット番号（0: 開扉方向案内 / 1: まもなく ○○ / 2: ○○ soon）
  function getApproachSlot(approachElapsedSec) {
    var elapsed = Math.max(0, approachElapsedSec || 0);
    if (elapsed < TIMING.APPROACH_DOOR_INTRO_SEC) {
      return 0;
    }
    var approachSlotMs = TIMING.APPROACH_TOP_SLOT_MS || TIMING.TOP_SLOT_MS;
    var afterIntroSlot = Math.floor(((elapsed - TIMING.APPROACH_DOOR_INTRO_SEC) * 1000) / approachSlotMs);
    return (afterIntroSlot + 1) % 3;
  }

  // 開扉方向案内が表示中かどうか（表示中は下段を無表示にする）
  function isApproachDoorSlot(mode, approachElapsedSec) {
    return (mode === "approach" || mode === "terminal") && getApproachSlot(approachElapsedSec) === 0;
  }

  // 表示モード切替時に上下段無表示（1〜2秒）を挟むべきか判定
  function shouldBlankOnModeTransition(prevMode, nextMode) {
    if (!prevMode || !nextMode || prevMode === nextMode) return false;
    if (nextMode === "emergency") return false;
    if (prevMode === "idle" || nextMode === "idle") return false;
    return true;
  }

  // 60Hzディスプレイ同期の下段スクロール進行
  // 60Hzのフレーム間隔（約16.67ms）に微小な揺らぎがあっても1フレーム1ドット移動を維持し、
  // 120Hzや30Hz・フレーム落ち時は実時間ベースで秒速60ドットを保つ
  function advanceScrollOffset(offsetPx, stepCarryMs, dtMs, pxPerSec) {
    var speed = pxPerSec || TIMING.SCROLL_PX_PER_SEC;
    var stepMs = 1000 / speed;
    var clampedDt = Math.min(100, Math.max(0, dtMs || 0));
    var carry = stepCarryMs || 0;
    if (clampedDt >= stepMs * 0.72 && clampedDt <= stepMs * 1.28 && Math.abs(carry) < stepMs * 0.35) {
      return { offsetPx: offsetPx + 1, stepCarryMs: 0, movedPx: 1 };
    }
    carry += clampedDt;
    var steps = Math.floor((carry + 0.5) / stepMs);
    if (steps > 0) {
      carry -= steps * stepMs;
      if (carry < 0) carry = 0;
      return { offsetPx: offsetPx + steps, stepCarryMs: carry, movedPx: steps };
    }
    return { offsetPx: offsetPx, stepCarryMs: carry, movedPx: 0 };
  }

  // 実車表示の文字数に応じた字間（ドット数）を算出
  function calcKanjiGap(charCount, areaKind) {
    if (areaKind === "next") {
      if (charCount <= 2) return 16;
      if (charCount === 3) return 7;
      if (charCount === 4) return 3;
      return 0;
    }
    if (areaKind === "stop") {
      if (charCount <= 2) return 14;
      if (charCount === 3) return 6;
      if (charCount === 4) return 3;
      return 0;
    }
    if (areaKind === "soon") {
      if (charCount <= 2) return 10;
      if (charCount === 3) return 4;
      return 0;
    }
    return 0;
  }

  function calcForJpGaps(charCount) {
    if (charCount <= 2) return { charGap: 14, suffixGap: 14 };
    if (charCount === 3) return { charGap: 8, suffixGap: 11 };
    if (charCount === 4) return { charGap: 3, suffixGap: 8 };
    return { charGap: 1, suffixGap: 6 };
  }

  function calcKanaGap(charCount) {
    if (charCount <= 2) return 18;
    if (charCount === 3) return 13;
    if (charCount === 4) return 10;
    if (charCount === 5) return 7;
    if (charCount === 6) return 4;
    if (charCount === 7) return 2;
    return 1;
  }

  // 上野東京ライン北側（宇都宮線・高崎線 JU 区間）の駅判定
  var UTL_NORTH_STATIONS = {
    "上野": true,
    "尾久": true,
    "赤羽": true,
    "浦和": true,
    "さいたま新都心": true,
    "大宮": true
  };

  var SSL_STATION_CODE_MAP = {
    "大宮": "JS-24",
    "浦和": "JS-23",
    "赤羽": "JS-22",
    "池袋": "JS-21",
    "新宿": "JS-20",
    "渋谷": "JS-19",
    "恵比寿": "JS-18",
    "大崎": "JS-17",
    "武蔵小杉": "JS-15",
    "横浜": "JS-13",
    "戸塚": "JS-10",
    "大船": "JS-09",
    "北鎌倉": "JS-08",
    "鎌倉": "JS-07",
    "逗子": "JS-06"
  };

  function isNorthLineHint(lineHint) {
    return lineHint === "utl" || lineHint === "utsunomiya" || lineHint === "takasaki";
  }

  // 路線・進行方向に応じた駅ナンバリング解決
  // - 湘南新宿ライン（coreTag === "ssl"）は大宮〜大船・逗子間で JS-24〜JS-06 を表示
  // - 上野東京ラインで宇都宮線・高崎線から東海道線へ直通する列車は、東京駅到着前（まもなく）まで JU-01、
  //   停車して東海道線側案内へ切り替わった後は JT-01 とする（逆方向は JT-01 → JU-01）。
  function resolveStationCode(meta, mode, ctx) {
    if (!meta) return "";
    if (ctx && ctx.coreTag === "ssl" && SSL_STATION_CODE_MAP[meta.name]) {
      return SSL_STATION_CODE_MAP[meta.name];
    }
    var code = meta.code || "";
    if (meta.name !== "東京" || !ctx) return code;

    if (mode === "stop") {
      if (ctx.arrivedTerminal) {
        if (UTL_NORTH_STATIONS[ctx.fromStationName] || isNorthLineHint(ctx.lineHint)) {
          return "JU-01";
        }
        return "JT-01";
      }
      var nextRef = ctx.nextName != null ? ctx.nextName : ctx.nextIdx;
      if (nextRef != null) {
        var nextMeta = getStationMeta(nextRef);
        if (nextMeta && (UTL_NORTH_STATIONS[nextMeta.name] || (nextMeta.code && nextMeta.code.indexOf("JU-") === 0))) {
          return "JU-01";
        }
        if (nextMeta && nextMeta.name !== "東京") {
          return "JT-01";
        }
      }
      if (isNorthLineHint(ctx.lineHint)) return "JU-01";
      return "JT-01";
    }

    // run / approach / terminal（次駅が東京）
    var fromName = ctx.fromStationName || ctx.stationName || "";
    if (UTL_NORTH_STATIONS[fromName]) return "JU-01";
    if (fromName) {
      var fromMeta = getStationMeta(fromName);
      if (fromMeta && fromMeta.code && fromMeta.code.indexOf("JU-") === 0) return "JU-01";
    }
    if (isNorthLineHint(ctx.lineHint)) return "JU-01";
    return "JT-01";
  }

  // 上段サイクルと実車準拠レイアウト（漢字・カタカナの「次は」差、上段2段積み駅ナンバリング・長駅名2行折り返し等）の構築
  // ctx: { stationIdx, stationName, nextIdx, nextName, fromStationName, lineHint, arrivedTerminal, dest, isThisSideDoor, isScrollActive, approachElapsedSec, cycleSlot }
  function buildTopDisplay(mode, ctx) {
    if (mode === "emergency") {
      var em = buildEmergencyNotice();
      return {
        slotName: "emergency",
        layout: "center",
        inTopStack: false,
        numberingAlign: null,
        topRuns: em.runs,
        subLineRuns: null,
        suppressBottom: false,
        topOpts: { scaleX: 1.0 },
        spec: { kind: "runs" }
      };
    }

    if (mode === "stop") {
      var here = getStationMeta(ctx.stationName != null ? ctx.stationName : ctx.stationIdx);
      var stopSlot = ctx.cycleSlot % 2;
      if (stopSlot === 0) {
        return {
          slotName: "stop_jp",
          layout: "center",
          inTopStack: false,
          numberingAlign: null,
          topRuns: [{ text: here.stopJp, color: LED_AMBER }],
          subLineRuns: null,
          suppressBottom: false,
          topOpts: { scaleX: 1.0 },
          spec: {
            kind: "jp_spaced",
            mainText: here.name,
            mainColor: LED_AMBER,
            letterGapPx: calcKanjiGap(here.name.length, "stop")
          }
        };
      }
      var hereCode = resolveStationCode(here, "stop", ctx);
      if (here.enLines && here.enLines.length >= 2) {
        var stopLine1 = [{ text: here.enLines[0], color: LED_AMBER }];
        var stopLine2 = [{ text: hereCode ? (here.enLines[1] + "(" + hereCode + ")") : here.enLines[1], color: LED_AMBER }];
        return {
          slotName: "stop_en",
          layout: "center_stacked",
          inTopStack: true,
          numberingAlign: hereCode ? "center" : null,
          resolvedCode: hereCode,
          topRuns: stopLine1,
          subLineRuns: stopLine2,
          suppressBottom: false,
          topOpts: { scaleX: 1.0 },
          spec: {
            areaStartX: 2,
            areaEndX: 126,
            line1Runs: stopLine1,
            line2Runs: stopLine2
          }
        };
      }
      if (hereCode) {
        var stopSub = [{ text: "(" + hereCode + ")", color: LED_AMBER }];
        return {
          slotName: "stop_en",
          layout: "center_stacked",
          inTopStack: true,
          numberingAlign: "center",
          resolvedCode: hereCode,
          topRuns: [{ text: here.en, color: LED_AMBER }],
          subLineRuns: stopSub,
          suppressBottom: false,
          topOpts: { scaleX: 1.0 },
          spec: {
            areaStartX: 2,
            areaEndX: 126,
            line1Runs: [{ text: here.en, color: LED_AMBER }],
            line2Runs: stopSub
          }
        };
      }
      return {
        slotName: "stop_en",
        layout: "center",
        inTopStack: false,
        numberingAlign: null,
        resolvedCode: "",
        topRuns: [{ text: here.en, color: LED_AMBER }],
        subLineRuns: null,
        suppressBottom: false,
        topOpts: { scaleX: 1.0 },
        spec: { kind: "runs" }
      };
    }

    if (mode === "run") {
      var next = getStationMeta(ctx.nextName != null ? ctx.nextName : ctx.nextIdx);
      var dest = ctx.dest;
      var runSlot = ctx.cycleSlot % 5;
      if (runSlot === 0) {
        // 漢字次駅: 左にフルサイズ「次は」(32x16)、右エリアに漢字駅名を字間調整して配置
        return {
          slotName: "run_next_jp",
          layout: "split",
          inTopStack: false,
          numberingAlign: null,
          topRuns: [
            { text: "次は ", color: LED_GREEN },
            { text: next.name, color: LED_AMBER }
          ],
          subLineRuns: null,
          suppressBottom: false,
          topOpts: { scaleX: 1.0 },
          spec: {
            prefixGlyph: "tsugiha_full",
            prefixColor: LED_GREEN,
            prefixX: 2,
            areaStartX: 38,
            areaEndX: 126,
            mainStyle: "jp_spaced",
            mainText: next.name,
            mainColor: LED_AMBER,
            letterGapPx: calcKanjiGap(next.name.length, "next")
          }
        };
      }
      if (runSlot === 1) {
        // 英語次駅: ナンバリングあり・または長駅名2行折り返しは上段16ドットを2段積み（左上Next、右エリアに2行配置）
        var nextCode = resolveStationCode(next, "run", ctx);
        var runLines = next.enRunLines || next.enLines;
        if (runLines && runLines.length >= 2) {
          var nextLine1 = [{ text: runLines[0], color: LED_AMBER }];
          var nextLine2 = [{ text: nextCode ? (runLines[1] + "(" + nextCode + ")") : runLines[1], color: LED_AMBER }];
          return {
            slotName: "run_next_en",
            layout: "split_stacked",
            inTopStack: true,
            numberingAlign: nextCode ? "right_area" : null,
            resolvedCode: nextCode,
            topRuns: [
              { text: "Next ", color: LED_GREEN },
              { text: runLines[0], color: LED_AMBER }
            ],
            subLineRuns: nextLine2,
            suppressBottom: false,
            topOpts: { scaleX: 1.0 },
            spec: {
              prefixText: "Next",
              prefixColor: LED_GREEN,
              prefixX: 2,
              areaStartX: 28,
              areaEndX: 126,
              line1Runs: nextLine1,
              line2Runs: nextLine2
            }
          };
        }
        if (nextCode) {
          var nextSub = [{ text: "(" + nextCode + ")", color: LED_AMBER }];
          return {
            slotName: "run_next_en",
            layout: "split_stacked",
            inTopStack: true,
            numberingAlign: "right_area",
            resolvedCode: nextCode,
            topRuns: [
              { text: "Next ", color: LED_GREEN },
              { text: next.en, color: LED_AMBER }
            ],
            subLineRuns: nextSub,
            suppressBottom: false,
            topOpts: { scaleX: 1.0 },
            spec: {
              prefixText: "Next",
              prefixColor: LED_GREEN,
              prefixX: 2,
              areaStartX: 28,
              areaEndX: 126,
              line1Runs: [{ text: next.en, color: LED_AMBER }],
              line2Runs: nextSub
            }
          };
        }
        return {
          slotName: "run_next_en",
          layout: "split",
          inTopStack: false,
          numberingAlign: null,
          resolvedCode: "",
          topRuns: [
            { text: "Next ", color: LED_GREEN },
            { text: next.en, color: LED_AMBER }
          ],
          subLineRuns: null,
          suppressBottom: false,
          topOpts: { scaleX: 1.0 },
          spec: {
            prefixText: "Next",
            prefixColor: LED_GREEN,
            prefixX: 2,
            areaStartX: 34,
            areaEndX: 126,
            mainStyle: "morio",
            mainText: next.en,
            mainColor: LED_AMBER,
            letterGapPx: 0
          }
        };
      }
      if (runSlot === 2) {
        // カタカナ次駅: 左に半角縮小「次は」(18x11)、右エリアに半角カタカナ駅名を均等配置
        return {
          slotName: "run_next_kana",
          layout: "split",
          inTopStack: false,
          numberingAlign: null,
          topRuns: [
            { text: "次は ", color: LED_GREEN },
            { text: next.kana, color: LED_AMBER }
          ],
          subLineRuns: null,
          suppressBottom: false,
          topOpts: { scaleX: 1.0 },
          spec: {
            prefixGlyph: "tsugiha_compact",
            prefixColor: LED_GREEN,
            prefixX: 2,
            areaStartX: 24,
            areaEndX: 126,
            mainStyle: "kana_half",
            mainText: next.kana,
            mainColor: LED_AMBER,
            letterGapPx: calcKanaGap(next.kana.length)
          }
        };
      }
      if (runSlot === 3) {
        // 行先漢字: 広めの字間＋少し小ぶりの緑「行」を中央揃え
        var forGaps = calcForJpGaps(dest.jp.length);
        return {
          slotName: "run_for_jp",
          layout: "center",
          inTopStack: false,
          numberingAlign: null,
          topRuns: [
            { text: dest.jp, color: LED_AMBER },
            { text: "行", color: LED_GREEN }
          ],
          subLineRuns: null,
          suppressBottom: false,
          topOpts: { scaleX: 1.0 },
          spec: {
            kind: "for_jp",
            mainText: dest.jp,
            mainColor: LED_AMBER,
            letterGapPx: forGaps.charGap,
            suffixGlyph: "yuki_small",
            suffixColor: LED_GREEN,
            suffixGapPx: forGaps.suffixGap
          }
        };
      }
      // 行先英語: 128pxを超える長大駅名は上段2行折り返し、それ以外は緑「For」と橙行先名を中央揃え
      var destLines = DEST_EN_LINES[dest.jp];
      if (destLines && destLines.length >= 2) {
        var forLine1 = [
          { text: "For ", color: LED_GREEN },
          { text: destLines[0], color: LED_AMBER }
        ];
        var forLine2 = [{ text: destLines[1], color: LED_AMBER }];
        return {
          slotName: "run_for_en",
          layout: "center_stacked",
          inTopStack: true,
          numberingAlign: null,
          topRuns: forLine1,
          subLineRuns: forLine2,
          suppressBottom: false,
          topOpts: { scaleX: 1.0 },
          spec: {
            areaStartX: 2,
            areaEndX: 126,
            line1Runs: forLine1,
            line2Runs: forLine2
          }
        };
      }
      return {
        slotName: "run_for_en",
        layout: "center",
        inTopStack: false,
        numberingAlign: null,
        topRuns: [
          { text: "For ", color: LED_GREEN },
          { text: dest.en, color: LED_AMBER }
        ],
        subLineRuns: null,
        suppressBottom: false,
        topOpts: { scaleX: 1.0 },
        spec: {
          kind: "for_en",
          prefixText: "For",
          prefixColor: LED_GREEN,
          prefixGapPx: dest.en.length <= 7 ? 10 : 8,
          mainText: dest.en,
          mainColor: LED_AMBER
        }
      };
    }

    // approach または terminal
    // 切替直後は開扉側案内（約5秒・下段無表示）→ まもなく ○○ → ○○ soon の順で各約5秒間隔で切替
    var target = getStationMeta(ctx.nextName != null ? ctx.nextName : ctx.nextIdx);
    var doorText = ctx.isThisSideDoor ? "こちら側のドアが開きます" : "反対側のドアが開きます";
    var doorScale = ctx.isThisSideDoor ? 0.66 : 0.72;
    var appSlot = getApproachSlot(ctx.approachElapsedSec);

    if (appSlot === 0) {
      return {
        slotName: "app_door",
        layout: "center",
        inTopStack: false,
        numberingAlign: null,
        topRuns: [{ text: doorText, color: LED_GREEN, scaleX: doorScale }],
        subLineRuns: null,
        suppressBottom: true,
        topOpts: { scaleX: 1.0 },
        spec: { kind: "runs" }
      };
    }
    if (appSlot === 1) {
      return {
        slotName: "app_soon_jp",
        layout: "split",
        inTopStack: false,
        numberingAlign: null,
        topRuns: [
          { text: "まもなく ", color: LED_GREEN },
          { text: target.name, color: LED_AMBER }
        ],
        subLineRuns: null,
        suppressBottom: false,
        topOpts: { scaleX: 1.0 },
        spec: {
          prefixRuns: [{ text: "まもなく", color: LED_GREEN, scaleX: 0.76 }],
          prefixX: 2,
          areaStartX: 54,
          areaEndX: 126,
          mainStyle: "jp_spaced",
          mainText: target.name,
          mainColor: LED_AMBER,
          letterGapPx: calcKanjiGap(target.name.length, "soon")
        }
      };
    }

    // appSlot === 2: 英語到着前表示
    // 駅番号あり・または長駅名2行折り返しは下段スクロール中でも上段16ドット内2段積みで常時表示、それ以外は1行表示
    var targetCode = resolveStationCode(target, mode, ctx);
    var soonLines = target.enSoonLines || target.enLines;
    if (soonLines && soonLines.length >= 2) {
      var soonLine1 = [{ text: soonLines[0], color: LED_AMBER }];
      var soonLine2 = targetCode
        ? [
            { text: soonLines[1] + "(" + targetCode + ")", color: LED_AMBER },
            { text: "soon", color: LED_GREEN }
          ]
        : [
            { text: soonLines[1], color: LED_AMBER },
            { text: " soon", color: LED_GREEN }
          ];
      return {
        slotName: "app_soon_en",
        layout: "center_stacked",
        inTopStack: true,
        numberingAlign: targetCode ? "center" : null,
        resolvedCode: targetCode,
        topRuns: soonLine1,
        subLineRuns: soonLine2,
        suppressBottom: false,
        topOpts: { scaleX: 1.0 },
        spec: {
          areaStartX: 2,
          areaEndX: 126,
          line1Runs: soonLine1,
          line2Runs: soonLine2
        }
      };
    }
    if (targetCode) {
      var soonSub = [
        { text: "(" + targetCode + ") ", color: LED_AMBER },
        { text: "soon", color: LED_GREEN }
      ];
      return {
        slotName: "app_soon_en",
        layout: "center_stacked",
        inTopStack: true,
        numberingAlign: "center",
        resolvedCode: targetCode,
        topRuns: [{ text: target.en, color: LED_AMBER }],
        subLineRuns: soonSub,
        suppressBottom: false,
        topOpts: { scaleX: 1.0 },
        spec: {
          areaStartX: 2,
          areaEndX: 126,
          line1Runs: [{ text: target.en, color: LED_AMBER }],
          line2Runs: soonSub
        }
      };
    }
    return {
      slotName: "app_soon_en_inline",
      layout: "center",
      inTopStack: false,
      numberingAlign: null,
      resolvedCode: "",
      topRuns: [
        { text: target.en, color: LED_AMBER },
        { text: " soon", color: LED_GREEN }
      ],
      subLineRuns: null,
      suppressBottom: false,
      topOpts: { scaleX: 1.0 },
      spec: { kind: "runs" }
    };
  }

  var api = {
    LED_GREEN: LED_GREEN,
    LED_AMBER: LED_AMBER,
    LED_RED: LED_RED,
    TIMING: TIMING,
    STATION_LED_META: STATION_LED_META,
    EXTRA_STATION_LED_META: EXTRA_STATION_LED_META,
    getStationMeta: getStationMeta,
    resolveStationCode: resolveStationCode,
    DEST_EN_MAP: DEST_EN_MAP,
    DEST_EN_LINES: DEST_EN_LINES,
    resolveDestination: resolveDestination,
    formatTransfersJp: formatTransfersJp,
    formatTransfersEn: formatTransfersEn,
    buildLineGuide: buildLineGuide,
    buildArrivalGuide: buildArrivalGuide,
    buildMannerGuide: buildMannerGuide,
    buildAlertGuide: buildAlertGuide,
    VIS_CONFIG: VIS_CONFIG,
    buildVisInfo: buildVisInfo,
    buildEmergencyNotice: buildEmergencyNotice,
    determineLedMode: determineLedMode,
    getApproachSlot: getApproachSlot,
    isApproachDoorSlot: isApproachDoorSlot,
    shouldBlankOnModeTransition: shouldBlankOnModeTransition,
    advanceScrollOffset: advanceScrollOffset,
    buildTopDisplay: buildTopDisplay
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.RideLedSpec = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
