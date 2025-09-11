// ===== BLYNK / LIBS =====
#define BLYNK_TEMPLATE_ID "TMPLal6FqMB0"
#define BLYNK_TEMPLATE_NAME "Quickstart Template"
#define BLYNK_AUTH_TOKEN "lvWP0smfWv4iLppR3sWivXcq4ZGRtCMO"
#define BLYNK_PRINT Serial

#include <WiFi.h>
#include <WiFiClient.h>
#include <BlynkSimpleEsp32.h>
#include "MCP_DAC.h"
#include <Adafruit_NeoPixel.h>
// ===== Added for Web connectivity =====
#include <WebSocketsServer.h>
#include <WiFiUdp.h>
#include <ArduinoJson.h>

// Optional: Use ArduinoJson if you want robust JSON parsing later
// #include <ArduinoJson.h>

// Forward declarations of globals defined later
#ifndef PATTERN_BLOCK_DEFINED
#define PATTERN_BLOCK_DEFINED
struct PatternStep {
  uint8_t ch0;              // 0–100 (%)
  uint8_t ch1;              // 0–100 (%)
  uint8_t ch2;              // 0–100 (%)
  unsigned long duration;   // ms
};
#ifndef MAX_STEPS
#define MAX_STEPS 50
#endif
PatternStep pattern[MAX_STEPS];
int totalSteps = 0;
unsigned long stepStart = 0;
int currentStep = 0;
bool patternActive = false;
#endif

// ===== Wi-Fi / PINS =====
char auth[] = BLYNK_AUTH_TOKEN;
char ssid[] = "bld2-guest";
char pass[] = "MatsumotoWay";

#define CS      15
#define DAC1pin 25
#define DAC2pin 26
#define LED_PIN 27
#define NUMPIXELS 3

Adafruit_NeoPixel pixels(NUMPIXELS, LED_PIN, NEO_GRB + NEO_KHZ800);
// MCP4911 MOSI=13, SCK=14（配線に合わせて）
// 必要なら SPI.begin(14, -1, 13, CS); に変更
MCP4911 MCP(13, 14);

// ===== WebSocket / UDP (discovery) =====
WebSocketsServer webSocket = WebSocketsServer(81);
WiFiUDP udp;
unsigned long lastBroadcastMs = 0;
unsigned long lastStatusMs = 0;
unsigned long lastBlinkMs = 0;
bool blinkOn = false;
int wsClientCount = 0;
unsigned long ackBlinkUntilMs = 0; // pattern受信直後の確認点滅用

void udpBroadcastInfo() {
  IPAddress ip = WiFi.localIP();
  if (ip[0] == 0) return; // not connected yet
  IPAddress bcast = ip;
  bcast[3] = 255; // x.x.x.255
  String payload = String("TWV1:{\"name\":\"tubeweave\",\"ip\":\"") + ip.toString() +
                   "\",\"ws_port\":81,\"http_port\":80,\"mac\":\"" + WiFi.macAddress() + "\"}";
  udp.beginPacket(bcast, 12345);
  udp.print(payload);
  udp.endPacket();
}

void wsBroadcastStatus() {
  // Minimal status JSON (keep it small)
  // {"type":"status","patternActive":bool,"currentStep":int,"totalSteps":int}
  String json = String("{\"type\":\"status\",\"patternActive\":") + (patternActive ? "true" : "false") +
                ",\"currentStep\":" + currentStep + ",\"totalSteps\":" + totalSteps + "}";
  webSocket.broadcastTXT(json);
}

