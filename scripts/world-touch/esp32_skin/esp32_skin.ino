// Example only: ESP32-S3 + 16-channel analog mux + individually wired force sensors.
// Confirm pinout, input voltage range and divider against your exact dev board.
// No robot actuators, mains, battery charging or equipment control.
#include <Arduino.h>
constexpr int SELECT_PINS[4] = {4,5,6,7};
constexpr int ADC_PIN=1; // ADC1; verify board mapping
constexpr int CHANNELS=16;
uint32_t seq=0;
uint32_t lastFrame=0;
void setup(){
  Serial.begin(115200);
  analogReadResolution(12);
  for(int i=0;i<4;i++)pinMode(SELECT_PINS[i],OUTPUT);
  pinMode(ADC_PIN,INPUT);
}
void loop(){
  uint32_t now=millis();
  if((uint32_t)(now-lastFrame)<20)return;
  lastFrame=now;
  int values[CHANNELS];
  for(int ch=0;ch<CHANNELS;ch++){
    for(int bit=0;bit<4;bit++)digitalWrite(SELECT_PINS[bit],(ch>>bit)&1);
    delayMicroseconds(150);
    analogRead(ADC_PIN);
    values[ch]=analogRead(ADC_PIN);
  }
  Serial.printf("{\"schema\":\"brainsnn-tactile-frame/v1\",\"origin\":\"recorded\",\"deviceId\":\"esp32-skin-01\",\"seq\":%lu,\"tMs\":%lu,\"raw\":[",(unsigned long)++seq,(unsigned long)now);
  for(int i=0;i<CHANNELS;i++){if(i)Serial.print(',');Serial.print(values[i]);}
  Serial.println("]}");
}
