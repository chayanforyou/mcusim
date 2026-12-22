/* The STC8G1K08A registers these programs use (STC8G manual, register map). */
#include <stdint.h>

__sfr __at(0x88) TCON;
__sbit __at(0x88) IT0;
__sbit __at(0x89) IE0;
__sbit __at(0x8C) TR0;
__sbit __at(0x8D) TF0;
__sfr __at(0x8A) TL0;
__sfr __at(0x8C) TH0;
__sfr __at(0x8E) AUXR;
__sfr __at(0x8F) INTCLKO;
__sfr __at(0x98) SCON;
__sbit __at(0x98) RI;
__sbit __at(0x99) TI;
__sfr __at(0x99) SBUF;
__sbit __at(0xB2) P32;
__sbit __at(0xB3) P33;
__sfr __at(0xB1) P3M1;
__sfr __at(0xB2) P3M0;
__sfr __at(0xBA) P_SW2;
__sfr __at(0xBC) ADC_CONTR;
__sfr __at(0xBD) ADC_RES;
__sfr __at(0xC9) P5M1;
__sfr __at(0xCA) P5M0;
__sbit __at(0xCD) P55;
__sfr __at(0xD6) T2H;
__sfr __at(0xD7) T2L;
__sfr __at(0xD8) CCON;
__sfr __at(0xD9) CMOD;
__sfr __at(0xDB) CCAPM1;
__sfr __at(0xDE) ADCCFG;
__sfr __at(0xEF) AUXINTIF;
__sfr __at(0xFB) CCAP1H;

/* Extended registers (P_SW2.EAXFR set to reach them). */
__xdata __at(0xFE15) volatile uint8_t P5PU;
