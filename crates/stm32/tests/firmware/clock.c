/* STM32F103: sends A to Z on USART1 (PA9, 115200 baud) and changes HCLK
   between 8 and 72 MHz after every third letter. */
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))
#define RCC_CR REG(0x40021000)
#define RCC_CFGR REG(0x40021004)
#define RCC_APB2ENR REG(0x40021018)
#define GPIOA_CRH REG(0x40010804)
#define USART1 0x40013800u

void systick_handler(void) {}
void irq_handler(void) {}

int main(void) {
  const uint32_t pll = 7u << 18 | 1u << 16; /* 8 MHz x 9 */
  RCC_APB2ENR = 1 << 2 | 1 << 14;
  GPIOA_CRH = 0x444444B4;
  RCC_CR |= 1 << 16;
  RCC_CFGR = pll;
  RCC_CR |= 1 << 24;
  REG(USART1 + 0x08) = 69;
  REG(USART1 + 0x0C) = 1 << 13 | 1 << 3;
  int fast = 0;
  for (int k = 0; k < 26; k++) {
    REG(USART1 + 0x04) = 'A' + k;
    while (!(REG(USART1) & 1 << 6)) {}
    if (k % 3 == 2) {
      fast = !fast;
      RCC_CFGR = pll | (fast ? 2 : 0);
      REG(USART1 + 0x08) = fast ? 625 : 69;
    }
  }
  for (;;) __asm volatile("wfi");
}
