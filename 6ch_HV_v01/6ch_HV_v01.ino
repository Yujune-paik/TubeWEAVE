
#define BLYNK_TEMPLATE_ID "TMPLal6FqMB0"
#define BLYNK_TEMPLATE_NAME "Quickstart Template"
#define BLYNK_AUTH_TOKEN "lvWP0smfWv4iLppR3sWivXcq4ZGRtCMO"
#define BLYNK_PRINT Serial
#include <WiFi.h>
#include <WiFiClient.h>
#include <BlynkSimpleEsp32.h>
char auth[] = BLYNK_AUTH_TOKEN;
// char ssid[] = "xlab";
// char pass[] = "kakehilab";
char ssid[] = "bld2-guest";
char pass[] = "MatsumotoWay";

#include "MCP_DAC.h"
#include <Adafruit_NeoPixel.h>
#include <WebSocketsServer.h>
#define CS1 15
#define CS2 16
#define CS3 17
#define CS4 18

#define CH 0
#define PIN 27
#define NUMPIXELS 6
#define DELAYVAL 10
Adafruit_NeoPixel pixels(NUMPIXELS, PIN, NEO_GRB + NEO_KHZ800);
int brightness = 50;
int step_num = 0;
const int DAC1pin_1ch = 25;
const int DAC2pin_2ch = 26;
MCP4911 MCP1(13,14);
MCP4911 MCP2(13,14);
MCP4911 MCP3(13,14);
MCP4911 MCP4(13,14);
int res;

// WebSocket server (for simple web UI control)
WebSocketsServer webSocket = WebSocketsServer(81);

void wsBroadcastStatus(){
  // very small status message
  String json = String("{\"type\":\"status\"}");
  webSocket.broadcastTXT(json);
}

void webSocketEvent(uint8_t num, WStype_t type, uint8_t * payload, size_t length){
  switch(type){
    case WStype_CONNECTED: {
      webSocket.sendTXT(num, "{\"type\":\"log\",\"msg\":\"WS connected\"}");
      wsBroadcastStatus();
    } break;
    case WStype_TEXT: {
      String txt;
      for(size_t i=0;i<length;i++) txt += (char)payload[i];
      // Minimal parser: expect {"type":"control","cmd":"set","ch":N,"percent":P}
      if (txt.indexOf("\"type\":\"control\"") >= 0){
        if (txt.indexOf("\"cmd\":\"off_all\"") >= 0){
          all_power_off();
        } else if (txt.indexOf("\"cmd\":\"set\"") >= 0){
          // parse ch
          int ch = -1; int pc = -1;
          int k = txt.indexOf("\"ch\":");
          if (k >= 0){
            int k2 = txt.indexOf(',', k+5);
            String sv = (k2>k)? txt.substring(k+5, k2) : txt.substring(k+5);
            ch = sv.toInt();
          }
          int p = txt.indexOf("\"percent\":");
          if (p >= 0){
            int p2 = txt.indexOf('}', p+10);
            int pcomma = txt.indexOf(',', p+10);
            int pend = (p2>=0 && pcomma>=0) ? min(p2,pcomma) : max(p2,pcomma);
            if (pend < 0) pend = txt.length();
            String sp = txt.substring(p+10, pend);
            pc = sp.toInt();
          }
          if (ch >= 0 && ch <= 5 && pc >= 0 && pc <= 100){
            hv_output(ch, pc);
          }
        }
      }
      webSocket.sendTXT(num, "{\"type\":\"log\",\"msg\":\"RX OK\"}");
      wsBroadcastStatus();
    } break;
    default: break;
  }
}

//blynk virtual pin
int val_v0;         //styled button - connection
WidgetLED led1(V1); //led - i/o
int val_v2;         //styled button   - 1ch EHD pump
float val_v3;       //slider settings - 1ch output value
int val_v4;         //styled button   - 2ch EHD pump
float val_v5;       //slider settings - 2ch output value
int val_v6;         //styled button   - 3ch EHD pump
float val_v7;       //slider settings - 3ch output value
int val_v8;         //styled button   - 4ch EHD pump
float val_v9;       //slider settings - 4ch output value
int val_v10;        //styled button  - 5ch EHD pump
float val_v11;       //slider settings - 5ch output value
int val_v12;        //styled button  - 6ch EHD pump
float val_v13;      //slider settings - 6ch output value
int val_loop;        //styled button  - 6ch EHD pump