void webSocketEvent(uint8_t num, WStype_t type, uint8_t * payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED: {
      IPAddress ip = webSocket.remoteIP(num);
      Serial.printf("[WS] Client %u connected: %s\n", num, ip.toString().c_str());
      wsClientCount++;
      String msg = String("{\"type\":\"log\",\"msg\":\"WS connected\"}");
      webSocket.sendTXT(num, msg);
      wsBroadcastStatus();
    } break;
    case WStype_DISCONNECTED:
      Serial.printf("[WS] Client %u disconnected\n", num);
      if (wsClientCount > 0) wsClientCount--;
      break;
    case WStype_TEXT: {
      // For now, just echo log and handle a few simple controls
      String txt;
      for (size_t i = 0; i < length; i++) txt += (char)payload[i];
      Serial.printf("[WS] RX: %s\n", txt.c_str());

      // Very simple parser for minimal commands to confirm connectivity
      if (txt.indexOf("\"type\":\"control\"") >= 0) {
        if (txt.indexOf("\"cmd\":\"start\"") >= 0) startPattern();
        else if (txt.indexOf("\"cmd\":\"stop\"") >= 0) stopPattern();
      } else if (txt.indexOf("\"type\":\"buffer\"") >= 0 && txt.indexOf("\"cmd\":\"clear\"") >= 0) {
        // Same as CLR serial command
        patternActive = false; all_power_off();
        totalSteps = 0; currentStep = 0; stepStart = 0;
        Serial.println(":: Cleared pattern buffer (WS) ::");
      } else if (txt.indexOf("\"type\":\"pattern\"") >= 0) {
        // Parse JSON and fill pattern[]
        StaticJsonDocument<2048> doc;
        DeserializationError err = deserializeJson(doc, txt);
        if (err) {
          Serial.printf(":: JSON parse error: %s ::\n", err.c_str());
        } else {
          JsonArray steps = doc["steps"].as<JsonArray>();
          if (steps.isNull() || steps.size() == 0) {
            Serial.println(":: Pattern steps missing/empty ::");
          } else {
            // Reset buffer
            patternActive = false; all_power_off();
            totalSteps = 0; currentStep = 0; stepStart = 0;

            for (JsonVariant v : steps) {
              if (totalSteps >= MAX_STEPS) { Serial.println(":: Pattern buffer full ::"); break; }
              int p0 = v["ch0"] | 0;
              int p1 = v["ch1"] | 0;
              unsigned long dur = v["duration"] | 0UL;

              pattern[totalSteps].ch0 = (uint8_t)constrain(p0, 0, 100);
              pattern[totalSteps].ch1 = (uint8_t)constrain(p1, 0, 100);
              pattern[totalSteps].ch2 = 0;
              pattern[totalSteps].duration = (unsigned long)(dur);

              Serial.printf("WS PARSED: #%d ch0=%u%% ch1=%u%% dur=%lums\n",
                            totalSteps,
                            pattern[totalSteps].ch0,
                            pattern[totalSteps].ch1,
                            pattern[totalSteps].duration);
              totalSteps++;
            }
            Serial.printf(":: Pattern loaded via WS: %d step(s) ::\n", totalSteps);
            // ACK blink already handled earlier; keep as is or extend duration
            ackBlinkUntilMs = millis() + 600; // extend a bit to notice
          }
        }
      }

      String ack = String("{\"type\":\"log\",\"msg\":\"RX OK\"}");
      webSocket.sendTXT(num, ack);
      wsBroadcastStatus();
    } break;
    default:
      break;
  }
}

// ===== DATA MODEL (0–100% を保持) =====
#ifndef PATTERN_BLOCK_DEFINED
struct PatternStep {
  uint8_t ch0;              // 0–100 (%)
  uint8_t ch1;              // 0–100 (%)
  uint8_t ch2;              // 0–100 (%)
  unsigned long duration;   // ms
};
#ifndef MAX_STEPS
#define MAX_STEPS 50
#endif
PatternStep pattern[MAX_STEPS];
int totalSteps = 0;
unsigned long stepStart = 0;
int currentStep = 0;
bool patternActive = false;
#endif

// ===== LED helper =====
void set_color(int logical_ch, int brightness) {
  int led_index = (logical_ch == 0) ? 2 : (logical_ch == 1) ? 1 : (logical_ch == 2) ? 0 : -1;
  if (led_index < 0) return;
  if (brightness > 0) pixels.setPixelColor(led_index, pixels.Color(0, 0, brightness));
  else                pixels.setPixelColor(led_index, 0);
  pixels.show();
}

