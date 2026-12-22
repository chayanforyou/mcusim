/* Whole-chip test for the PY32F002A, written against the registers (no
   HAL): HSI at 24 MHz, SysTick, PB1 blink, USART1 115200 on PA2/PA3 with an
   interrupt-driven echo, TIM1 CH4 PWM on PA1 (1 kHz, 25 %), ADC channel 4
   (PA4), SPI1 master on PA5-PA7, EXTI0 on PB0. The Cortex-M0+ has no
   divide instruction, so the program divides by nothing but constants. */
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))
#define NVIC_ISER REG(0xE000E100)
#define SYST_CSR REG(0xE000E010)
#define SYST_RVR REG(0xE000E014)

#define RCC 0x40021000u
#define RCC_ICSCR REG(RCC + 0x04)
#define RCC_IOPENR REG(RCC + 0x34)
#define RCC_APBENR2 REG(RCC + 0x40)
#define HSI_TRIM_24M REG(0x1FFF0F10)
#define GPIOA 0x50000000u
#define GPIOB 0x50000400u
#define BSRR 0x18
#define ODR 0x14
#define USART1 0x40013800u
#define ADC1 0x40012400u
#define SPI1 0x40013000u
#define TIM1 0x40012C00u
#define EXTI 0x40021800u
#define HCLK 24000000u

enum { IN_FLOAT, IN_PULLDOWN, IN_ANALOG, OUT_PP, AF_PP };

static void pin(uint32_t port, int n, int mode, int af) {
  static const uint8_t moder[] = {0, 0, 3, 1, 2};
  REG(port + 0x00) = (REG(port + 0x00) & ~(3u << (2 * n))) | (uint32_t)moder[mode] << (2 * n);
  REG(port + 0x0C) = (REG(port + 0x0C) & ~(3u << (2 * n))) | (mode == IN_PULLDOWN ? 2u : 0u) << (2 * n);
  uint32_t afr = port + 0x20 + (n / 8) * 4;
  REG(afr) = (REG(afr) & ~(15u << (4 * (n % 8)))) | (uint32_t)af << (4 * (n % 8));
}

static volatile uint32_t ms, exti_count;
static volatile uint8_t rx_buf[32];
static volatile uint32_t rx_head, rx_tail;

void systick_handler(void) {
  ms++;
  if (ms <= 6) REG(GPIOB + ODR) ^= 1 << 1;
}

void irq_handler(void) {
  uint32_t ipsr;
  __asm volatile("mrs %0, ipsr" : "=r"(ipsr));
  if (ipsr == 16 + 27) {
    uint8_t c = (uint8_t)REG(USART1 + 0x04);
    rx_buf[rx_head++ % 32] = c;
  } else if (ipsr == 16 + 5) {
    REG(EXTI + 0x0C) = 1;
    exti_count++;
  }
}

static void putc_(char c) {
  while (!(REG(USART1 + 0x00) & (1 << 7))) {}
  REG(USART1 + 0x04) = (uint8_t)c;
}
static void puts_(const char *s) {
  while (*s) putc_(*s++);
}
/* Decimal by subtracting powers of ten. */
static void putd(uint32_t v) {
  static const uint32_t p10[] = {1000000000, 100000000, 10000000, 1000000, 100000,
                                 10000,      1000,      100,      10,      1};
  int started = 0;
  for (int k = 0; k < 10; k++) {
    char d = '0';
    while (v >= p10[k]) {
      v -= p10[k];
      d++;
    }
    if (d != '0' || started || k == 9) {
      putc_(d);
      started = 1;
    }
  }
}
static void puth(uint32_t v) {
  for (int k = 4; k >= 0; k -= 4) putc_("0123456789abcdef"[(v >> k) & 15]);
}

int main(void) {
  /* HSI 24 MHz with its factory trim. */
  RCC_ICSCR = (RCC_ICSCR & ~0xFFFFu) | 4u << 13 | (HSI_TRIM_24M & 0x1FFF);
  RCC_IOPENR |= 1 << 0 | 1 << 1;
  RCC_APBENR2 |= 1 << 0 | 1 << 11 | 1 << 12 | 1 << 14 | 1 << 20;
  SYST_RVR = HCLK / 1000 - 1;
  SYST_CSR = 7;
  pin(GPIOB, 1, OUT_PP, 0);
  REG(GPIOB + BSRR) = 1 << 1;

  pin(GPIOA, 2, AF_PP, 1);
  pin(GPIOA, 3, AF_PP, 1);
  REG(USART1 + 0x08) = HCLK / 115200;
  REG(USART1 + 0x0C) = 1 << 13 | 1 << 5 | 1 << 3 | 1 << 2;
  NVIC_ISER = 1 << 27;
  puts_("boot ");
  putd(HCLK);
  puts_("\n");

  /* TIM1 CH4 PWM: 1 MHz tick, 1 ms period, 25 % duty; MOE on. */
  pin(GPIOA, 1, AF_PP, 13);
  REG(TIM1 + 0x28) = HCLK / 1000000 - 1;
  REG(TIM1 + 0x2C) = 999;
  REG(TIM1 + 0x40) = 250;
  REG(TIM1 + 0x1C) = 6 << 12 | 1 << 11;
  REG(TIM1 + 0x20) = 1 << 12;
  REG(TIM1 + 0x44) = 1 << 15;
  REG(TIM1 + 0x14) = 1;
  REG(TIM1 + 0x00) = 1 << 7 | 1;

  /* SPI1 master, PCLK/8, software NSS. */
  pin(GPIOA, 5, AF_PP, 0);
  pin(GPIOA, 6, AF_PP, 0);
  pin(GPIOA, 7, AF_PP, 0);
  REG(SPI1 + 0x00) = 1 << 2 | 2 << 3 | 1 << 8 | 1 << 9 | 1 << 6;
  REG(SPI1 + 0x0C) = 0xA5;
  while (!(REG(SPI1 + 0x08) & 1)) {}
  puts_("spi ");
  puth(REG(SPI1 + 0x0C));
  puts_("\n");

  /* ADC channel 4 (PA4): calibrate, enable, longest sampling time. */
  pin(GPIOA, 4, IN_ANALOG, 0);
  REG(ADC1 + 0x08) = 1u << 31;
  while (REG(ADC1 + 0x08) & (1u << 31)) {}
  REG(ADC1 + 0x08) = 1;
  REG(ADC1 + 0x14) = 7;
  REG(ADC1 + 0x28) = 1 << 4;
  REG(ADC1 + 0x08) = 1 | 1 << 2;
  while (!(REG(ADC1 + 0x00) & (1 << 2))) {}
  puts_("adc ");
  putd(REG(ADC1 + 0x40));
  puts_("\n");

  /* EXTI0 on PB0 (EXTICR1 = PB), rising edge, IRQ 5. */
  pin(GPIOB, 0, IN_PULLDOWN, 0);
  REG(EXTI + 0x60) = 1;
  REG(EXTI + 0x00) |= 1;
  REG(EXTI + 0x80) |= 1;
  NVIC_ISER = 1 << 5 | 1 << 27;

  uint32_t seen = 0;
  for (;;) {
    if (exti_count != seen) {
      seen = exti_count;
      puts_("exti ");
      putd(seen);
      puts_("\n");
    }
    while (rx_tail != rx_head) {
      char c = (char)rx_buf[rx_tail++ % 32];
      putc_(c >= 'a' && c <= 'z' ? (char)(c - 32) : c);
    }
    __asm volatile("wfi");
  }
}
