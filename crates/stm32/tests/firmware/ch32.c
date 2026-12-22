/* Whole-chip test for the CH32V003, written against the registers: 48 MHz
   from the PLL, SysTick, PC1 blink, USART1 at 115200 on PD5/PD6 with an
   interrupt-driven echo, TIM1 CH4 PWM on PC4 (1 kHz, 25 %), TIM2 interrupt,
   ADC channel 0 (PA2) and the reference, SPI1, EXTI2 on PC2, a nested
   interrupt, an exception, fast flash programming and a software reset. Its
   pins are on all three packages. */
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))
#define PFIC 0xE000E000u
#define STK 0xE000F000u
#define RCC 0x40021000u
#define FLASH 0x40022000u
#define AFIO 0x40010000u
#define EXTI 0x40010400u
#define GPIOA 0x40010800u
#define GPIOC 0x40011000u
#define GPIOD 0x40011400u
#define USART1 0x40013800u
#define ADC1 0x40012400u
#define SPI1 0x40013000u
#define TIM1 0x40012C00u
#define TIM2 0x40000000u
#define HCLK 48000000u

enum { ANALOG = 0x0, FLOATING = 0x4, PULLED = 0x8, OUTPUT = 0x3, FUNCTION = 0xB };

static void pin(uint32_t port, int n, uint32_t mode) {
  REG(port) = (REG(port) & ~(15u << (4 * n))) | mode << (4 * n);
}
static void enable(uint32_t n) { REG(PFIC + 0x100 + n / 32 * 4) = 1u << (n % 32); }

