/* Write 12h 34h to slave 5Ah, then read two bytes back after a repeated
   START; report the acknowledges and the bytes. */
#include "stc8g.h"
#define I2CCFG XREG(0xFE80)
#define I2CMSCR XREG(0xFE81)
#define I2CMSST XREG(0xFE82)
#define I2CTXD XREG(0xFE86)
#define I2CRXD XREG(0xFE87)
static uint8_t run(uint8_t cmd) {
  I2CMSCR = cmd;
  while (!(I2CMSST & 0x40));
  I2CMSST &= ~0x40;
  return I2CMSST;
}
static uint8_t send(uint8_t cmd, uint8_t v) {
  I2CTXD = v;
  return run(cmd);
}
void main(void) {
  volatile uint16_t n;
  uint8_t s1, s2, s3, s4, a, b;
  serial_begin();
  P3M1 = P3M0 = 0;
  P_SW2 = 0x80;
  I2CCFG = 0xC0 | 28; /* 200 kHz */
  I2CMSST = 0;
  for (n = 0; n < 500; n++);
  s1 = send(9, 0xB4);
  s2 = send(10, 0x12);
  s2 |= send(10, 0x34);
  s3 = send(9, 0xB5);
  run(11);
  a = I2CRXD;
  run(12);
  b = I2CRXD;
  run(6);
  s4 = send(9, 0x20); /* nobody there */
  run(6);
  put(s1);
  put(s2);
  put(s3);
  put(a);
  put(b);
  put(s4);
  put(I2CMSST);
  while (1);
}
