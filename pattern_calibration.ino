#define BLYNK_TEMPLATE_ID "TMPLal6FqMB0"
#define BLYNK_TEMPLATE_NAME "Quickstart Template"
#define BLYNK_AUTH_TOKEN "lvWP0smfWv4iLppR3sWivXcq4ZGRtCMO"
#define BLYNK_PRINT Serial

#include <WiFi.h>
#include <WiFiClient.h>
#include <BlynkSimpleEsp32.h>
#include "MCP_DAC.h"
#include <Adafruit_NeoPixel.h>

char auth[] = BLYNK_AUTH_TOKEN;
char ssid[] = "bld2-guest";
char pass[] = "MatsumotoWay";

#define CS 15
#define DAC1pin 25
#define DAC2pin 26
#define LED_PIN 27
#define NUMPIXELS 3

Adafruit_NeoPixel pixels(NUMPIXELS, LED_PIN, NEO_GRB + NEO_KHZ800);
MCP4911 MCP(13, 14);

struct PatternStep {
  uint8_t ch0;
  uint8_t ch1;
  uint8_t ch2;
  unsigned long duration;
};

PatternStep pattern[] = {
 // {80,60,0,1500}
{75,70,0,30000},
{85,80,0,30000},
// {75,60,0,1500},
//{95,80,0,1500},
//  {80,60,0,1500}






 
  //{73,60,0,2000}


  // {80, 70, 0, 12000},
  // {85,  70, 0, 700},
  // {70, 70, 0, 1500},
  // {85,  70, 0, 700},
  // {70, 70, 0, 1500},
  // {85,  70, 0, 700},
  // {70, 70, 0, 1500}

 
  
};

const int totalSteps = sizeof(pattern) / sizeof(pattern[0]);
unsigned long stepStart = 0;
int currentStep = 0;
bool patternActive = false;

// LED出力: 青で点灯、インデックス修正済
void set_color(int logical_ch, int brightness) {
  int led_index;
  if (logical_ch == 0) led_index = 2;      // ch0 → LED[2]
  else if (logical_ch == 1) led_index = 1; // ch1 → LED[1]
  else if (logical_ch == 2) led_index = 0; // ch2 → LED[0]
  else return;

  if (brightness > 0) {
    pixels.setPixelColor(led_index, pixels.Color(0, 0, brightness));
  } else {
    pixels.setPixelColor(led_index, 0);
  }
  pixels.show();
}

void hv_output(int channel, unsigned int percent) {
  if (channel == 0) {
    int val = map(percent, 0, 100, 0, 1023);
    MCP.write(val, 0);
    set_color(0, val > 0 ? 127 : 0);
  } else if (channel == 1) {
    int val = map(percent, 0, 100, 0, 255);
    dacWrite(DAC1pin, val);
    set_color(1, val > 0 ? 127 : 0);
  } else if (channel == 2) {
    int val = map(percent, 0, 100, 0, 255);
    dacWrite(DAC2pin, val);
    set_color(2, val > 0 ? 127 : 0);
  }
}

void all_power_off() {
  MCP.write(0, 0);
  dacWrite(DAC1pin, 0);
  dacWrite(DAC2pin, 0);
  for (int i = 0; i < NUMPIXELS; i++) {
    pixels.setPixelColor(i, 0);
  }
  pixels.show();
  Serial.println(":: All Power OFF ::");
}

void single_pattern() {
  if (!patternActive) return;

  unsigned long now = millis();

  if (currentStep < totalSteps) {
    if (stepStart == 0) {
      hv_output(0, pattern[currentStep].ch0);
      hv_output(1, pattern[currentStep].ch1);
      hv_output(2, pattern[currentStep].ch2);
      stepStart = now;
      Serial.print("Step: ");
      Serial.println(currentStep);
    } else if (now - stepStart >= pattern[currentStep].duration) {
      currentStep++;
      stepStart = 0;
    }
  } else {
    patternActive = false;
    all_power_off();
    currentStep = 0;
    stepStart = 0;
    Serial.println(":: Pattern finished ::");
  }
}

void setup() {
  Serial.begin(115200);
  SPI.begin();
  MCP.begin(CS);

  pinMode(DAC1pin, OUTPUT);
  pinMode(DAC2pin, OUTPUT);

  pixels.begin();
  pixels.clear();
  pixels.show();

  Blynk.begin(auth, ssid, pass);
  all_power_off();

  Serial.println(":: 3ch HV Controller Ready ::");
  Serial.println(":: Send 's' to start pattern, 'x' to stop");
}

void loop() {
  Blynk.run();
  single_pattern();

  if (Serial.available()) {
    char c = Serial.read();
    if (c == 's') {
      patternActive = true;
      currentStep = 0;
      stepStart = 0;
      Serial.println(":: Start pattern ::");
    } else if (c == 'x') {
      patternActive = false;
      all_power_off();
      Serial.println(":: Stop pattern ::");
    }
  }
}

