# mimamori-voice/ 固有メモ

視覚障害者向け音声アシスタント試作。素のHTML/CSS/JS、ビルドなし、単一の`index.html` + 共有ロジック`logic.js`。UI文言は日本語。

- 起動: `python -m http.server`(カメラ・マイクを使うのでHTTPSまたはlocalhostが必須)
- 検証: `node --test`(`logic.js`のロジックをテストする。`index.html`内のDOM/WebSocket結線部分はテスト対象外)
- `logic.js`はブラウザ(ESモジュール)とNode(`node --test`)の両方からimportされるため、DOM・WebSocket・MediaDevices等のブラウザAPIに依存するコードを書かないこと。結線はすべて`index.html`側に置く。
- APIキーはコード・リポジトリに書き込まない。ユーザーがブラウザに入力し、チェックボックスで同意した場合のみ`localStorage`に保存する。
- Gemini Live APIのモデルID・メッセージスキーマは変更が速いため、`index.html`の「上級者向け設定」からモデルIDを変更できるようにしてある。接続不可になった場合はまずモデルIDを確認する。
