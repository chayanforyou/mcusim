/* STM32F446 registers the example program uses (reference manual RM0390),
 * our own definitions: no vendor headers. The chip runs from its 16 MHz
 * internal oscillator (HSI), as after reset. */
#ifndef STM32F4_H
#define STM32F4_H

typedef __UINT32_TYPE__ uint32_t;

#define REG(a) (*(volatile uint32_t *)(a))
#define HCLK 16000000u

#define RCC_AHB1ENR REG(0x40023830) /* bit 0 GPIOA, 1 GPIOB */

/* GPIO ports: MODER and PUPDR hold two bits per pin. */
#define GPIOA 0x40020000
#define GPIOB 0x40020400
#define MODER(p) REG((p) + 0x00) /* 00 input, 01 output, 10 alternate, 11 analog */
#define PUPDR(p) REG((p) + 0x0C) /* 01 pull-up, 10 pull-down */
#define IDR(p) REG((p) + 0x10)
#define ODR(p) REG((p) + 0x14)

#define SYST_CSR REG(0xE000E010) /* bit 16: COUNTFLAG, set at each wrap */
#define SYST_RVR REG(0xE000E014)
#define SYST_CVR REG(0xE000E018)

#endif
