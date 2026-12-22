/* The STC8G1K08A registers the test programs use. */
#include <stdint.h>
__sfr __at(0x87) PCON;
__sfr __at(0x88) TCON;
__sfr __at(0x89) TMOD;
__sfr __at(0x8A) TL0;
__sfr __at(0x8B) TL1;
__sfr __at(0x8C) TH0;
__sfr __at(0x8D) TH1;
__sfr __at(0x8E) AUXR;
__sfr __at(0x8F) INTCLKO;
__sfr __at(0x98) SCON;
__sfr __at(0x99) SBUF;
__sfr __at(0xA2) P_SW1;
__sfr __at(0xA8) IE;
__sfr __at(0xAA) WKTCL;
__sfr __at(0xAB) WKTCH;
__sfr __at(0xAF) IE2;
__sfr __at(0xB0) P3;
__sfr __at(0xB1) P3M1;
__sfr __at(0xB2) P3M0;
__sfr __at(0xB7) IPH;
__sfr __at(0xB8) IP;
__sfr __at(0xBA) P_SW2;
__sfr __at(0xBC) ADC_CONTR;
__sfr __at(0xBD) ADC_RES;
__sfr __at(0xBE) ADC_RESL;
__sfr __at(0xC1) WDT_CONTR;
__sfr __at(0xC2) IAP_DATA;
__sfr __at(0xC3) IAP_ADDRH;
__sfr __at(0xC4) IAP_ADDRL;
__sfr __at(0xC5) IAP_CMD;
__sfr __at(0xC6) IAP_TRIG;
__sfr __at(0xC7) IAP_CONTR;
__sfr __at(0xC8) P5;
__sfr __at(0xC9) P5M1;
__sfr __at(0xCA) P5M0;
__sfr __at(0xCD) SPSTAT;
__sfr __at(0xCE) SPCTL;
__sfr __at(0xCF) SPDAT;
__sfr __at(0xD6) T2H;
__sfr __at(0xD7) T2L;
__sfr __at(0xD8) CCON;
__sfr __at(0xD9) CMOD;
__sfr __at(0xDA) CCAPM0;
__sfr __at(0xDB) CCAPM1;
__sfr __at(0xDC) CCAPM2;
__sfr __at(0xDE) ADCCFG;
__sfr __at(0xE9) CL;
__sfr __at(0xEA) CCAP0L;
__sfr __at(0xEB) CCAP1L;
__sfr __at(0xEC) CCAP2L;
__sfr __at(0xEF) AUXINTIF;
__sfr __at(0xF4) PCA_PWM2;
__sfr __at(0xF5) IAP_TPS;
__sfr __at(0xF9) CH;
__sfr __at(0xFA) CCAP0H;
__sfr __at(0xFB) CCAP1H;
__sfr __at(0xFC) CCAP2H;
__sbit __at(0x88) IT0;
__sbit __at(0x8C) TR0;
__sbit __at(0x8E) TR1;
__sbit __at(0x98) RI;
__sbit __at(0x99) TI;
__sbit __at(0xAF) EA;
__sbit __at(0xB2) P32;
__sbit __at(0xB3) P33;
__sbit __at(0xCC) P54;
__sbit __at(0xCD) P55;
#define XREG(a) (*(volatile uint8_t __xdata *)(a))

/* 24 MHz, 8N1 at 115200 baud from timer 2. */
static void serial_begin(void) {
  uint16_t reload = 65536UL - 24000000UL / 4 / 115200;
  T2L = reload;
  T2H = reload >> 8;
  AUXR = 0x15; /* T2R, T2x12, S1ST2 */
  SCON = 0x50;
}
static void put(uint8_t v) {
  SBUF = v;
  while (!TI);
  TI = 0;
}
