// The SPI library on VSPI (SCK GPIO18, MISO GPIO19, MOSI GPIO23) with a
// manual chip select on GPIO5, and a second bus on HSPI (SCK GPIO14, MISO
// GPIO12, MOSI GPIO13). Run by tests/arduino_spi.rs with each MISO looped
// back from its MOSI, so each transfer reads what it sent.
#include <SPI.h>

const int CS = 5;
SPIClass hspi(HSPI);

void setup() {
  Serial.begin(115200);
  pinMode(CS, OUTPUT);
  digitalWrite(CS, HIGH);
  SPI.begin();
  hspi.begin();

  SPI.beginTransaction(SPISettings(1000000, MSBFIRST, SPI_MODE0));
  digitalWrite(CS, LOW);
  uint8_t a = SPI.transfer(0xA5);
  uint16_t b = SPI.transfer16(0x1234);
  uint32_t c = SPI.transfer32(0xDEADBEEF);
  uint8_t buf[5] = {1, 2, 3, 4, 5};
  SPI.transfer(buf, sizeof buf);
  SPI.writeBytes((const uint8_t *)"\x11\x22\x33", 3);
  digitalWrite(CS, HIGH);
  SPI.endTransaction();
  Serial.printf("mode0 %02x %04x %08lx %02x%02x%02x%02x%02x\n", a, b, (unsigned long)c, buf[0], buf[1], buf[2], buf[3],
                buf[4]);

  SPI.beginTransaction(SPISettings(500000, LSBFIRST, SPI_MODE3));
  digitalWrite(CS, LOW);
  uint8_t d = SPI.transfer(0x2C);
  uint16_t e = SPI.transfer16(0xBEEF);
  digitalWrite(CS, HIGH);
  SPI.endTransaction();
  Serial.printf("mode3 %02x %04x\n", d, e);

  hspi.beginTransaction(SPISettings(2000000, MSBFIRST, SPI_MODE0));
  uint8_t f = hspi.transfer(0x5A);
  hspi.endTransaction();
  Serial.printf("hspi %02x\n", f);
}

void loop() {}
