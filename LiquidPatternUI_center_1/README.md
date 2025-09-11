# TubeWeave EHD 液滴パターン制御システム

## システム概要

このシステムは、1 本のチューブを 6 行に折り曲げた構造に対して、EHD（Electrohydrodynamic）技術を使用して液滴を射出し、各行に異なる密度パターンを適用して複雑な液体模様を生成する制御システムです。

## システム構成

### 1. Processing 側（LiquidPatternUI_center.pde）

- **役割**: UI 管理、パターン設計、Arduino 制御
- **機能**:
  - 視覚的タイムライン（6 行）でのパターン設計
  - CSV データからのパターン定義読み込み
  - 抵抗係数による時間補正計算
  - Arduino 側へのシリアル通信

### 2. Arduino 側（UI_basic.ino）

- **役割**: ハードウェア制御、パターン実行
- **機能**:
  - 3 つの出力チャンネル制御（MCP4911 + ESP32 DAC）
  - 受信したパターンの順次実行
  - LED 表示による状態確認

## ファイル構成

```
LiquidPatternUI_center_1/
├── LiquidPatternUI_center.pde    # Processing側メインコード
├── data/
│   ├── patterns.csv              # パターン定義（dense/sparse）
│   └── resistance_factors.csv    # 抵抗係数（時間補正用）
└── Arduino/
    └── UI_basic/
        └── UI_basic.ino          # Arduino側メインコード
```

## データファイル仕様

### patterns.csv

```csv
pattern_id,type,ch0,ch1,ch2,duration_base
1,dense,80,70,0,1500    # 高密度: ch0=80%, ch1=70%, 1.5秒
2,sparse,73,70,0,2000   # 低密度: ch0=73%, ch1=70%, 2.0秒
```

### resistance_factors.csv

```csv
pattern_type,resistance_factor
dense,0.135    # denseパターンは13.5%の時間延長効果
sparse,0.05    # sparseパターンは5%の時間延長効果
```

## ハードウェア仕様

### 出力チャンネル

- **ch0**: MCP4911 (10bit DAC) → 高電圧出力
- **ch1**: ESP32 DAC25 (8bit) → 中電圧出力
- **ch2**: ESP32 DAC26 (8bit) → 低電圧出力（現在未使用）

### 接続

- **MCP4911**: MOSI=13, SCK=14, CS=15
- **DAC1pin**: 25
- **DAC2pin**: 26
- **LED_PIN**: 27 (NeoPixel)

## 使用方法

### 1. セットアップ

1. Arduino 側のコードを ESP32 にアップロード
2. Processing 側のコードを実行
3. シリアルポートを正しく設定（現在: COM10）

### 2. パターン設計

1. "Add Dense" / "Add Sparse" ボタンでタイムラインにパターンを追加
2. 6 行のタイムライン上に視覚的にパターンが配置される
3. "Send to Arduino" でパターンを Arduino に送信

### 3. パターン実行

1. "Start Pattern" でパターン実行開始
2. "Stop Pattern" でパターン実行停止
3. "Channel Clean" でクリーニング（ch1=80%を 10 秒間）

## パターン制御の仕組み

### 時間補正システム

```java
// 前のパターンの影響で時間を延長
float resistanceSum = 0;
for (int j = 0; j < i; j++) {
  String prevType = timeline.get(j);
  TableRow rRow = resistanceTable.findRow(prevType, "pattern_type");
  if (rRow != null) resistanceSum += rRow.getFloat("resistance_factor");
}
int adjustedDuration = (int)(baseDuration * (1 + resistanceSum));
```

### 実行順序

1. **1 番目**: 最下段（1 行目）
2. **2 番目**: 2 行目
3. **3 番目**: 3 行目
4. **4 番目**: 4 行目
5. **5 番目**: 5 行目
6. **6 番目**: 最上段（6 行目）

## シリアル通信プロトコル

### 送信形式

```
"id,ch0%,ch1%,duration"
例: "01,80,70,1500"
```

### 制御コマンド

- **CLR**: パターンバッファクリア
- **s**: パターン実行開始
- **x**: パターン実行停止

## トラブルシューティング

### よくある問題

1. **シリアルポートエラー**: COM ポート番号を確認
2. **CSV 読み込みエラー**: data/フォルダの存在確認
3. **パターンが実行されない**: "Send to Arduino"を先に実行

### デバッグ方法

- Processing 側のコンソールで送信データを確認
- Arduino 側のシリアルモニタで受信データを確認
- LED 表示で各チャンネルの動作状態を確認

## カスタマイズ

### パターンの追加

1. `patterns.csv`に新しいパターンを追加
2. `resistance_factors.csv`に抵抗係数を追加
3. Processing 側の UI にボタンを追加

### 時間調整

- `duration_base`: 基本時間（ミリ秒）
- `resistance_factor`: 前のパターンの影響度（0.0-1.0）

## 注意事項

- 最大 50 ステップまで対応
- 電圧値は 0-100%の範囲で制御
- シリアル通信の遅延を考慮した設計
- EHD 制御の安全性に注意

## 更新履歴

- 2024/XX/XX: 初版作成
- シリアルポート設定: COM10
- データパス: data/フォルダ参照に修正
