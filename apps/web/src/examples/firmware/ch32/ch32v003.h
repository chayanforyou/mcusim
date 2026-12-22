/* ch32v003.h: the CH32V003 registers the example programs use, from the
 * CH32V003 reference manual V1.9. Our own definitions; no vendor header. */
#ifndef CH32V003_H
#define CH32V003_H
#include <stdint.h>

#define REG(a) (*(volatile uint32_t *)(a))

/* RCC: HCLK prescaler in CFGR0 (reset: HSI / 3), clocks in APB2PCENR. */
#define RCC_CFGR0 REG(0x40021004)
#define RCC_APB2PCENR REG(0x40021018)

/* GPIO: four configuration bits per pin (F1-style). */
#define GPIOA_CFGLR REG(0x40010800)
#define GPIOC_CFGLR REG(0x40011000)

/* TIM1 (advanced timer: outputs need BDTR.MOE). */
#define TIM1_CTLR1 REG(0x40012C00)
#define TIM1_INTFR REG(0x40012C10)
#define TIM1_SWEVGR REG(0x40012C14)
#define TIM1_CHCTLR2 REG(0x40012C1C)
#define TIM1_CCER REG(0x40012C20)
#define TIM1_PSC REG(0x40012C28)
#define TIM1_ATRLR REG(0x40012C2C)
#define TIM1_CH4CVR REG(0x40012C40)
#define TIM1_BDTR REG(0x40012C44)

/* ADC (F1-style, 10 bits). */
#define ADC_STATR REG(0x40012400)
#define ADC_CTLR2 REG(0x40012408)
#define ADC_SAMPTR2 REG(0x40012410)
#define ADC_RSQR3 REG(0x40012434)
#define ADC_RDATAR REG(0x4001244C)

#endif
