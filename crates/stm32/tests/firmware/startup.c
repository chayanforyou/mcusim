/* Vector table, reset handler and the memory functions the compiler may
   call. A handler a test does not define loops in default_handler. */
#include <stdint.h>
#include <stddef.h>

extern uint32_t _estack, _sidata, _sdata, _edata, _sbss, _ebss;
int main(void);

void default_handler(void) { for (;;) {} }
void reset_handler(void);
#define WEAK __attribute__((weak, alias("default_handler")))
void nmi_handler(void) WEAK;
void hardfault_handler(void) WEAK;
void memmanage_handler(void) WEAK;
void busfault_handler(void) WEAK;
void usagefault_handler(void) WEAK;
void svc_handler(void) WEAK;
void pendsv_handler(void) WEAK;
void systick_handler(void) WEAK;
void irq_handler(void) WEAK;

__attribute__((section(".vectors"), used)) void (*const vectors[16 + 96])(void) = {
    (void (*)(void))&_estack, reset_handler, nmi_handler, hardfault_handler,
    memmanage_handler, busfault_handler, usagefault_handler, 0, 0, 0, 0,
    svc_handler, 0, 0, pendsv_handler, systick_handler,
    [16 ... 111] = irq_handler,
};

void reset_handler(void) {
  uint32_t *src = &_sidata;
  for (uint32_t *d = &_sdata; d < &_edata;) *d++ = *src++;
  for (uint32_t *d = &_sbss; d < &_ebss;) *d++ = 0;
#ifdef __ARM_FP
  *(volatile uint32_t *)0xE000ED88 |= 0xF << 20; /* CPACR: CP10, CP11 */
  __asm volatile("dsb\n isb");
#endif
  main();
  __asm volatile("bkpt #0");
  for (;;) {}
}

void *memcpy(void *d, const void *s, size_t n) {
  uint8_t *dp = d;
  const uint8_t *sp = s;
  while (n--) *dp++ = *sp++;
  return d;
}
void *memmove(void *d, const void *s, size_t n) {
  uint8_t *dp = d;
  const uint8_t *sp = s;
  if (dp < sp) while (n--) *dp++ = *sp++;
  else while (n--) dp[n] = sp[n];
  return d;
}
void *memset(void *d, int c, size_t n) {
  uint8_t *dp = d;
  while (n--) *dp++ = (uint8_t)c;
  return d;
}
