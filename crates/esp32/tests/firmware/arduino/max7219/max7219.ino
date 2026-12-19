// Draws a face on a MAX7219 8x8 module over VSPI (SCK GPIO18 -> CLK, MOSI
// GPIO23 -> DIN) with the controller's own chip select CS0 on GPIO5
// (-> LOAD): each 16-bit transfer is one register write. Run by the circuit
// test in crates/engine-core/tests/esp32.rs.
#include <SPI.h>

const uint8_t ROWS[8] = {0x3C, 0x42, 0xA5, 0x81, 0xA5, 0x99, 0x42, 0x3C};

void reg(uint8_t r, uint8_t v) {
  SPI.transfer16(r << 8 | v);
}

void setup() {
  Serial.begin(115200);
  SPI.begin();
  SPI.setHwCs(true);
  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE0));
  reg(0x0F, 0);  // display test off
  reg(0x0C, 1);  // normal operation
  reg(0x0B, 7);  // scan all rows
  reg(0x09, 0);  // no decode
  for (int k = 0; k < 8; k++) {
    reg(k + 1, ROWS[k]);
  }
  SPI.endTransaction();
  Serial.printf("drawn\n");
}

void loop() {}
