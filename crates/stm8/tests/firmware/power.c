/* Low power and resets of the STM8S003F3P6. Each start prints RST_SR; the
   number of the start is kept in RAM, which a reset does not clear. */
#include "stm8s003.h"

static volatile uint8_t __at(0x300) starts;
static volatile uint8_t __at(0x301) magic;
static volatile uint8_t woken;

void awake(void) __interrupt(AWU_IRQ) { woken = AWU_CSR; }
void pressed(void) __interrupt(EXTID_IRQ) { woken = 1; }

static void put(char c) {
  UART1_DR = c;
  while (!(UART1_SR & 0x40)) {}
}

void main(void) {
  CLK_CKDIVR = 0;
  UART1_BRR2 = 0x0B;
  UART1_BRR1 = 0x08;
  UART1_CR2 = 0x08;
  if (magic != 0x5A) {
    magic = 0x5A;
    starts = 0;
  }
  put('A' + starts++);
  put('0' + RST_SR);
  RST_SR = 0x1F;
  EXTI_CR1 = 0x80; /* port D: falling edge */
  CR1(PD) |= 1 << 3;
  CR2(PD) = 1 << 3;
  rim();
  switch (starts) {
  case 1:
    /* 16 ms of active halt: 32 x 64 / 128 kHz. */
    AWU_APR = 62;
    AWU_TBR = 6;
    AWU_CSR = 0x10;
    halt();
    put(woken == 0x30 ? 'w' : '?');
    AWU_CSR = 0;
    /* Halt until PD3 falls. */
    halt();
    put('p');
    /* 2 kHz on PD4 for a while: 128 kHz / (4 x 16). */
    BEEP_CSR = 0x40 | 0x20 | 14;
    IWDG_KR = 0xCC;
    IWDG_KR = 0x55;
    IWDG_PR = 0;
    IWDG_RLR = 255;
    IWDG_KR = 0xAA;
    for (;;) {}
  case 2:
    WWDG_CR = 0xC0 | 9; /* 10 x 12288 cycles */
    for (;;) {}
  case 3:
    __asm__(".db 0x05"); /* not an instruction */
  }
  /* The crystal: 8 MHz, and a pin at 1/64 of it. */
  CLK_SWCR = 2;
  CLK_SWR = 0xB4;
  while (CLK_CMSR != 0xB4) {}
  TIM2_ARRH = 0;
  TIM2_ARRL = 63;
  TIM2_CCR1H = 0;
  TIM2_CCR1L = 32;
  TIM2_CCMR1 = 0x60;
  TIM2_CCER1 = 1;
  TIM2_CR1 = 1;
  for (;;) {}
}