// ===== OUTPUT: percent(0–100) を実出力へ変換 =====
void hv_output(int channel, int percent) {
  percent = constrain(percent, 0, 100);
  if (channel == 0) {                 // MCP4911: 10bit
    int val10 = (percent * 1023 + 50) / 100;  // 0–100% → 0–1023（四捨五入）
    MCP.write(val10, 0);
    set_color(0, percent ? 127 : 0);
  } else if (channel == 1) {          // ESP32 DAC25: 8bit
    int val8 = (percent * 255 + 50) / 100;    // 0–100% → 0–255
    dacWrite(DAC1pin, val8);
    set_color(1, percent ? 127 : 0);
  } else if (channel == 2) {          // ESP32 DAC26: 8bit
    int val8 = (percent * 255 + 50) / 100;
    dacWrite(DAC2pin, val8);
    set_color(2, percent ? 127 : 0);
  }
}

void all_power_off() {
  MCP.write(0, 0);
  dacWrite(DAC1pin, 0);
  dacWrite(DAC2pin, 0);
  for (int i = 0; i < NUMPIXELS; i++) pixels.setPixelColor(i, 0);
  pixels.show();
  Serial.println(":: All Power OFF ::");
}

// ===== PATTERN EXECUTION =====
void playPattern() {
  unsigned long now = millis();
  if (currentStep < totalSteps) {
    if (stepStart == 0) {
      hv_output(0, pattern[currentStep].ch0);
      hv_output(1, pattern[currentStep].ch1);
      hv_output(2, pattern[currentStep].ch2); // 未使用なら0のまま
      stepStart = now;
      Serial.printf("Step: %d  ch0=%u%% ch1=%u%% ch2=%u%% dur=%lums\n",
                    currentStep,
                    pattern[currentStep].ch0,
                    pattern[currentStep].ch1,
                    pattern[currentStep].ch2,
                    pattern[currentStep].duration);
    } else if (now - stepStart >= pattern[currentStep].duration) {
      currentStep++;
      stepStart = 0;
    }
  } else {
    patternActive = false;
    all_power_off();
    currentStep = 0;
    Serial.println(":: Pattern finished ::");
  }
}

// ===== SERIAL DATA PARSING (4列: id, ch0%, ch1%, duration) =====
void parsePatternLine(String line) {
  line.trim();
  if (line.indexOf(',') <= 0) return;

  long v[4];
  int idx = 0;
  int last = -1;
  for (int i = 0; i < 3; i++) {
    int k = line.indexOf(',', last + 1);
    if (k < 0) return; // 4列なければ無視
    v[idx++] = line.substring(last + 1, k).toInt();
    last = k;
  }
  v[idx] = line.substring(last + 1).toInt();

  if (totalSteps >= MAX_STEPS) { Serial.println(":: Pattern buffer full ::"); return; }

  int p0 = (int)v[1];   // ch0 %
  int p1 = (int)v[2];   // ch1 %
  long dur = v[3];

  pattern[totalSteps].ch0 = (uint8_t)constrain(p0, 0, 100);
  pattern[totalSteps].ch1 = (uint8_t)constrain(p1, 0, 100);
  pattern[totalSteps].ch2 = 0; // 必要になったら5列化で
  pattern[totalSteps].duration = (unsigned long)(dur < 0 ? 0 : dur);

  Serial.printf("PARSED: ch0=%u%% ch1=%u%% dur=%lums\n",
                pattern[totalSteps].ch0,
                pattern[totalSteps].ch1,
                pattern[totalSteps].duration);

  totalSteps++;
}

// ===== BLYNK BUTTON (Optional) =====
BLYNK_WRITE(V1) {
  if (param.asInt() == 1) {
    if (totalSteps > 0) { currentStep = 0; stepStart = 0; patternActive = true; }
    Serial.println(":: Pattern Execution Start (Blynk) ::");
  } else {
    patternActive = false;
    all_power_off();
    Serial.println(":: Pattern Execution Stopped (Blynk) ::");
  }
}

// ===== CONTROL FUNCS =====
void startPattern() {
  if (totalSteps > 0) {
    currentStep = 0; stepStart = 0; patternActive = true;
    Serial.println(":: Pattern Execution Start ::");
  } else {
    Serial.println(":: No pattern loaded ::");
  }
}

