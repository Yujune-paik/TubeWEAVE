# TubeWeave クイックスタートガイド

## 5 分で始める

### 1. ハードウェア接続

```
ESP32 ←→ MCP4911 (MOSI=13, SCK=14, CS=15)
ESP32 ←→ DAC25 (pin 25)
ESP32 ←→ DAC26 (pin 26)
ESP32 ←→ NeoPixel (pin 27)
```

### 2. ソフトウェア起動

```bash
# Arduino側
1. UI_basic.ino をESP32にアップロード
2. シリアルモニタで "Ready" を確認

# Processing側
1. LiquidPatternUI_center.pde を実行
2. シリアルポートを確認（現在: COM10）
3. "Ready" が表示されることを確認
```

### 3. 基本操作

```
1. "Add Dense" をクリック → 高密度パターン追加
2. "Add Sparse" をクリック → 低密度パターン追加
3. "Send to Arduino" をクリック → パターン送信
4. "Start Pattern" をクリック → 実行開始
5. "Stop Pattern" をクリック → 実行停止
```

## よく使う操作

### パターン設計

- **高密度**: "Add Dense" → ch0=80%, ch1=70%, 1.5 秒
- **低密度**: "Add Sparse" → ch0=73%, ch1=70%, 2.0 秒
- **クリア**: "Clear" → 全パターン削除

### 実行制御

- **開始**: "Start Pattern" → パターン実行開始
- **停止**: "Stop Pattern" → 即座に停止
- **クリーニング**: "Channel Clean" → ch1=80%を 10 秒間

## トラブルシューティング

### よくある問題と解決法

#### 1. シリアルポートエラー

```
エラー: "Serial open skipped"
解決: COMポート番号を確認・変更
```

#### 2. CSV 読み込みエラー

```
エラー: "patterns.csv not found"
解決: data/フォルダの存在確認
```

#### 3. パターンが実行されない

```
エラー: "No pattern loaded"
解決: "Send to Arduino"を先に実行
```

#### 4. 時間がずれる

```
原因: 抵抗係数の累積効果
解決: resistance_factors.csvの値を調整
```

## 設定変更

### シリアルポート変更

```java
// LiquidPatternUI_center.pde の59行目
myPort = new Serial(this, "COM10", 115200); // ← ここを変更
```

### パターン時間変更

```csv
# data/patterns.csv
1,dense,80,70,0,1500    # ← 1500msを変更
2,sparse,73,70,0,2000   # ← 2000msを変更
```

### 抵抗係数変更

```csv
# data/resistance_factors.csv
dense,0.135    # ← 0.135を変更
sparse,0.05    # ← 0.05を変更
```

## デバッグ方法

### Processing 側

```java
// コンソールで送信データを確認
println("SEND: " + data);
```

### Arduino 側

```cpp
// シリアルモニタで受信データを確認
Serial.println("RX: " + line);
```

### LED 表示

- **ch0 動作**: LED2 が点灯
- **ch1 動作**: LED1 が点灯
- **ch2 動作**: LED0 が点灯

## 安全注意事項

### 電圧制御

- 最大 100%まで制御
- 急激な電圧変化に注意
- ハードウェアの定格を確認

### EHD 制御

- 高電圧取り扱いに注意
- 適切な絶縁を確保
- 緊急停止機能を確認

## 次のステップ

### カスタマイズ

1. 新しいパターンタイプの追加
2. 新しい制御機能の実装
3. UI の改善

### 拡張

1. 新しい出力チャンネルの追加
2. より複雑なパターン制御
3. 自動化機能の追加

## サポート

### ログ確認

- Processing 側: コンソール出力
- Arduino 側: シリアルモニタ
- ハードウェア: LED 表示

### 設定ファイル

- `patterns.csv`: パターン定義
- `resistance_factors.csv`: 時間補正係数
- `sketch.properties`: Processing 設定
