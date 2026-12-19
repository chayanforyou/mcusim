// Wire (the I2C0 controller, SDA = GPIO21, SCL = GPIO22) against a small
// memory device at 0x50: write two bytes at an address, read them back with
// a repeated start, and probe an address nobody answers.
#include <Wire.h>

void setup() {
  Serial.begin(115200);
  Wire.begin();
  Wire.beginTransmission(0x50);
  Wire.write(0x10);
  Wire.write(0xA5);
  Wire.write(0x3C);
  Serial.printf("write %d\n", Wire.endTransmission());

  Wire.beginTransmission(0x50);
  Wire.write(0x10);
  int e = Wire.endTransmission(false);
  int n = Wire.requestFrom(0x50, 2);
  int a = Wire.read();
  int b = Wire.read();
  Serial.printf("read %d %d %02x %02x\n", e, n, a, b);

  Wire.beginTransmission(0x51);
  Serial.printf("absent %d\n", Wire.endTransmission());
}

void loop() {}
