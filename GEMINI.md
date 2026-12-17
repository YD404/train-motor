# train-motor 作業ルール

電車モーター音の物理シミュレーション（`motor/`・`src/`）および乗車シミュレーション（`ride/`）のプロジェクトです。

## ディレクトリ構成

- `index.html`: サイトマップ兼入口ページ（`./ride/` と `./motor/` への導線）
- `common/`: 共通スタイルと共通UIスクリプト（`theme.css`, `ui.js`）
- `motor/`: モーター音物理シミュレーション（`index.html`）
- `src/`: 車両プロファイル、DSPカーネル、GPS速度計、ワークベンチUIのJSモジュール
- `ride/`: 乗車シミュレーション一式（`index.html`, `audio.js`, `datasource.js`, `led-fonts.js`, `led-spec.js`, `stations.js`, `trajectory.js`, `data/`）
- `icons/`, `manifest.webmanifest`, `sw.js`: PWAアイコン、マニフェスト、Service Worker
- `analysis/`: 録音解析用Pythonスクリプトと解析データ（公開対象外）

## 公開先への反映ルール

`index.html`、`common/`、`motor/`、`src/`、`ride/`、`icons/`、`manifest.webmanifest`、`sw.js` を変更したら、公開先ディレクトリへ反映してください。

- 公開URL: `http://192.168.0.8:8080/apps/ag/train-motor/`
- 公開先（NAS / Pi）: `/mnt/nas/Edit Datas/HTML/apps/ag/train-motor/`
- 公開先（Windows）: `N:\Edit Datas\HTML\apps\ag\train-motor\`

### 反映対応

- `index.html`、`manifest.webmanifest`、`sw.js` を公開先ルートへコピーする
- `common/` 配下のファイルを公開先の `common/` へコピーする
- `motor/index.html` を公開先の `motor/index.html` へコピーする
- `src/` 配下の全JSファイルを公開先の `src/` へ同一構造でコピーする
- `icons/` 配下のファイルを公開先の `icons/` へコピーする
- `ride/` 配下の公開ファイル（`index.html`, `*.js`, `*.css`, `data/`）を公開先の `ride/` へコピーする

### Pi（agent.html）から反映する場合

`agent.html` で本プロジェクトを作業フォルダに選んでいる場合、公開先は作業フォルダの外にあります。コマンド実行が許可されている場合は次のコマンドで反映できます。コマンド実行が拒否された場合は、変更内容とあわせて反映が必要な旨をユーザーへ報告してください。

```bash
DEST="/mnt/nas/Edit Datas/HTML/apps/ag/train-motor"
mkdir -p "$DEST/common" "$DEST/motor" "$DEST/src" "$DEST/ride" "$DEST/icons"
cp index.html manifest.webmanifest sw.js "$DEST/"
cp -r common/* "$DEST/common/"
cp motor/index.html "$DEST/motor/"
cp -r src/* "$DEST/src/"
cp -r icons/* "$DEST/icons/"
cp ride/*.html ride/*.js ride/*.css "$DEST/ride/"
cp -r ride/data "$DEST/ride/"
```