void initialcolor(){
  int i = 0;
  while(i<300){
    // ストリップの長さに沿って色相環（65536の範囲）を1回転させる量だけピクセルの色相をオフセットします。
    int pixelHue = step_num;
    // int pixelHue = step_num + (65536L / pixels.numPixels());
    // ColorHSV関数に色相(0 to 65535)を渡し、その結果をgamma32()でガンマ補正します。
    pixels.setPixelColor(0, pixels.gamma32(pixels.ColorHSV(pixelHue)));
    pixels.setPixelColor(1, pixels.gamma32(pixels.ColorHSV(pixelHue)));
    pixels.setPixelColor(2, pixels.gamma32(pixels.ColorHSV(pixelHue)));
    pixels.show();
    step_num += 256;
    if (step_num == 65536) {
      step_num = 0;
    }
    i++;
    Serial.print("loop number :");
    Serial.println(i);
    delay(DELAYVAL);
  }
  Serial.println("");
  pixels.setPixelColor(0, pixels.Color(0, 0, 0));
  pixels.setPixelColor(1, pixels.Color(0, 0, 0));
  pixels.setPixelColor(2, pixels.Color(0, 0, 0));
  delay(1000);
  pixels.show();
  pixels.setPixelColor(0, pixels.Color(0,179,121));
  pixels.setPixelColor(1, pixels.Color(0,179,121));
  pixels.setPixelColor(2, pixels.Color(0,179,121));
  pixels.show();
  delay(1000);
  pixels.setPixelColor(0, pixels.Color(0, 0, 0));
  pixels.setPixelColor(1, pixels.Color(0, 0, 0));
  pixels.setPixelColor(2, pixels.Color(0, 0, 0));
  pixels.show();
  delay(1);
}

int color_range(int val){
  if(val>255){
    val=255;
  }else if(val<0){
    val=0;
  }
  return val;
}

void set_color(int i, int r, int g, int b){
  r = color_range(r);
  g = color_range(g);
  b = color_range(b);
  pixels.setPixelColor(i, pixels.Color(r, g, b));
  pixels.show();
}

int channelToLedIndex(int channel){
  if(channel==0) return 5;
  if(channel==1) return 4;
  if(channel==2) return 3;
  if(channel==3) return 2;
  if(channel==4) return 1;
  if(channel==5) return 0;
  return -1;
}

void set_channel_led(int channel, int percent){
  int idx = channelToLedIndex(channel);
  if(idx < 0) return;
  if(percent > 0) set_color(idx, 0, 0, 127);
  else            set_color(idx, 0, 0, 0);
}

void hv_output(int channel, int percent){
  if(percent < 0) percent = 0;
  if(percent > 100) percent = 100;

  if(channel==0){
    int value10 = (percent * 1023 + 50) / 100;
    MCP1.write(value10, CH);
    set_channel_led(0, percent);
  }else if(channel==1){
    int value10 = (percent * 1023 + 50) / 100;
    MCP2.write(value10, CH);
    set_channel_led(1, percent);
  }else if(channel==2){
    int value10 = (percent * 1023 + 50) / 100;
    MCP3.write(value10, CH);
    set_channel_led(2, percent);
  }else if(channel==3){
    int value10 = (percent * 1023 + 50) / 100;
    MCP4.write(value10, CH);
    set_channel_led(3, percent);
  }else if(channel==4){
    int value8 = (percent * 255 + 50) / 100;
    dacWrite(DAC1pin_1ch, value8);
    set_channel_led(4, percent);
  }else if(channel==5){
    int value8 = (percent * 255 + 50) / 100;
    dacWrite(DAC2pin_2ch, value8);
    set_channel_led(5, percent);
  }
}

