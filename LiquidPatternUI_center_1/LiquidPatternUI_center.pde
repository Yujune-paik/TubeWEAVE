import processing.serial.*;
import processing.data.*;   // Table / TableRow

Table patternsTable;
Table resistanceTable;
Serial myPort;

// ===== セットアップ（長さ2/3・アンカー指定） =====
final int ROWS = 6;

// 元の位置と長さ（今のスケッチの値）
final int BASE_START_X = 50;
final int BASE_TUBE_W  = 800;

// 短くする比率（例：2/3）
final float LENGTH_RATIO = 2f / 3f;

// アンカーを選択: "left" / "center" / "right"
final String ANCHOR = "center";

// 計算された長さと開始X
final int TUBE_W  = (int)(BASE_TUBE_W * LENGTH_RATIO);
final int START_X =
  ANCHOR.equals("left")   ? BASE_START_X :
  ANCHOR.equals("right")  ? BASE_START_X + (BASE_TUBE_W - TUBE_W) :
                            BASE_START_X + (BASE_TUBE_W - TUBE_W) / 2;

// 既存のままでOKな値
final int START_Y    = 120;
final int PITCH_Y    = 60;
final int LINE_THICK = 2;
final int BAND_H     = 20;

final int CANVAS_W = 900;
final int CANVAS_H = 640;

// UI: ラインと被らない位置
final int BW = 150, BH = 40;
final int UI_Y1 = START_Y + ROWS * PITCH_Y + 30;
final int UI_Y2 = UI_Y1 + 60;

// ★ 追加: Channel Clean ボタンの位置
final int CLEAN_X = 560;   // Stop の右側に配置（160/360 を使ってるので 560 が空き）
final int CLEAN_Y = UI_Y2;

ArrayList<String> timeline = new ArrayList<String>();

// --- Processing 4: size() は settings() で ---
void settings() {
  size(CANVAS_W, CANVAS_H);
}

void setup() {
  patternsTable   = loadTable("data/patterns.csv", "header");
  resistanceTable = loadTable("data/resistance_factors.csv", "header");

  println(Serial.list());
  try {
    myPort = new Serial(this, "COM10", 115200); // ★ポートは環境に合わせて
  } catch (Exception e) {
    println("Serial open skipped: " + e.getMessage());
  }

  println("Ready");

  // ESP→PCのログを改行までまとめて受ける設定
  if (myPort != null) myPort.bufferUntil('\n');
}

// ==== ESPからのログ受信（ArduinoのSerial.printlnがここに出る）====
void serialEvent(Serial p) {
  String line = p.readStringUntil('\n');
  if (line != null) {
    line = trim(line);
    if (line.length() > 0) println("ESP> " + line);
  }
}

void draw() {
  background(255);

  // 1) 色帯（行の全幅）→ 2) グレー線のフレーム
  drawTimelinePatternFullWidth(START_X, START_Y, TUBE_W, ROWS, PITCH_Y);
  drawTubeFrame(START_X, START_Y, TUBE_W, ROWS, PITCH_Y);

  // UI（非重なり）
  drawButton(100, UI_Y1, BW, BH, "Add Dense");
  drawButton(270, UI_Y1, BW, BH, "Add Sparse");
  drawButton(440, UI_Y1, BW, BH, "Clear");
  drawButton(610, UI_Y1, BW, BH, "Send to Arduino");

  drawButton(160, UI_Y2, BW, BH, "Start Pattern");
  drawButton(360, UI_Y2, BW, BH, "Stop Pattern");
  // ★ 追加: Channel Clean ボタン
  drawButton(CLEAN_X, CLEAN_Y, BW, BH, "Channel Clean");

  // （保険のポーリング。不要なら消してOK）
  while (myPort != null && myPort.available() > 0) {
    String s = myPort.readStringUntil('\n');
    if (s != null) println("ESP> " + trim(s));
  }
}

// 6本の水平ライン（枠）
void drawTubeFrame(int x, int yTop, int width, int rows, int pitchY) {
  stroke(150);
  strokeWeight(LINE_THICK);
  for (int r = 0; r < rows; r++) {
    float y = yTop + r * pitchY;
    line(x, y, x + width, y);
  }
}

// 右→左の列進行、各列は「下→上」で埋める。

