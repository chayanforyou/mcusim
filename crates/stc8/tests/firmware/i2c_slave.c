/* Slave 5Ah: remembers what it gets and sends it back plus one. */
#include "stc8g.h"
#define I2CCFG XREG(0xFE80)
#define I2CSLCR XREG(0xFE83)
#define I2CSLST XREG(0xFE84)
#define I2CSLADR XREG(0xFE85)
#define I2CTXD XREG(0xFE86)
#define I2CRXD XREG(0xFE87)
static __idata uint8_t buffer[8];
static uint8_t at, address;
void i2c(void) __interrupt(24) {
  uint8_t s = I2CSLST;
  I2CSLST = s & ~0x78;
  if (s & 0x40) {
    address = 1;
    at = 0;
  }
  if (s & 0x20) {
    if (address) {
      address = 0;
      I2CTXD = buffer[0] + 1;
    } else {
      buffer[at++] = I2CRXD;
    }
  }
  if (s & 0x10) I2CTXD = buffer[++at] + 1;
}
void main(void) {
  P3M1 = P3M0 = 0;
  P_SW2 = 0x80;
  I2CCFG = 0x80;
  I2CSLADR = 0xB4;
  I2CSLST = 0;
  I2CSLCR = 0x78;
  EA = 1;
  while (1);
}
