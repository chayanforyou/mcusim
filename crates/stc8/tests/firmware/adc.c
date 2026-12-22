/* Channel 2 right aligned, then left aligned, then the 1.19 V reference. */
#include "stc8g.h"
static void convert(uint8_t channel) {
  ADC_CONTR = 0xC0 | channel;
  while (!(ADC_CONTR & 0x20));
  ADC_CONTR &= ~0x20;
  put(ADC_RES);
  put(ADC_RESL);
}
void main(void) {
  serial_begin();
  ADCCFG = 0x2F;
  convert(2);
  ADCCFG = 0x0F;
  convert(2);
  ADCCFG = 0x2F;
  convert(15);
  while (1);
}