/* The hardware stacks the registers, so a handler is a call and an MRET. */
#define HANDLER(name) \
  __attribute__((used)) static void name##_body(void); \
  __attribute__((naked)) void name(void) { __asm volatile("call " #name "_body\n mret"); } \
  static void name##_body(void)

static volatile uint32_t ms, updates, exti_count, nested, cause;
static volatile uint8_t rx_buf[32];
static volatile uint32_t rx_head, rx_tail;

HANDLER(systick_handler) {
  REG(STK + 0x04) = 0;
  ms++;
  if (ms <= 6) REG(GPIOC + 0x0C) ^= 1 << 1;
}
HANDLER(tim2_handler) {
  REG(TIM2 + 0x10) = 0;
  updates++;
}
HANDLER(usart_handler) { rx_buf[rx_head++ % 32] = (uint8_t)REG(USART1 + 0x04); }
HANDLER(exti_handler) {
  REG(EXTI + 0x14) = 1 << 2;
  exti_count++;
}
/* The least urgent: SysTick must be able to interrupt it. */
HANDLER(software_handler) {
  REG(STK) &= ~(1u << 31);
  uint32_t from = ms;
  while (ms < from + 2) {}
  nested = ms - from;
}
HANDLER(exception_handler) {
  uint32_t at;
  __asm volatile("csrr %0, mcause" : "=r"(cause));
  __asm volatile("csrr %0, mepc" : "=r"(at));
  __asm volatile("csrw mepc, %0" : : "r"(at + 4));
}

static void putc_(char c) {
  while (!(REG(USART1 + 0x00) & (1 << 7))) {}
  REG(USART1 + 0x04) = (uint8_t)c;
}
static void puts_(const char *s) {
  while (*s) putc_(*s++);
}
static void put(const char *name, uint32_t v) {
  char b[12];
  int n = 0;
  puts_(name);
  putc_(' ');
  do b[n++] = (char)('0' + v % 10);
  while (v /= 10);
  while (n) putc_(b[--n]);
  putc_('\n');
}

static uint32_t convert(uint32_t channel) {
  REG(ADC1 + 0x34) = channel;
  REG(ADC1 + 0x08) = 1 | 7 << 17 | 1 << 20 | 1 << 22;
  while (!(REG(ADC1 + 0x00) & (1 << 1))) {}
  return REG(ADC1 + 0x4C);
}

/* Erase and program the last 64 bytes of the flash in one go. */
static uint32_t write_page(void) {
  const uint32_t page = 0x08003FC0, keys[] = {0x45670123, 0xCDEF89AB};
  for (int k = 0; k < 2; k++) REG(FLASH + 0x04) = keys[k];
  for (int k = 0; k < 2; k++) REG(FLASH + 0x24) = keys[k];
  REG(FLASH + 0x10) = 1 << 17;
  REG(FLASH + 0x14) = page;
  REG(FLASH + 0x10) = 1 << 17 | 1 << 6;
  while (REG(FLASH + 0x0C) & 1) {}
  uint32_t blank = REG(page + 60);
  REG(FLASH + 0x10) = 1 << 16;
  REG(FLASH + 0x10) = 1 << 16 | 1 << 19;
  for (uint32_t k = 0; k < 64; k += 4) {
    REG(page + k) = 0x01020304 * (k + 1);
    REG(FLASH + 0x10) = 1 << 16 | 1 << 18;
  }
  REG(FLASH + 0x14) = page;
  REG(FLASH + 0x10) = 1 << 16 | 1 << 6;
  while (REG(FLASH + 0x0C) & 1) {}
  REG(FLASH + 0x10) = 1 << 7 | 1 << 15;
  uint32_t good = blank == 0xFFFFFFFF;
  for (uint32_t k = 0; k < 64; k += 4) good += REG(page + k) == 0x01020304 * (k + 1);
  return good;
}

int main(void) {
  REG(FLASH) = 1; /* one wait state above 24 MHz */
  REG(RCC + 0x00) |= 1 << 24;
  while (!(REG(RCC + 0x00) & (1 << 25))) {}
  REG(RCC + 0x04) = 2;
  while ((REG(RCC + 0x04) >> 2 & 3) != 2) {}
  REG(RCC + 0x18) = 1 << 0 | 1 << 2 | 1 << 4 | 1 << 5 | 1 << 9 | 1 << 11 | 1 << 12 | 1 << 14;
  REG(RCC + 0x1C) = 1 << 0;

  REG(STK + 0x10) = HCLK / 1000 - 1;
  REG(STK + 0x08) = 0;
  REG(STK) = 0xF;
  /* Software interrupt after all others, and interruptible. */
  *(volatile uint8_t *)(PFIC + 0x400 + 14) = 0xC0;
  enable(12);
  enable(14);
  pin(GPIOC, 1, OUTPUT);
  REG(GPIOC + 0x10) = 1 << 1;

  pin(GPIOD, 5, FUNCTION);
  pin(GPIOD, 6, FLOATING);
  REG(USART1 + 0x08) = HCLK / 115200;
  REG(USART1 + 0x0C) = 1 << 13 | 1 << 5 | 1 << 3 | 1 << 2;
  enable(32);
  put("boot", HCLK);

  /* TIM1 CH4 PWM: 1 MHz tick, 1 ms period, 25 % duty; MOE on. */
  pin(GPIOC, 4, FUNCTION);
  REG(TIM1 + 0x28) = HCLK / 1000000 - 1;
  REG(TIM1 + 0x2C) = 999;
  REG(TIM1 + 0x40) = 250;
  REG(TIM1 + 0x1C) = 6 << 12 | 1 << 11;
  REG(TIM1 + 0x20) = 1 << 12;
  REG(TIM1 + 0x44) = 1 << 15;
  REG(TIM1 + 0x14) = 1;
  REG(TIM1 + 0x00) = 1 << 7 | 1;

  /* SPI1 master, no pin of it needed: MISO reads high. */
  REG(SPI1 + 0x00) = 1 << 2 | 2 << 3 | 1 << 8 | 1 << 9 | 1 << 6;
  REG(SPI1 + 0x0C) = 0xA5;
  while (!(REG(SPI1 + 0x08) & 1)) {}
  put("spi", REG(SPI1 + 0x0C));

  pin(GPIOA, 2, ANALOG);
  REG(ADC1 + 0x08) = 1;
  REG(ADC1 + 0x08) = 1 | 1 << 3;
  while (REG(ADC1 + 0x08) & (1 << 3)) {}
  REG(ADC1 + 0x08) = 1 | 1 << 2;
  while (REG(ADC1 + 0x08) & (1 << 2)) {}
  REG(ADC1 + 0x10) = 7 | 7 << 24;
  put("adc", convert(0));
  put("ref", convert(8));

  __asm volatile("ecall");
  put("trap", cause);
  REG(STK) |= 1u << 31;
  while (!nested) {}
  put("nest", nested);
  put("flash", write_page());

  /* TIM2: an update every 100 us, ten of them. */
  REG(TIM2 + 0x28) = HCLK / 1000000 - 1;
  REG(TIM2 + 0x2C) = 99;
  REG(TIM2 + 0x14) = 1;
  REG(TIM2 + 0x10) = 0;
  REG(TIM2 + 0x0C) = 1;
  enable(38);
  uint32_t start = REG(STK + 0x08), t = ms;
  REG(TIM2 + 0x00) = 1;
  while (updates < 10) {}
  uint32_t end = REG(STK + 0x08);
  REG(TIM2 + 0x00) = 0;
  put("tim2", (end + (ms - t) * (HCLK / 1000) - start + HCLK / 200000) / (HCLK / 100000));

  /* EXTI2 on PC2, rising edge. */
  pin(GPIOC, 2, PULLED);
  REG(AFIO + 0x08) = 2 << 4;
  REG(EXTI + 0x08) = 1 << 2;
  REG(EXTI + 0x00) = 1 << 2;
  enable(20);

  uint32_t seen = 0;
  for (;;) {
    if (exti_count != seen) {
      seen = exti_count;
      put("exti", seen);
    }
    while (rx_tail != rx_head) {
      char c = (char)rx_buf[rx_tail++ % 32];
      if (c == '!') REG(PFIC + 0x48) = 0xBEEF0080;
      putc_(c >= 'a' && c <= 'z' ? (char)(c - 32) : c);
    }
    __asm volatile("wfi");
  }
}
