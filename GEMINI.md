# train-motor 作業ルール

電車モーター音の物理シミュレーション（`physical.html` / `src/`）および乗車シミュレーション（`ride/`）のプロジェクトです。

## ディレクトリ構成

- `physical.html` / `index.html`: 物理シミュレーション本体のHTML（公開時は `physical.html` を公開先の `index.html` として配置する）
- `src/`: 車両プロファイル、DSPカーネル、GPS速度計、ワークベンチUIのJSモジュール
- `ride/`: 乗車シミュレーション一式（`index.html`, `mock.html`, `app.js`, `audio.js`, `datasource.js`, `stations.js`, `style.css`, `trajectory.js`）
- `analysis/`: 録音解析用Pythonスクリプトと解析データ（公開対象外）

## 公開先への反映ルール

`physical.html`、`src/`、`ride/` を変更したら、公開先ディレクトリへ反映してください。

- 公開URL: `http://192.168.0.8:8080/apps/ag/train-motor/`
- 公開先（NAS / Pi）: `/mnt/nas/Edit Datas/HTML/apps/ag/train-motor/`
- 公開先（Windows）: `N:\Edit Datas\HTML\apps\ag\train-motor\`

### 反映対応

- `physical.html` を公開先の `index.html` にコピーする
- `src/` 配下の全JSファイルを公開先の `src/` へ同一構造でコピーする
- `ride/` 配下の公開ファイル（`index.html`, `mock.html`, `*.js`, `*.css`, `data/`）を公開先の `ride/` へコピーする

### Pi（agent.html）から反映する場合

`agent.html` で本プロジェクトを作業フォルダに選んでいる場合、公開先は作業フォルダの外にあります。コマンド実行が許可されている場合は次のコマンドで反映できます。コマンド実行が拒否された場合は、変更内容とあわせて反映が必要な旨をユーザーへ報告してください。

```bash
DEST="/mnt/nas/Edit Datas/HTML/apps/ag/train-motor"
cp physical.html "$DEST/index.html"
cp -r src/* "$DEST/src/"
mkdir -p "$DEST/ride"
cp ride/*.html ride/*.js ride/*.css "$DEST/ride/"
cp -r ride/data "$DEST/ride/"
```
