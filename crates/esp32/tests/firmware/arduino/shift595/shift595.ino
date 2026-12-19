// Drives a 74HC595 over VSPI (SCK GPIO18 → SRCLK, MOSI GPIO23 → SER) with
// its latch (RCLK) on GPIO4. Run by the circuit test in
// crates/engine-core/tests/esp32.rs.
#include <SPI.h>

const int LATCH = 4;

void show(uint8_t v) {
  digitalWrite(LATCH, LOW);
  SPI.transfer(v);
  digitalWrite(LATCH, HIGH);
  Serial.printf("out %02x\n", v);
}

void setup() {
  Serial.begin(115200);
  pinMode(LATCH, OUTPUT);
  SPI.begin();
  SPI.beginTransaction(SPISettings(4000000, MSBFIRST, SPI_MODE0));
  show(0xA5);
  delay(5);
  show(0x3C);
  SPI.endTransaction();
}

void loop() {}
