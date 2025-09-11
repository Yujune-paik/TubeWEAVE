# TubeWeave システムアーキテクチャ詳細

## システム全体図

```
[Processing UI] ←→ [Serial Communication] ←→ [Arduino/ESP32] ←→ [EHD Hardware]
     ↓                        ↓                      ↓              ↓
[パターン設計]            [データ送信]           [ハード制御]    [液滴生成]
[視覚化]                [コマンド制御]         [LED表示]      [6行構造]
```

## データフロー

### 1. パターン設計フェーズ

```
ユーザー操作 → UI更新 → タイムライン表示
     ↓
[Add Dense] → timeline.add("dense")
[Add Sparse] → timeline.add("sparse")
```

### 2. データ変換フェーズ

```
timeline → CSV参照 → 時間補正計算 → シリアル送信
     ↓         ↓           ↓            ↓
[パターン配列] [電圧値]   [累積時間]   [Arduino]
```

### 3. 実行フェーズ

```
Arduino受信 → パターン格納 → 順次実行 → ハード制御
     ↓           ↓            ↓          ↓
[シリアル]   [配列保存]    [時間制御]  [EHD出力]
```

## コード構造詳細

### Processing 側（LiquidPatternUI_center.pde）

#### 主要変数

```java
final int ROWS = 6;                    // 6行構造
ArrayList<String> timeline;            // パターン配列
Table patternsTable;                   // CSVパターン定義
Table resistanceTable;                 // CSV抵抗係数
Serial myPort;                         // シリアル通信
```

#### 主要関数

```java
void setup()                           // 初期化
void draw()                            // UI描画
void mousePressed()                    // ボタン処理
void sendPatternToArduino()            // パターン送信
void sendChannelClean()                // クリーニング
void drawTimelinePatternFullWidth()    // タイムライン描画
```

### Arduino 側（UI_basic.ino）

#### 主要構造体

```cpp
struct PatternStep {
  uint8_t ch0;              // 0–100 (%)
  uint8_t ch1;              // 0–100 (%)
  uint8_t ch2;              // 0–100 (%)
  unsigned long duration;   // ms
};
```

#### 主要関数

```cpp
void setup()                           // 初期化
void loop()                            // メインループ
void parsePatternLine()                // パターン解析
void playPattern()                     // パターン実行
void hv_output()                       // ハード出力
void startPattern()                    // 実行開始
void stopPattern()                     // 実行停止
```

## ハードウェア制御詳細

### 出力チャンネル仕様

```cpp
// ch0: MCP4911 (10bit DAC)
int val10 = (percent * 1023 + 50) / 100;  // 0–100% → 0–1023
MCP.write(val10, 0);

// ch1: ESP32 DAC25 (8bit)
int val8 = (percent * 255 + 50) / 100;    // 0–100% → 0–255
dacWrite(DAC1pin, val8);

// ch2: ESP32 DAC26 (8bit)
int val8 = (percent * 255 + 50) / 100;
dacWrite(DAC2pin, val8);
```

### LED 表示仕様

```cpp
void set_color(int logical_ch, int brightness) {
  int led_index = (logical_ch == 0) ? 2 : (logical_ch == 1) ? 1 : (logical_ch == 2) ? 0 : -1;
  if (brightness > 0) pixels.setPixelColor(led_index, pixels.Color(0, 0, brightness));
  else                pixels.setPixelColor(led_index, 0);
  pixels.show();
}
```

## 時間制御システム

### 基本時間計算

```java
// 1. 基本時間をCSVから取得
int baseDuration = patternRow.getInt("duration_base");

// 2. 前のパターンの累積効果を計算
float resistanceSum = 0;
for (int j = 0; j < i; j++) {
  String prevType = timeline.get(j);
  TableRow rRow = resistanceTable.findRow(prevType, "pattern_type");
  if (rRow != null) resistanceSum += rRow.getFloat("resistance_factor");
}

// 3. 補正時間を計算
int adjustedDuration = (int)(baseDuration * (1 + resistanceSum));
```

### 実行タイミング制御

```cpp
void playPattern() {
  unsigned long now = millis();
  if (currentStep < totalSteps) {
    if (stepStart == 0) {
      // ステップ開始
      hv_output(0, pattern[currentStep].ch0);
      hv_output(1, pattern[currentStep].ch1);
      stepStart = now;
    } else if (now - stepStart >= pattern[currentStep].duration) {
      // 時間経過で次のステップへ
      currentStep++;
      stepStart = 0;
    }
  }
}
```

## シリアル通信プロトコル

### 送信データ形式

```
"id,ch0%,ch1%,duration"
例: "01,80,70,1500"
```

### 制御コマンド

```
"CLR"  → パターンバッファクリア
"s"    → パターン実行開始
"x"    → パターン実行停止
```

### エラーハンドリング

```java
// Processing側
try {
  myPort = new Serial(this, "COM10", 115200);
} catch (Exception e) {
  println("Serial open skipped: " + e.getMessage());
}

// Arduino側
if (totalSteps >= MAX_STEPS) {
  Serial.println(":: Pattern buffer full ::");
  return;
}
```

## パフォーマンス考慮事項

### メモリ使用量

- 最大 50 ステップまで対応
- 各ステップ: 4 バイト（ch0,ch1,ch2,duration）
- 総メモリ: 約 200 バイト

### 通信遅延

```java
delay(30); // 取りこぼし防止（10→30ms）
```

### リアルタイム性

- ミリ秒精度での時間制御
- シリアル通信の非ブロッキング処理
- LED 表示による即座の状態確認

## 拡張性

### 新しいパターンタイプの追加

1. `patterns.csv`に新しい行を追加
2. `resistance_factors.csv`に抵抗係数を追加
3. Processing 側の UI にボタンを追加

### 新しい出力チャンネルの追加

1. Arduino 側のハードウェア設定を追加
2. `hv_output()`関数を拡張
3. シリアル通信プロトコルを 5 列に拡張

### 新しい制御機能の追加

1. Processing 側に新しいボタンを追加
2. 対応するシリアルコマンドを実装
3. Arduino 側にコマンド処理を追加