void all_power_off(){
  MCP1.write(0, CH);
  MCP2.write(0, CH);
  MCP3.write(0, CH);
  MCP4.write(0, CH);
  dacWrite(DAC1pin_1ch, 0);
  dacWrite(DAC2pin_2ch, 0);
  set_color(0,0,0,0);
  set_color(1,0,0,0);
  set_color(2,0,0,0);
  set_color(3,0,0,0);
  set_color(4,0,0,0);
  set_color(5,0,0,0);
  delay(250);
  set_color(0,255,255,255);
  set_color(1,255,255,255);
  set_color(2,255,255,255);
  set_color(3,255,255,255);
  set_color(4,255,255,255);
  set_color(5,255,255,255);
  delay(750);
  set_color(0,0,179,121);
  set_color(1,0,179,121);
  set_color(2,0,179,121);
  set_color(3,0,179,121);
  set_color(4,0,179,121);
  set_color(5,0,179,121);
  delay(750);
  set_color(0,0,0,0);
  set_color(1,0,0,0);
  set_color(2,0,0,0);
  set_color(3,0,0,0);
  set_color(4,0,0,0);
  set_color(5,0,0,0);
  Serial.println(":: All Power OFF :: ");
  Serial.println("");
}

void setup() {
  Blynk.begin(auth, ssid, pass);
  pixels.begin();
  delay(10);
  Serial.begin(115200);
  pixels.begin();
  pixels.setBrightness(brightness);
  SPI.begin();
  MCP1.begin(CS1);
  MCP2.begin(CS2);
  MCP3.begin(CS3);
  MCP4.begin(CS4);
  // res = MCP.maxValue();
  // Serial.print("MAXVALUE:\t");
  // Serial.println(res);
  pinMode(DAC1pin_1ch, OUTPUT);
  pinMode(DAC2pin_2ch, OUTPUT);
  initialcolor();
  Serial.println("This is a 6ch HV Control Unit - 01");
  Serial.println("");
  Serial.print("WiFi connected. IP: ");
  Serial.println(WiFi.localIP());
  val_v3 = 0; //initial value of EHD1
  val_v5 = 0; //initial value of EHD2
  val_v7 = 0; //initial value of EHD3
  val_v9 = 0; //initial value of EHD4
  val_v11 = 0; //initial value of EHD5
  val_v13 = 0; //initial value of EHD6

  // Start WebSocket server
  webSocket.begin();
  webSocket.onEvent(webSocketEvent);
}

void loop() {
  Blynk.run();
  webSocket.loop();
  delay(1);
}

//V0 - styled button, V1 - LED -- Connection
BLYNK_WRITE(V0){
  val_v0 = param.asInt();
  // Serial.print("V0 : ");
  // Serial.println(val_v0);
  if(val_v0 == 1){
    led1.on();
    Serial.println(":::::Power ON:::::");
    Serial.println("");
  }else{
    Serial.println(":::::Power OFF:::::");
    all_power_off();
    Serial.println("---------------------------------------------------");
    Serial.println("---------------------------------------------------");
    led1.off();
  }
}

//V2 - styled button -- 1ch EHD pump - ON/OFF
BLYNK_WRITE(V2){
  // Serial.println("BLYNK_WRITE(V2)");
  if(val_v0==1){
    val_v2 = param.asInt();
    if(val_v2==1){
      Serial.println("EHD0 pump ON::");
      Serial.println("");
      // Serial.print("val_v2 :");
      // Serial.println(val_v2);
      hv_output(0, (int)val_v3);
    }else{
      hv_output(0, 0);
      Serial.println("EHD0 pump OFF::");
      // Serial.print("val_v2 :");
      // Serial.println(val_v2);
      Serial.println("");
      Serial.println("---------------------------------------------------");
      Serial.println("");
    }
  }
}

//V3 - slider settings -- 1ch output value - output value
BLYNK_WRITE(V3){
  // Serial.println("BLYNK_WRITE(V3)");
  if(val_v0 == 1){
    val_v3 = param.asInt(); //0~100
    Serial.print("output ratio: ");
    Serial.print(val_v3);
    Serial.println(" % ");
    if(val_v2==1){
      hv_output(0, (int)val_v3);
    }
  }
}

//V4 - styled button -- 2ch EHD pump - ON/OFF
BLYNK_WRITE(V4){
  if(val_v0==1){
    val_v4 = param.asInt();
    if(val_v4==1){
      Serial.println("EHD1 pump ON::");
      Serial.println("");
      hv_output(1, (int)val_v5);
    }else{
      hv_output(1, 0);
      Serial.println("EHD1 pump OFF::");
      Serial.println("");
      Serial.println("---------------------------------------------------");
      Serial.println("");
    }
  }
}

