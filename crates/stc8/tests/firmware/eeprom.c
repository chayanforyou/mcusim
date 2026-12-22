/* Erase a sector, write, write again (only 1 to 0), read back by IAP and by
   MOVC, then an address beyond the end. */
#include "stc8g.h"
static uint8_t iap(uint8_t cmd, uint16_t at, uint8_t v) {
  IAP_CONTR = 0x80;
  IAP_TPS = 24;
  IAP_CMD = cmd;
  IAP_ADDRH = at >> 8;
  IAP_ADDRL = at;
  IAP_DATA = v;
  IAP_TRIG = 0x5A;
  IAP_TRIG = 0xA5;
  return IAP_DATA;
}
void main(void) {
  serial_begin();
  iap(3, 0x234, 0);
  iap(2, 0x234, 0xF3);
  iap(2, 0x234, 0x3F);
  put(iap(1, 0x234, 0));
  put(*(__code uint8_t *)0x2234);
  put(iap(1, 0x235, 0));
  put(IAP_CONTR);
  iap(1, 0x1000, 0);
  put(IAP_CONTR);
  while (1);
}
