// Wire (bit-banged I2C on GPIO4 = SDA, GPIO5 = SCL) against a small memory
// device at 0x50, run by tests/i2c.rs: the first byte written sets the
// device's address pointer.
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
  int e = Wire.endTransmission(false);  // repeated start
  int n = Wire.requestFrom(0x50, 2);
  Serial.printf("read %d %d", e, n);
  while (Wire.available()) Serial.printf(" %02x", Wire.read());
  Serial.println();

  Wire.beginTransmission(0x51);
  Serial.printf("absent %d\n", Wire.endTransmission());
}

void loop() {}