//V5 - slider settings -- 2ch output value - output value
BLYNK_WRITE(V5){
  if(val_v0 == 1){
    val_v5 = param.asInt(); //0~100
    Serial.print("output ratio: ");
    Serial.print(val_v5);
    Serial.println(" % ");
    if(val_v4==1){
      hv_output(1, (int)val_v5);
    }
  }
}

//V6 - styled button -- 3ch EHD pump - ON/OFF
BLYNK_WRITE(V6){
  if(val_v0==1){
    val_v6 = param.asInt();
    if(val_v6==1){
      Serial.println("EHD2 pump ON::");
      Serial.println("");
      hv_output(2, (int)val_v7);
    }else{
      hv_output(2, 0);
      Serial.println("EHD2 pump OFF::");
      Serial.println("");
      Serial.println("---------------------------------------------------");
      Serial.println("");
    }
  }
}

//V7 - slider settings -- 3ch output value - output value
BLYNK_WRITE(V7){
  if(val_v0 == 1){
    val_v7 = param.asInt(); //0~100
    Serial.print("output ratio: ");
    Serial.print(val_v7);
    Serial.println(" % ");
    if(val_v6==1){
      hv_output(2, (int)val_v7);
    }
  }
}

//V8 - styled button -- 4ch EHD pump - ON/OFF
BLYNK_WRITE(V8){
  if(val_v0==1){
    val_v8 = param.asInt();
    if(val_v8==1){
      Serial.println("EHD3 pump ON::");
      Serial.println("");
      hv_output(3, (int)val_v9);
    }else{
      hv_output(3, 0);
      Serial.println("EHD3 pump OFF::");
      Serial.println("");
      Serial.println("---------------------------------------------------");
      Serial.println("");
    }
  }
}

//V9 - slider settings -- 4ch output value - output value
BLYNK_WRITE(V9){
  if(val_v0 == 1){
    val_v9 = param.asInt(); //0~100
    Serial.print("output ratio: ");
    Serial.print(val_v9);
    Serial.println(" % ");
    if(val_v8==1){
      hv_output(3, (int)val_v9);
    }
  }
}

//V10 - styled button -- 5ch EHD pump - ON/OFF
BLYNK_WRITE(V10){
  // Serial.println("BLYNK_WRITE(V4)");
  if(val_v0==1){
    val_v10 = param.asInt();
    if(val_v10==1){
      Serial.println("EHD4 pump ON::");
      Serial.println("");
      // Serial.print("val_v4 :");
      // Serial.println(val_v4);
      hv_output(4, (int)val_v11);
    }else{
      hv_output(4, 0);
      Serial.println("EHD4 pump OFF::");
      // Serial.print("val_v4 :");
      // Serial.println(val_v4);
      Serial.println("");
      Serial.println("---------------------------------------------------");
      Serial.println("");
    }
  }
}

//V11 - slider settings -- 5ch output value - output value
BLYNK_WRITE(V11){
  // Serial.println("BLYNK_WRITE(V5)");
  if(val_v0==1){
    val_v11 = param.asInt(); //0~100
    Serial.print("output ratio: ");
    Serial.print(val_v11);
    Serial.println(" % ");
    if(val_v10 == 1){
      hv_output(4, (int)val_v11);
    }
  }
}

//V12 - styled button -- 6ch EHD pump - ON/OFF
BLYNK_WRITE(V12){
  if(val_v0==1){
    val_v12 = param.asInt();
    if(val_v12==1){
      Serial.println("EHD5 pump ON::");
      Serial.println("");
      // Serial.print("val_v6 :");
      // Serial.println(val_v6);
      hv_output(5, (int)val_v13);
    }else{
      hv_output(5, 0);
      Serial.println("EHD5 pump OFF::");
      // Serial.print("val_v6 :");
      // Serial.println(val_v6);
      Serial.println("");
      Serial.println("---------------------------------------------------");
      Serial.println("");
    }
  }
}

//V13 - slider settings -- 6ch output value - output value
BLYNK_WRITE(V13){
  // Serial.println("BLYNK_WRITE(V7)");
  if(val_v0==1){
    val_v13 = param.asInt(); //0~100
    Serial.print("output ratio: ");
    Serial.print(val_v13);
    Serial.println(" % ");
    if(val_v12 == 1){
      hv_output(5, (int)val_v13);
    }
  }
}

//V14 loop

BLYNK_WRITE(V14){
  if(val_v0==1){
    if(val_loop==1){
      // loopの関数を記載
    }
  }
}
