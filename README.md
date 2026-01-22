# FiberDrops - TubeDrop Display MVP

チューブ上に液滴パターンを生成・制御するためのGUIアプリケーションです。

## 概要

このアプリケーションは、以下の機能を提供します：
- **Content Editor**: 画像やテキストをキャンバスに配置
- **Path Editor**: チューブの経路（パス）を設定
- **Display View**: キャリブレーションパラメータを調整
- **Direct Schedule Editor**: 手動でセグメントを編集
- **ESP32連携**: WebSocket経由でパターンをESP32に送信・実行

---

## 実行方法

### 必要環境
- Node.js 18以上
- npm または yarn

### インストールと起動

```bash
# プロジェクトディレクトリに移動
cd fiberdrops_next

# 依存関係をインストール
npm install

# 開発サーバーを起動
npm run dev
```

ブラウザで [http://localhost:3000](http://localhost:3000) を開きます。

---

## GUI操作ガイド

### 1. ESP32との接続

1. 画面左側の「WebSocket」セクションでESP32のIPアドレスを入力
2. 「Connect」ボタンをクリック
3. 接続状態が「Connected」になることを確認

### 2. パターン作成の流れ

#### ステップ1: コンテンツを配置（Content Editor）

1. 画面上部のモード切替で「**Content**」を選択
2. サイドバーのツールを使用してコンテンツを配置：
   - **Select (↖)**: オブジェクトを選択・移動
   - **Image (🖼️)**: 画像をアップロード
   - **Text (T)**: テキストを追加
   - **Rect (▭)**: 四角形を描画
   - **Circle (○)**: 円を描画
   - **Line (—)**: 線を描画
   - **Arrow (→)**: 矢印を描画

3. オブジェクトを選択すると、サイドバーでプロパティ（色、サイズなど）を編集可能

#### ステップ2: パスを設定（Path Editor）

1. モード切替で「**Path**」を選択
2. **Path Mode** を選択：
   - **Manual Points**: キャンバスをクリックしてポイントを手動追加
   - **Pattern Mode**: 開始点と終了点をクリックして自動パターン生成

3. **Path Length Configuration** でパスの長さを設定：
   - **Total Tube Length**: チューブ全体の長さ（cm）
   - **Segments**: 各セグメントの長さを個別に調整可能
   - **Show grid**: セグメント区切りを可視化

#### ステップ3: キャリブレーション（Display View）

1. モード切替で「**Display**」を選択
2. **EHD Calibration Parameters** を調整：

| パラメータ | 説明 |
|-----------|------|
| Dense CH0 (%) | 高密度時のCH0値（Level 10） |
| Dense Duration (ms) | 高密度時の基準時間 |
| Dense Resistance | 高密度時の抵抗係数 |
| Sparse CH0 (%) | 低密度時のCH0値（Level 1） |
| Sparse Duration (ms) | 低密度時の基準時間 |
| Sparse Resistance | 低密度時の抵抗係数 |
| CH1 (%) | 共通CH1値（全セグメント共通） |
| Feed Speed (mm/s) | チューブの送り速度 |

### 3. パターンの送信と実行

#### 基本操作（画面上部のボタン）

| ボタン | 機能 |
|-------|------|
| **Send Pattern** | 現在のキャンバスパターンをESP32に送信 |
| **Start** | パターン実行を開始 |
| **Stop** | 実行を停止（Clearループも停止） |
| **Clear** | クリアパターン（ch0=0）をループ実行 |

#### 一括操作

- **Send & Start**: パターン送信 → 実行開始を連続実行

### 4. Direct Schedule Editor（手動編集）

Content/Path Editorとは別に、直接セグメントを編集できます：

1. 「**Use Manual Schedule**」にチェック
2. チューブ長を設定
3. セグメントバー上でクリック・ドラッグして区間を編集
4. 右クリックでセグメントを削除
5. 選択中のセグメントのプロパティを編集：
   - Start/End Position (cm)
   - Density Level (1-10)

### 5. JSON入出力

#### エクスポート
- 「**Export JSON**」をクリックしてパターンをJSONファイルとして保存

#### インポート
- 「**Import JSON**」をクリックして既存のJSONファイルを読み込み
- 「**Send JSON**」で読み込んだJSONをESP32に送信

---

## ESP32ファームウェア

ESP32には以下のコードを書き込んでください：

```
LiquidPatternUI_center_1/Arduino/UI_basic/UI_basic.ino
```

### チャンネルマッピング

| JSONキー | 出力先 |
|---------|-------|
| ch0 | DAC25（GPIO25） |
| ch1 | DAC26（GPIO26） |

※ MCP4911（ch0）は無効化されています

---

## トラブルシューティング

### 接続できない
- ESP32のIPアドレスが正しいか確認
- ESP32とPCが同じネットワークに接続されているか確認
- ESP32のシリアルモニタでWebSocketサーバーが起動しているか確認

### パターンが実行されない
- 「Send Pattern」後に「Start」を押しているか確認
- ESP32のシリアルモニタでパターンが受信されているか確認
- JSONの形式が正しいか確認（steps配列が必要）

### 数値入力がおかしい
- 入力欄をクリアして新しい値を入力
- フォーカスを外す（クリック外す）と値が確定

---

## 技術スタック

- **Frontend**: Next.js 15, React 19, TailwindCSS
- **Communication**: WebSocket
- **Hardware**: ESP32, MCP4911 DAC

---

## ライセンス

MIT License
