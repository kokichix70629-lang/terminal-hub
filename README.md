# Terminal Hub

Terminal.app のタブが増えすぎて、どれが何の作業か分からなくなる問題を解決する、**Mac の中だけで動く**ツールです。

- 開いているタブを自動で記録します(手動の登録は要りません)
- タブを❌で閉じても、一覧に残ります。「復元」で同じフォルダに戻れます
- Claude Code のタブは、会話の続きから開き直せます(`claude --resume`)
- 「HP制作」「アプリ制作」「その他」に、**自動で分類**します(題名と、最初の依頼文の言葉から判断します。迷うときは「その他」です)。「自動」の印に、理由が出ます。ドラッグで移すと、**手で決めた分類が、いつも優先**されます。「↺ 自動にまかせる」で戻せます
- 題名を、その場で書き換えられます。★でピン留めもできます
- 各タブが作ったファイルと、動いているページ(`localhost`)を一覧できます

> English: a local-only dashboard that records your macOS Terminal.app tabs, lets you rename, pin and group them, and reopen closed tabs (Claude Code sessions resume via `claude --resume`). Nothing leaves your Mac.

## 必要なもの

- macOS と、標準の **Terminal.app**(iTerm など他のターミナルは未対応です)
- **Node.js 18 以上**(https://nodejs.org)

## 入れ方

```sh
git clone https://github.com/kokichix70629-lang/terminal-hub.git ~/terminal-hub
cd ~/terminal-hub
./install-autostart.sh
```

Mac にログインするたびに、自動で起動します。ブラウザで **http://localhost:4777** を開いてください。

自動起動を使わず、必要なときだけ動かすなら、`npm start` です。

**初回の許可**: 最初に、macOS が「Terminal の制御を許可しますか?」と聞きます。「OK」を選んでください。許可しないと、タブを読み取れません。あとから変えるときは、システム設定 → プライバシーとセキュリティ → オートメーションです。

## あなたのデータと、他の人のデータが混ざらない理由

このアプリは、**サーバーに置かれたものではありません。** 使う人それぞれの Mac の中で、それぞれが動かします。

- 画面の住所 `localhost` は、「いま使っている自分の Mac」を指します。他の人が同じ住所を開いても、その人の Mac の中のアプリが開くだけで、あなたの記録は見えません
- 記録は、あなたの Mac の `~/.terminal-hub` にだけ保存されます(自分だけが読める権限です)
- アカウントも、ログインも、クラウドもありません

## 何が記録されるか

タブの題名、作業フォルダ、動いているコマンド、Claude Code の会話 ID と**最初・最新の依頼文**、そのタブが書いたファイルの一覧です。依頼文にパスワードなどを書いていた場合、それも記録に残ります。不安なときは、`~/.terminal-hub` を削除してください。

## 外へ送られるデータ

このアプリ自身は、インターネットへ何も送りません。通信は、自分の Mac の中(`localhost`)だけです。待ち受けも、この Mac からの接続だけです。

ただし、画面上部の「ログイン状態」を調べるために、あなたが入れている `gh`、`vercel` コマンドを実行します。これらのコマンドは、それぞれのサービスに問い合わせることがあります。入れていなければ、何も実行しません。

## できないこと

- **実行中の処理は復元できません。** 復元できるのは、フォルダと、Claude Code の会話の続きです(`npm run dev` などは、開き直したあとに自分で再実行します)
- Terminal.app 以外のターミナルは、記録できません
- ❌で閉じても処理が動き続ける仕組みは、このアプリにはありません(閉じる前の状態に戻る、というアプリです)

## やめるとき

```sh
cd ~/terminal-hub
./uninstall-autostart.sh     # 自動起動の解除
rm -rf ~/.terminal-hub       # 記録の削除(必要なら)
```

## 他のポートで使う

```sh
PORT=4780 ./install-autostart.sh
```

## ライセンス

MIT
