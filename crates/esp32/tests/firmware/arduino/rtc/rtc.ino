// Wire (I2C0, SDA = GPIO21, SCL = GPIO22) sets a DS1307 (address 0x68) to
// 23:59:59 on Wednesday 2025-12-31, then reads the time back once a
// second. Run by the circuit test in crates/engine-core/tests/esp32.rs.
#include <Wire.h>

static uint8_t bcd(uint8_t v) { return (v / 10) << 4 | (v % 10); }

void setup() {
  Serial.begin(115200);
  Wire.begin();
  const uint8_t t[] = {0, bcd(59), bcd(59), bcd(23), 4, bcd(31), bcd(12), bcd(25)};
  Wire.beginTransmission(0x68);
  Wire.write(t, sizeof t);
  Serial.printf("set %d\n", Wire.endTransmission());
}

void loop() {
  uint8_t r[7] = {};
  Wire.beginTransmission(0x68);
  Wire.write(0);
  int e = Wire.endTransmission(false);
  int n = Wire.requestFrom(0x68, 7);
  for (int k = 0; k < n && k < 7; k++) r[k] = Wire.read();
  Serial.printf("%d %d 20%02x-%02x-%02x %02x:%02x:%02x\n", e, n, r[6], r[5], r[4], r[2], r[1], r[0]);
  delay(1000);
}
