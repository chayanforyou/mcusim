/* Whole-chip test for the STM32F103 (-DF1) and STM32F401 (-DF4), written
   against the registers (no HAL): PLL clock (72 / 84 MHz), SysTick, PC13
   blink, USART1 115200 with an interrupt-driven echo, TIM2 CH1 PWM on PA0
   (1 kHz, 25 %), ADC1 channel 1 (PA1), SPI1 master, EXTI0 on PB0. */
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))
#define NVIC_ISER(n) REG(0xE000E100 + 4 * (n))
#define SYST_CSR REG(0xE000E010)
#define SYST_RVR REG(0xE000E014)

#ifdef F4
#define RCC 0x40023800u
#define RCC_CR REG(RCC + 0x00)
#define RCC_PLLCFGR REG(RCC + 0x04)
#define RCC_CFGR REG(RCC + 0x08)
#define RCC_AHB1ENR REG(RCC + 0x30)
#define RCC_APB1ENR REG(RCC + 0x40)
#define RCC_APB2ENR REG(RCC + 0x44)
#define FLASH_ACR REG(0x40023C00)
#define GPIOA 0x40020000u
#define GPIOB 0x40020400u
#define GPIOC 0x40020800u
#define ODR 0x14
#define BSRR 0x18
#define USART1 0x40011000u
#define ADC1 0x40012000u
#define SPI1 0x40013000u
#define SYSCFG 0x40013800u
#define EXTI 0x40013C00u
#define HCLK 84000000u
#else
#define RCC 0x40021000u
#define RCC_CR REG(RCC + 0x00)
#define RCC_CFGR REG(RCC + 0x04)
#define RCC_APB2ENR REG(RCC + 0x18)
#define RCC_APB1ENR REG(RCC + 0x1C)
#define FLASH_ACR REG(0x40022000)
#define GPIOA 0x40010800u
#define GPIOB 0x40010C00u
#define GPIOC 0x40011000u
#define ODR 0x0C
#define BSRR 0x10
#define AFIO 0x40010000u
#define USART1 0x40013800u
#define ADC1 0x40012400u
#define SPI1 0x40013000u
#define EXTI 0x40010400u
#define HCLK 72000000u
#endif
#define TIM2 0x40000000u

enum { IN_FLOAT, IN_PULLDOWN, IN_ANALOG, OUT_PP, AF_PP };

/* Configure a pin; `af` is the F4 alternate function. */
static void pin(uint32_t port, int n, int mode, int af) {
#ifdef F4
  static const uint8_t moder[] = {0, 0, 3, 1, 2};
  REG(port + 0x00) = (REG(port + 0x00) & ~(3u << (2 * n))) | (uint32_t)moder[mode] << (2 * n);
  REG(port + 0x0C) = (REG(port + 0x0C) & ~(3u << (2 * n))) | (mode == IN_PULLDOWN ? 2u : 0u) << (2 * n);
  uint32_t afr = port + 0x20 + (n / 8) * 4;
  REG(afr) = (REG(afr) & ~(15u << (4 * (n % 8)))) | (uint32_t)af << (4 * (n % 8));
#else
  static const uint8_t cfg[] = {0x4, 0x8, 0x0, 0x2, 0xB};
  uint32_t cr = port + (n / 8) * 4;
  REG(cr) = (REG(cr) & ~(15u << (4 * (n % 8)))) | (uint32_t)cfg[mode] << (4 * (n % 8));
  if (mode == IN_PULLDOWN) REG(port + ODR) &= ~(1u << n);
  (void)af;
#endif
}

static void clock_init(void) {
#ifdef F4
  FLASH_ACR = 0x702;
  RCC_CR |= 1 << 16;
  while (!(RCC_CR & (1 << 17))) {}
  RCC_PLLCFGR = 1u << 22 | 7u << 24 | 1u << 16 | 336u << 6 | 25u;
  RCC_CR |= 1 << 24;
  while (!(RCC_CR & (1 << 25))) {}
  RCC_CFGR = 4u << 10 | 2u;
  while ((RCC_CFGR & 0xC) != 8) {}
  RCC_AHB1ENR |= 7;
  RCC_APB2ENR |= 1 << 4 | 1 << 8 | 1 << 12 | 1 << 14;
#else
  FLASH_ACR = 0x12;
  RCC_CR |= 1 << 16;
  while (!(RCC_CR & (1 << 17))) {}
  RCC_CFGR = 7u << 18 | 1u << 16 | 4u << 8 | 2u << 14;
  RCC_CR |= 1 << 24;
  while (!(RCC_CR & (1 << 25))) {}
  RCC_CFGR |= 2;
  while ((RCC_CFGR & 0xC) != 8) {}
  RCC_APB2ENR |= 1 << 0 | 1 << 2 | 1 << 3 | 1 << 4 | 1 << 9 | 1 << 12 | 1 << 14;
#endif
  RCC_APB1ENR |= 1;
}

