# チーム専用ページの更新手順

選手名鑑とチーム成績ページの平文HTMLは `private-players/` にだけ置きます。このディレクトリは Git に含めません。公開リポジトリへ載せるのは、暗号化済みデータと閲覧用ページだけです。

## 初回準備

1. リポジトリ直下に `private-players/` を作る（`.gitignore` 済みです）。
2. 完成済みの選手名鑑HTMLを `private-players/` に置く。ファイル名は `player-001.html` のように内容が分からない名前を推奨します。
3. チーム成績など選手以外のページは `private-players/pages/` に置く。ファイル名は `team-stats-2026.html` のように用途が分かるもので構いません。
4. Node.js 18 以降があれば、追加パッケージは不要です。

## 暗号化して公開データを更新する

合言葉はコマンドライン引数に書かず、環境変数か対話入力で渡します。

```bash
# 対話入力（推奨）
node scripts/encrypt-players.mjs

# または環境変数
PLAYERS_GUIDE_PASSPHRASE='（合言葉）' node scripts/encrypt-players.mjs
```

成功すると `players-guide-ba54637fb1ed7ac2/` 配下の `catalog.enc.json` と `data/*.enc.json` が再生成されます。選手HTMLと `pages/` 内のチーム成績HTMLは、同じ合言葉でまとめて再暗号化されます。使われなくなった古い `*.enc.json` は削除されます。

チーム成績HTMLがランキングをスクリプトで描画している場合、暗号化前に静的HTMLへ展開します。閲覧ページの iframe はスクリプトを実行しないため、この展開が必要です。

その後、暗号化済みファイルだけをコミットします。

```bash
git add players-guide-ba54637fb1ed7ac2 scripts
git status
git commit
```

`git status` で `private-players/` が出ていないことを確認してください。

## 選手やチーム成績ページを追加・差し替えするとき

1. 新しい完成HTMLを `private-players/` または `private-players/pages/` に追加する。既存ファイルの更新は同じファイルを上書きする。
2. 上記の暗号化コマンドを再実行する。
3. 生成された暗号化ファイルをコミットして push する。

選手IDとページIDは `private-players/.ids.json` に保存され、再暗号化しても同じデータファイル名が使われます。この対応表も Git には含めません。

## 閲覧ページ

閲覧用ページは `players-guide-ba54637fb1ed7ac2/index.html` です。公開サイトのメニュー、`sitemap.xml`、`robots.txt` からはリンクしません。合言葉でロック解除すると、チーム成績ページは選手一覧とは別の専用カードから開けます。

## 注意

- 合言葉、選手名、成績の平文を、コード・README・コミットメッセージ・Issue/PR に書かないでください。
- 暗号化パラメータは PBKDF2-SHA256（十分な反復回数）と AES-GCM です。閲覧はブラウザの Web Crypto API で行います。
