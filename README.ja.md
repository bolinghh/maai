<div align="center">

<img src="apps/nsh/assets/logo.png" width="92" height="92" alt="Maai Logo" />

# Maai · 間合

**MangaMeeya 級の軽快なレスポンスと和紙・墨の静謐な佇まいを目指した、純 Rust + NSH 製ネイティブ漫画リーダー**

[简体中文](README.md) · [English](README.en.md) · **日本語**

[![Website](https://img.shields.io/badge/Website-bolinghh.github.io%2Fmaai-c84b31?style=flat-square)](https://bolinghh.github.io/maai/)
[![Rust](https://img.shields.io/badge/Rust-1.97%2B-1c1917?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org/)
[![UI](https://img.shields.io/badge/UI-NSH%20Native-c04832?style=flat-square)](https://nsh.dev)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%C2%B7%20macOS%20%C2%B7%20Android-2f5d62?style=flat-square)](apps/nsh)
[![i18n](https://img.shields.io/badge/i18n-%E4%B8%AD%E6%96%87%20%C2%B7%20EN%20%C2%B7%20%E6%97%A5%E6%9C%AC%E8%AA%9E-4a5568?style=flat-square)](apps/nsh/src/i18n.ts)
[![License](https://img.shields.io/badge/License-GPL--3.0--or--later-3b3632?style=flat-square)](Cargo.toml)

</div>

> [!NOTE]
> 本プロジェクトはローカル・LAN・NAS での快適な漫画閲覧に特化しています。翻訳・ローカル OCR・写植機能は `Maai Studio` として分離されました。

---

## 主な特徴

### 高速デコードと高解像度・長尺画像のメモリ最適化
- **純 Rust 製 `maai-core` エンジン**：ロックフリーな並列アーカイブ読み込みに対応。`ZIP / CBZ`、`RAR / CBR`、`7z / CB7`、`EPUB`、`MOBI / AZW3`、`PDF (PDFium)`、ローカル画像フォルダーをそのまま閲覧できます。
- **大判スキャン・アニメーション・巨大 PDF 対策**：`zune-jpeg` の RGB 直接デコードと SIMD ビューポート縮小、重いデコードの並列数制限、超長尺画像の 2400px 自動スライスに加え、`GIF / 動的 WebP / APNG` 原画パススルー再生と、32 MiB 有界 LRU スパースキャッシュによるローカル・リモート PDF ストリーミングに対応。
- **3 階層キャッシュとメモリ自動回収**：共有 `BookSession` LRU プール、メモリ内ホットキャッシュ（L2c）、ディスクキャッシュ（L3）、キャンセル可能な先読みキューを統合。本の切り替えや閲覧終了時にセッションと生画像メモリを自動解放します。
- **並列画質補正**：`rayon` で並列化した輝度チャンネル USM シャープネス（トーンノイズ保護付き）と、スキャン余白の自動トリミングを搭載。

### 没入感のある閲覧体験
- **ちらつきのない見開き・横長自動分割**：左右ページの原子的スワップ、密着ノド見開き、ワイド見開き自動判定、表紙オフセットに加え、単ページ・縦読み時の横長見開き 2 分割表示に対応。
- **軽快な縦読み・シリーズ連続閲覧**：ウィンドウ仮想化描画、縦読み表示幅調整（40%–100%）、自動スクロール、正確な位置復元、さらにシリーズ内の巻・話をまたいだシームレス連続移動を実現。
- **暗室 HUD と作品別設定**：2.5 秒静止で自動フェードアウト。カラー原稿を損なわない夜間ソフト減光（0%–75%）、明度・コントラスト・暖色補正、夜間反転、作品ごとの独立閲覧設定、カーソル中心ズーム、回転対応ルーペ、`?` ショートカット一覧を搭載。

### 東洋的な意匠と 3 言語 UI
- **一体型カスタムタイトルバー**：ネイティブヒットテスト対応のウィンドウ制御ボタンを備えたフレームレス設計で、ライト和紙と暗室 HUD のどちらでも高い視認性を保ちます。
- **4 種の和色パレット**：「和紙朱印」「静謐群青」「松煙青瓷」「暗室純銀」を「システムに従う / ライト / ダーク」で自動・手動切替可能。
- **3 言語リアルタイム切替**：**简体中文・English・日本語** に対応し、「設定 → 表示言語」から即時切り替え・自動保存できます。

### 書庫管理と LAN / NAS ストリーミング
- **スマート本棚**：シリーズ自動グルーピング、監視フォルダーの自動取り込み、メタデータ一括編集、取り消し可能なルールベース一括リネーム、Bangumi / AniList 書誌・表紙検索、グローバル `Ctrl+K` コマンドパレットを搭載。
- **リモート閲覧と WebDAV 軽量同期**：ワンクリック LAN 共有（`axum` + `mDNS`）、WebDAV・SMB・独立版 `maai-server` からのストリーミングに加え、WebDAV 経由で進捗・しおり・閲覧設定を端末間で自動マージ同期できます。

---

## 対応フォーマット

| 分類 | 対応形式 |
| --- | --- |
| **コミック書庫** | `.cbz` · `.zip` · `.cbr` · `.rar` · `.cb7` · `.7z` |
| **電子書籍・文書** | `.epub` · `.mobi` · `.azw3` · `.pdf`（PDFium 利用） |
| **画像・フォルダー** | ローカル画像フォルダー（`JPEG` · `PNG` · `WebP` · `GIF` · `BMP` · `TIFF`） |
| **リモートソース** | `Maai Server (LAN / mDNS)` · `WebDAV` · `SMB` |

---

## リポジトリ構成

| モジュール | パス | 技術スタックと役割 |
| --- | --- | --- |
| **共有コアエンジン** | [`crates/maai-core`](crates/maai-core) | 純 Rust：並列アーカイブ読み込み、`zune-jpeg` + `fast_image_resize` Lanczos3、`rayon` 並列 USM、`moka` 多層キャッシュ、SQLite WAL、ComicInfo / Bangumi / AniList、WebDAV / SMB / LAN クライアント |
| **LAN / NAS サーバー** | [`crates/maai-server`](crates/maai-server) | `axum` HTTP サーバー + `mdns-sd` 自動検出 + トークン認証 + ゼロコピー `Bytes` 画像配信 + WebDAV/SMB プロキシ + 端末間進捗同期 |
| **ネイティブクライアント（主力）** | [`apps/nsh`](apps/nsh) | **NSH 統合ネイティブシェル + Rust `maai-native` 拡張**：Windows・macOS（AppKit トラフィックライト・メニューバー・トラックパッドピンチ）・Android（モバイル下部タブ・タッチジェスチャー・SAF 取り込み）を単一コードベースで提供（[`docs/ANDROID_TODO.md`](docs/ANDROID_TODO.md) 参照） |
| **NAS Docker 配備** | [`deploy/docker`](deploy/docker) | 軽量な独立版 `maai-server` イメージと `docker-compose.yml` |
| **旧 Android プロトタイプ** | `apps/android` · `crates/maai-ffi` | 初期の Kotlin/Compose + UniFFI 試作版。`apps/nsh` による Android 統合後にアーカイブ予定 |

---

## クイックスタート

### 1. ネイティブクライアントの実行・パッケージング（Windows / macOS / Android、`apps/nsh`）

> **Rust `1.97+`** ツールチェーンと **[nsh](https://nsh.dev)** CLI が必要です。

```powershell
# Windows (PowerShell)
cd apps/nsh
$env:RUSTUP_TOOLCHAIN = "1.97.0"
nsh check
nsh run
nsh package --target windows
```

```bash
# macOS (AppKit · arm64 / x86_64 / universal)
./scripts/package-macos.sh --arch arm64 --sign "-" --dmg

# Android (APK / AAB・Android SDK 36 + NDK + aarch64-linux-android ターゲットが必要)
./scripts/package-android.sh --abi arm64-v8a --format apk
```

> [!TIP]
> **クロスプラットフォーム PDF 対応**：`maai-core` は PDFium を動的ロードします（Windows `pdfium.dll`、macOS `libpdfium.dylib`、Android `libpdfium.so`）。Windows では実行ファイルと同階層または `%LOCALAPPDATA%\MaaiReader\bin\` に配置し、macOS では `scripts/package-macos.sh` が `runtime/macos-*/libpdfium.dylib` を `.app/Contents/Frameworks/` に自動同梱します。

### 2. 独立版 LAN / NAS サーバーの起動

```powershell
$env:MAAI_BOOKS_DIR = "D:\Manga"
$env:MAAI_TOKEN = "my-secret"
cargo run --release --bin maai-server
```

Synology / fnOS / Unraid などの NAS では [`deploy/docker/docker-compose.yml`](deploy/docker/docker-compose.yml) を使って簡単にデプロイできます。

---

<details>
<summary><strong>主なショートカット（クリックして展開）</strong></summary>

| 画面 | ショートカット | 操作 |
| --- | --- | --- |
| **全体 / 本棚** | `Ctrl + K` | コマンドパレットを開く |
| **全体 / 本棚** | `Ctrl + F` | 本棚の検索欄にフォーカス |
| **リーダー** | `←` / `→` または `A` / `D` / `Space` | ページ送り（右開き / 左開きに自動追従） |
| **リーダー** | `1` / `2` / `3` | 単ページ / 見開き / 縦読みを切り替え |
| **リーダー** | `R` / `O` | 読み方向（右開き・左開き）/ 表紙オフセット切替 |
| **リーダー** | `F` / `F11` | 全画面表示を切り替え |
| **リーダー** | `Ctrl + ホイール` / `0` | カーソル中心で拡大縮小 / ズームをリセット |
| **リーダー** | `Z` / `B` / `G` | ルーペ / しおり切替 / ページへ移動 |
| **リーダー** | `S` / `T` / `?` | 閲覧設定 / サムネイル / ショートカット一覧 |

</details>

---

## ロードマップ

- Android 統合パッケージングとタッチ操作最適化のチェックリスト：[`docs/ANDROID_TODO.md`](docs/ANDROID_TODO.md)

---

## オープンソース謝辞

Maai · 間合は、以下の素晴らしいオープンソースプロジェクトおよびコミュニティサービスの恩恵を受けて開発されています。関係者の皆さまに心より感謝申し上げます。

| 分野 | プロジェクト | 本プロジェクトでの役割 |
| --- | --- | --- |
| **ネイティブ UI・OS 連携** | [nsh](https://nsh.dev) · [kubai-icons-nsh](https://crates.io/crates/kubai-icons-nsh) · [rfd](https://github.com/PolyMeilex/rfd) | ネイティブデスクトップ描画シェル、ベクターアイコン、OS 標準ファイルダイアログ |
| **画像処理・縮小・PDF** | [zune-jpeg](https://github.com/etemesi254/zune-image) · [fast_image_resize](https://github.com/Cykooz/fast_image_resize) · [image-rs](https://github.com/image-rs/image) · [imagesize](https://github.com/Roughsketch/imagesize) · [PDFium](https://pdfium.googlesource.com/pdfium/) | 高速 JPEG デコード、SIMD Lanczos3 リサイズ、各種画像デコード、ヘッダー寸法取得、PDF 描画 |
| **書庫・電子書籍解析** | [zip-rs](https://github.com/zip-rs/zip2) · [unrar.rs](https://github.com/muja/unrar.rs) · [sevenz-rust](https://github.com/dyz1990/sevenz-rust) · [flate2](https://github.com/rust-lang/flate2-rs) · [quick-xml](https://github.com/tafia/quick-xml) | CBZ/ZIP、CBR/RAR、CB7/7z、EPUB/MOBI、`ComicInfo.xml` の解析 |
| **並列処理・キャッシュ・永続化** | [Tokio](https://tokio.rs) · [Rayon](https://github.com/rayon-rs/rayon) · [Moka](https://github.com/moka-rs/moka) · [rusqlite](https://github.com/rusqlite/rusqlite) · [parking_lot](https://github.com/Amanieu/parking_lot) · [notify](https://github.com/notify-rs/notify) | 非同期ランタイム、並列シャープネス処理、並列 LRU キャッシュ、SQLite 永続化、フォルダー監視 |
| **ネットワーク・リモート** | [Axum](https://github.com/tokio-rs/axum) · [reqwest](https://github.com/seanmonstar/reqwest) · [mdns-sd](https://github.com/keepsimple1/mdns-sd) · [smb](https://crates.io/crates/smb) | LAN HTTP 共有サーバー、mDNS 自動検出、WebDAV・SMB ストリーミング |
| **メタデータ・着想** | [Bangumi](https://bgm.tv) · [AniList](https://anilist.co) | 漫画メタデータ検索 API、および往年の高速ビューア **MangaMeeya** への敬意 |

---

## ライセンス

本プロジェクトは **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)** のもとで公開されています。