void stopPattern() {
  patternActive = false;
  all_power_off();
  Serial.println(":: Pattern Execution Stopped ::");
}

// ===== SETUP & LOOP =====
void setup() {
  Serial.begin(115200);
  SPI.begin();             // 必要なら: SPI.begin(14, -1, 13, CS);
  MCP.begin(CS);

  pinMode(DAC1pin, OUTPUT);
  pinMode(DAC2pin, OUTPUT);

  pixels.begin();
  pixels.clear();
  pixels.show();

  Blynk.begin(auth, ssid, pass);      // オフライン運用なら非ブロッキング化も可
  all_power_off();

  // WiFi接続後にIPを表示（シリアルモニタで確認用）
  Serial.print(":: WiFi connected. IP: ");
  Serial.println(WiFi.localIP());

  Serial.println(":: Pattern Controller Ready (0–100% mode) ::");

  // Start WebSocket and UDP after WiFi ready
  webSocket.begin();
  webSocket.onEvent(webSocketEvent);
  // udp.begin is optional for broadcast-only, but safe to bind any port
  udp.begin(12345);
  // First broadcast soon after boot
  lastBroadcastMs = millis();
  lastStatusMs = millis();
}

void loop() {
  Blynk.run();

  // Handle WebSocket
  webSocket.loop();

  if (Serial.available()) {
    String line = Serial.readStringUntil('\n');
    line.trim();
    if (!line.length()) return;

    // ログ
    Serial.println("RX: " + line);

    // クリアコマンド（Processing から送っている）
    if (line == "CLR") {
      patternActive = false; all_power_off();
      totalSteps = 0; currentStep = 0; stepStart = 0;
      Serial.println(":: Cleared pattern buffer ::");
      return;
    }

    if (line.length() == 1 && (line == "s" || line == "x")) {
      if (line == "s") startPattern();
      if (line == "x") stopPattern();
    } else {
      parsePatternLine(line);   // id,ch0%,ch1%,duration
    }
  }

  if (patternActive) playPattern();

  // Periodic UDP broadcast (every 5s)
  unsigned long now = millis();
  if (now - lastBroadcastMs >= 5000) {
    udpBroadcastInfo();
    lastBroadcastMs = now;
  }

  // Periodic status WS (every 1s)
  if (now - lastStatusMs >= 1000) {
    wsBroadcastStatus();
    lastStatusMs = now;
  }

  // LED connection/pattern indicator on NeoPixel pixel 0 (blue channel)
  // 優先度: 未接続スロー点滅 < 受信ACK高速点滅 < 実行中パルス < 接続常時点灯
  if (wsClientCount <= 0) {
    // 未接続: 0.5sトグル（40 → 0）
    if (now - lastBlinkMs >= 500) {
      lastBlinkMs = now;
      blinkOn = !blinkOn;
      uint8_t b = blinkOn ? 40 : 0;
      pixels.setPixelColor(0, pixels.Color(0, 0, b));
      pixels.show();
    }
  } else if (ackBlinkUntilMs && now < ackBlinkUntilMs) {
    // 受信直後ACK: 150msトグル（80 → 0）
    if (now - lastBlinkMs >= 150) {
      lastBlinkMs = now;
      blinkOn = !blinkOn;
      uint8_t b = blinkOn ? 80 : 0;
      pixels.setPixelColor(0, pixels.Color(0, 0, b));
      pixels.show();
    }
  } else if (patternActive) {
    // 実行中: しっとりパルス（20..80 をゆっくり往復）
    // 周期 ~1200ms
    uint16_t phase = now % 1200;
    float t = phase / 1200.0f;                 // 0..1
    float s = 0.5f - 0.5f * cosf(2 * PI * t);  // 0..1 (cosine ease)
    uint8_t b = (uint8_t)(20 + s * (80 - 20));
    pixels.setPixelColor(0, pixels.Color(0, 0, b));
    pixels.show();
  } else {
    // 接続中・待機: 常時点灯（40）
    pixels.setPixelColor(0, pixels.Color(0, 0, 40));
    pixels.show();
  }
}
