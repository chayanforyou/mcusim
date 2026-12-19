// Sets a DS1307 (I2C 0x68) to 12:34:56 on Tuesday 2025-11-18 and prints
// the time it reads back every 600 ms. Run by the circuit test in
// crates/engine-core/tests/esp8266.rs.
#include <Wire.h>

static uint8_t bcd(uint8_t v) { return (v / 10) << 4 | (v % 10); }

void setup() {
  Serial.begin(115200);
  Wire.begin();
  Wire.beginTransmission(0x68);
  Wire.write(0);
  const uint8_t t[] = {bcd(56), bcd(34), bcd(12), 3, bcd(18), bcd(11), bcd(25)};
  Wire.write(t, sizeof t);
  Serial.printf("set %d\n", Wire.endTransmission());
}

void loop() {
  Wire.beginTransmission(0x68);
  Wire.write(0);
  Wire.endTransmission();
  Wire.requestFrom(0x68, 7);
  uint8_t r[7] = {};
  for (int k = 0; k < 7 && Wire.available(); k++) r[k] = Wire.read();
  Serial.printf("20%02x-%02x-%02x %02x:%02x:%02x\n", r[6], r[5], r[4], r[2], r[1], r[0]);
  delay(600);
}