static volatile uint32_t ms, exti_count;
static volatile uint8_t rx_buf[32];
static volatile uint32_t rx_head, rx_tail;

void systick_handler(void) {
  ms++;
  if (ms <= 6) REG(GPIOC + ODR) ^= 1 << 13;
}

void irq_handler(void) {
  uint32_t ipsr;
  __asm volatile("mrs %0, ipsr" : "=r"(ipsr));
  if (ipsr == 16 + 37) {
    uint8_t c = (uint8_t)REG(USART1 + 0x04);
    rx_buf[rx_head++ % 32] = c;
  } else if (ipsr == 16 + 6) {
    REG(EXTI + 0x14) = 1;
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
static void putd(uint32_t v) {
  char b[12];
  int n = 0;
  do b[n++] = (char)('0' + v % 10); while (v /= 10);
  while (n) putc_(b[--n]);
}
static void puth(uint32_t v) {
  for (int k = 4; k >= 0; k -= 4) putc_("0123456789abcdef"[(v >> k) & 15]);
}

int main(void) {
  clock_init();
  SYST_RVR = HCLK / 1000 - 1;
  SYST_CSR = 7;
  pin(GPIOC, 13, OUT_PP, 0);
  REG(GPIOC + BSRR) = 1 << 13;

  pin(GPIOA, 9, AF_PP, 7);
  pin(GPIOA, 10, IN_FLOAT, 7);
#ifdef F4
  pin(GPIOA, 10, AF_PP, 7);
  REG(USART1 + 0x08) = 729; /* 84 MHz / 115200 */
#else
  REG(USART1 + 0x08) = 625; /* 72 MHz / 115200 */
#endif
  REG(USART1 + 0x0C) = 1 << 13 | 1 << 5 | 1 << 3 | 1 << 2;
  NVIC_ISER(1) = 1 << (37 - 32);
  puts_("boot ");
  putd(HCLK);
  puts_("\n");

  /* TIM2 CH1 PWM: 1 MHz tick, 1 ms period, 25 % duty. */
  pin(GPIOA, 0, AF_PP, 1);
  REG(TIM2 + 0x28) = HCLK / 1000000 - 1;
  REG(TIM2 + 0x2C) = 999;
  REG(TIM2 + 0x34) = 250;
  REG(TIM2 + 0x18) = 6 << 4 | 1 << 3;
  REG(TIM2 + 0x20) = 1;
  REG(TIM2 + 0x14) = 1;
  REG(TIM2 + 0x00) = 1 << 7 | 1;

  /* SPI1 master, PCLK2/8, software NSS. */
  pin(GPIOA, 5, AF_PP, 5);
  pin(GPIOA, 6, IN_FLOAT, 5);
  pin(GPIOA, 7, AF_PP, 5);
#ifdef F4
  pin(GPIOA, 6, AF_PP, 5);
#endif
  REG(SPI1 + 0x00) = 1 << 2 | 2 << 3 | 1 << 8 | 1 << 9 | 1 << 6;
  REG(SPI1 + 0x0C) = 0xA5;
  while (!(REG(SPI1 + 0x08) & 1)) {}
  puts_("spi ");
  puth(REG(SPI1 + 0x0C));
  puts_("\n");

  /* ADC1 channel 1 (PA1), longest sampling time. */
  pin(GPIOA, 1, IN_ANALOG, 0);
#ifdef F4
  REG(ADC1 + 0x304) = 1 << 16;
  REG(ADC1 + 0x08) = 1;
  REG(ADC1 + 0x10) = 7 << 3;
  REG(ADC1 + 0x34) = 1;
  REG(ADC1 + 0x08) |= 1u << 30;
#else
  REG(ADC1 + 0x08) = 1;
  REG(ADC1 + 0x08) |= 1 << 2;
  while (REG(ADC1 + 0x08) & (1 << 2)) {}
  REG(ADC1 + 0x10) = 7 << 3;
  REG(ADC1 + 0x34) = 1;
  REG(ADC1 + 0x08) = 1 | 7 << 17 | 1 << 20;
  REG(ADC1 + 0x08) |= 1 << 22;
#endif
  while (!(REG(ADC1 + 0x00) & 2)) {}
  puts_("adc ");
  putd(REG(ADC1 + 0x4C));
  puts_("\n");

  /* EXTI0 on PB0, rising edge. */
  pin(GPIOB, 0, IN_PULLDOWN, 0);
#ifdef F4
  REG(SYSCFG + 0x08) = 1;
#else
  REG(AFIO + 0x08) = 1;
#endif
  REG(EXTI + 0x08) |= 1;
  REG(EXTI + 0x00) |= 1;
  NVIC_ISER(0) = 1 << 6;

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
