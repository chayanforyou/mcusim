/* STM32F103 registers the example programs use (reference manual RM0008),
 * our own definitions: no vendor headers. The chip runs from its 8 MHz
 * internal oscillator (HSI), as after reset. */
#ifndef STM32F1_H
#define STM32F1_H

typedef __UINT16_TYPE__ uint16_t;
typedef __UINT32_TYPE__ uint32_t;

#define REG(a) (*(volatile uint32_t *)(a))
#define HCLK 8000000u

#define RCC_CFGR REG(0x40021004)
#define RCC_APB2ENR REG(0x40021018) /* bit 2 GPIOA, 3 GPIOB, 4 GPIOC, 9 ADC1 */
#define RCC_APB1ENR REG(0x4002101C) /* bit 1 TIM3 */

/* GPIO ports: CRL (pins 0-7) and CRH (8-15) hold four mode bits per pin. */
#define GPIOA 0x40010800
#define GPIOB 0x40010C00
#define GPIOC 0x40011000
#define CRL(p) REG((p) + 0x00)
#define CRH(p) REG((p) + 0x04)
#define IDR(p) REG((p) + 0x08)
#define ODR(p) REG((p) + 0x0C)
#define BSRR(p) REG((p) + 0x10) /* write 1 << n to set pin n, 1 << (n + 16) to clear it */

#define SYST_CSR REG(0xE000E010) /* bit 16: COUNTFLAG, set at each wrap */
#define SYST_RVR REG(0xE000E014)
#define SYST_CVR REG(0xE000E018)

#define TIM3_CR1 REG(0x40000400)
#define TIM3_EGR REG(0x40000414)
#define TIM3_CCMR1 REG(0x40000418)
#define TIM3_CCER REG(0x40000420)
#define TIM3_PSC REG(0x40000428)
#define TIM3_ARR REG(0x4000042C)
#define TIM3_CCR1 REG(0x40000434)

#define ADC1_SR REG(0x40012400) /* bit 1: EOC */
#define ADC1_CR2 REG(0x40012408)
#define ADC1_SMPR2 REG(0x40012410)
#define ADC1_SQR3 REG(0x40012434)
#define ADC1_DR REG(0x4001244C)

#endif
