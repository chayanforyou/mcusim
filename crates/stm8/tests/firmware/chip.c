/* Whole-chip test for the STM8S003F3P6 at 16 MHz: TIM4 as 1 ms tick, PA3
   blink, UART1 115200 with an interrupt-driven echo, TIM2 CH1 PWM on PD4
   (1 kHz, 25 %), TIM1 CH3 PWM on PC3 (20 kHz, 75 %), ADC on PD2 (AIN3), SPI
   with PC6 wired to PC7, EEPROM, flash, a pin interrupt on PC4 and nesting. */
#include "stm8s003.h"

static volatile uint16_t ms;
static volatile uint8_t edges, nested, rx[16], head;

void tick(void) __interrupt(TIM4_IRQ) {
  TIM4_SR = 0;
  if (++ms <= 6) ODR(PA) ^= 1 << 3;
}

/* Level 1: the tick, at level 3, must get through. */
void edge(void) __interrupt(EXTIC_IRQ) {
  uint16_t t = ms;
  edges++;
  while (ms < t + 2) {}
  nested++;
}

void received(void) __interrupt(UART1_RX_IRQ) { rx[head++ & 15] = UART1_DR; }

static void put(char c) {
  while (!(UART1_SR & 0x80)) {}
  UART1_DR = c;
}
static void text(const char *s) {
  while (*s) put(*s++);
}
static void number(uint16_t v) {
  if (v > 9) number(v / 10);
  put('0' + v % 10);
}

void main(void) {
  uint8_t tail = 0, seen = 0;
  uint32_t mix = 123456789UL;

  CLK_CKDIVR = 0;
  DDR(PA) = CR1(PA) = 1 << 3;
  TIM4_PSCR = 7;
  TIM4_ARR = 124;
  TIM4_IER = 1;
  TIM4_CR1 = 1;

  UART1_BRR2 = 0x0B; /* 16 MHz / 115200 = 139 = 0x08B */
  UART1_BRR1 = 0x08;
  UART1_CR2 = 0x2C;

  TIM2_PSCR = 4;
  TIM2_ARRH = 999 >> 8;
  TIM2_ARRL = 999 & 255;
  TIM2_CCR1H = 0;
  TIM2_CCR1L = 250;
  TIM2_CCMR1 = 0x68;
  TIM2_CCER1 = 1;
  TIM2_CR1 = 1;

  TIM1_ARRH = 799 >> 8;
  TIM1_ARRL = 799 & 255;
  TIM1_CCR3H = 600 >> 8;
  TIM1_CCR3L = 600 & 255;
  TIM1_CCMR3 = 0x60;
  TIM1_CCER2 = 1;
  TIM1_BKR = 0x80;
  TIM1_CR1 = 1;

  EXTI_CR1 = 1 << 4; /* port C: rising edge */
  CR2(PC) = 1 << 4;
  ITC_SPR(2) = 0xF7; /* interrupt 5 at level 1 */
  rim();

  text("math ");
  number(mix / 1000 * 7 % 1013);

  CR1(PC) |= 1 << 5 | 1 << 6;
  DDR(PC) |= 1 << 5 | 1 << 6;
  SPI_CR2 = 3;
  SPI_CR1 = 0x44 | 5 << 3; /* master, on, 250 kHz */
  SPI_DR = 0xA5;
  while (!(SPI_SR & 1)) {}
  text("\nspi ");
  number(SPI_DR);

  ADC_CSR = 3;
  ADC_CR2 = 8;
  ADC_CR1 = 0x21;
  ADC_CR1 = 0x21;
  while (!(ADC_CSR & 0x80)) {}
  tail = ADC_DRL;
  text("\nadc ");
  number(ADC_DRH << 8 | tail);
  tail = 0;

  FLASH_DUKR = 0xAE;
  FLASH_DUKR = 0x56;
  R(0x4010) = 77;
  while (!(FLASH_IAPSR & 4)) {}
  text("\neeprom ");
  number(R(0x4010));
  R(0x9F00) = 1; /* locked */
  text(FLASH_IAPSR & 1 ? " locked " : " open ");
  number(R(0x9F00));
  text("\n");

  for (;;) {
    if (seen != nested) {
      seen = nested;
      text("edge ");
      number(edges);
      text("\n");
    }
    while (tail != (head & 15)) {
      put(rx[tail] - ('a' - 'A'));
      tail = (tail + 1) & 15;
    }
    wfi();
  }
}
