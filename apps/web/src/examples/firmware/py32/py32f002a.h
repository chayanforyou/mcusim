/* py32f002a.h: the PY32F002A registers the example programs use, from the
 * PY32F002A reference manual v1.0. Our own definitions; no vendor header. */
#ifndef PY32F002A_H
#define PY32F002A_H
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))

/* SysTick (Cortex-M0+). */
#define SYST_CSR REG(0xE000E010)
#define SYST_RVR REG(0xE000E014)

/* RCC: GPIO clocks in IOPENR, peripheral clocks in APBENR2. */
#define RCC_IOPENR REG(0x40021034)
#define RCC_APBENR2 REG(0x40021040)

/* GPIO ports A and B (F0-style: MODER, PUPDR, IDR, ODR, BSRR, AFRL). */
#define GPIOA 0x50000000u
#define GPIOB 0x50000400u
#define MODER(p) REG((p) + 0x00)
#define PUPDR(p) REG((p) + 0x0C)
#define ODR(p) REG((p) + 0x14)
#define AFRL(p) REG((p) + 0x20)

/* EXTI: falling-edge trigger and pending registers. */
#define EXTI_FTSR REG(0x40021804)
#define EXTI_PR REG(0x4002180C)

/* USART1. */
#define USART1_SR REG(0x40013800)
#define USART1_DR REG(0x40013804)
#define USART1_BRR REG(0x40013808)
#define USART1_CR1 REG(0x4001380C)

/* TIM1 (advanced timer: outputs need BDTR.MOE). */
#define TIM1_CR1 REG(0x40012C00)
#define TIM1_EGR REG(0x40012C14)
#define TIM1_CCMR1 REG(0x40012C18)
#define TIM1_CCER REG(0x40012C20)
#define TIM1_PSC REG(0x40012C28)
#define TIM1_ARR REG(0x40012C2C)
#define TIM1_CCR1 REG(0x40012C34)
#define TIM1_BDTR REG(0x40012C44)

/* ADC (F0-style). */
#define ADC_ISR REG(0x40012400)
#define ADC_CR REG(0x40012408)
#define ADC_SMPR REG(0x40012414)
#define ADC_CHSELR REG(0x40012428)
#define ADC_DR REG(0x40012440)

#endif