void drawTimelinePatternFullWidth(int startX, int startY, int tubeWidth, int rows, int pitchY) {
  if (timeline.isEmpty()) return;

  for (int i = 0; i < timeline.size(); i++) {
    int row = i % rows;                       // 下から上へ
    int yBottom0 = startY + (rows - 1) * pitchY;
    int y = yBottom0 - row * pitchY;

    String type = timeline.get(i);
    if (type.equals("dense")) fill(100, 180, 255, 180);
    else                      fill(190, 225, 255, 60);

    noStroke();
    rect(startX, y - BAND_H / 2, tubeWidth, BAND_H);
  }
}

void drawButton(int x, int y, int w, int h, String label) {
  fill(230);
  noStroke();
  rect(x, y, w, h, 12);
  fill(0);
  textAlign(CENTER, CENTER);
  textSize(14);
  text(label, x + w / 2, y + h / 2);
}

void mousePressed() {
  if (overRect(100, UI_Y1, BW, BH)) timeline.add("dense");
  if (overRect(270, UI_Y1, BW, BH)) timeline.add("sparse");
  if (overRect(440, UI_Y1, BW, BH)) timeline.clear();
  if (overRect(610, UI_Y1, BW, BH)) sendPatternToArduino();

  if (overRect(160, UI_Y2, BW, BH)) {
    if (myPort != null) myPort.write("s\n");
    println(":: Sent Start Command ::");
  }
  if (overRect(360, UI_Y2, BW, BH)) {
    if (myPort != null) myPort.write("x\n");
    println(":: Sent Stop Command ::");
  }

  // ★ 追加: Channel Clean クリック
  if (overRect(CLEAN_X, CLEAN_Y, BW, BH)) {
    sendChannelClean(); // ch1=70% を 10秒
  }
}

boolean overRect(int x, int y, int w, int h) {
  return mouseX >= x && mouseX <= x + w && mouseY >= y && mouseY <= y + h;
}

// 送信：UIの追加順（下→上→次列…）でそのまま送る
void sendPatternToArduino() {
  if (myPort == null) { println("Serial not open"); return; }

  // 送信前に必ずクリア
  myPort.write("CLR\n");
  delay(20);

  // 上限チェック（ESP32側 MAX_STEPS=50）
  if (timeline.size() > 50) {
    println("Too many steps: " + timeline.size() + " (max 50)");
    return;
  }

  println("----- Sending Data to Arduino -----");
  for (int i = 0; i < timeline.size(); i++) {
    String type = timeline.get(i);

    TableRow patternRow = patternsTable.findRow(type, "type");
    if (patternRow == null) {
      println("WARN: pattern not found: " + type);
      continue;
    }

    int ch0 = patternRow.getInt("ch0");            // 0–100%
    int ch1 = patternRow.getInt("ch1");            // 0–100%
    int baseDuration = patternRow.getInt("duration_base");

    float resistanceSum = 0;
    for (int j = 0; j < i; j++) {
      String prevType = timeline.get(j);
      TableRow rRow = resistanceTable.findRow(prevType, "pattern_type");
      if (rRow != null) resistanceSum += rRow.getFloat("resistance_factor");
    }

    int adjustedDuration = (int)(baseDuration * (1 + resistanceSum));
    String data = nf(i + 1, 2) + "," + ch0 + "," + ch1 + "," + adjustedDuration;
    println("SEND: " + data);
    myPort.write(data + "\n");
    delay(30); // 取りこぼし防止（10→30ms）
  }
  println("----- Send Complete -----");
}

// ★ 追加: Channel Clean（ch1=70%を10秒。係数補正なし・CSV不使用）
void sendChannelClean() {
  if (myPort == null) { println("Serial not open"); return; }

  println("----- Channel Clean: ch1=80% for 10s -----");
  myPort.write("CLR\n");                // バッファ初期化
  delay(20);

  String data = "01,0,80,10000";       // id=01, ch0=0%, ch1=80%, duration=10000ms
  println("SEND (CLEAN): " + data);
  myPort.write(data + "\n");           // 1ステップだけ送る
  delay(30);

  myPort.write("s\n");                 // そのまま実行開始
  println("----- CLEAN Start -----");
}
