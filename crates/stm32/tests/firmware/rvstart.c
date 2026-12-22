/* Start-up code of the RISC-V test programs: the vector table (absolute
   addresses, as WCH's own start-up code sets it up), memory set-up, the
   hardware stacking and nesting of interrupts, and the arithmetic that the
   compiler calls on a core without multiplication. */
#include <stddef.h>
#include <stdint.h>

extern uint32_t _sidata, _sdata, _edata, _sbss, _ebss;
int main(void);
void reset_handler(void);

__attribute__((naked, section(".start"), used)) void start(void) {
  __asm volatile("j reset_entry");
}

#define WEAK __attribute__((weak, alias("default_handler")))
__attribute__((interrupt)) void default_handler(void) { for (;;) {} }
void exception_handler(void) WEAK;
void systick_handler(void) WEAK;
void software_handler(void) WEAK;
void exti_handler(void) WEAK;
void adc_handler(void) WEAK;
void usart_handler(void) WEAK;
void tim1_up_handler(void) WEAK;
void tim2_handler(void) WEAK;

#define NONE default_handler
__attribute__((section(".vectors"), used, aligned(1024))) void (*const vectors[39])(void) = {
    NONE, NONE, NONE, exception_handler, NONE, NONE, NONE, NONE, NONE, NONE, NONE, NONE,
    systick_handler, NONE, software_handler, NONE, NONE, NONE, NONE, NONE,
    exti_handler, NONE, NONE, NONE, NONE, NONE, NONE, NONE, NONE,
    adc_handler, NONE, NONE, usart_handler, NONE, NONE,
    tim1_up_handler, NONE, NONE, tim2_handler,
};

__attribute__((naked, used)) void reset_entry(void) {
  __asm volatile(
      "la sp, _estack\n"
      "li t0, 3\n csrw 0x804, t0\n" /* INTSYSCR: stacking and nesting */
      "la t0, vectors\n ori t0, t0, 3\n csrw mtvec, t0\n"
      "li t0, 0x88\n csrw mstatus, t0\n" /* interrupts on */
      "j reset_handler\n");
}

void reset_handler(void) {
  uint32_t *src = &_sidata;
  for (uint32_t *d = &_sdata; d < &_edata;) *d++ = *src++;
  for (uint32_t *d = &_sbss; d < &_ebss;) *d++ = 0;
  main();
  for (;;) {}
}

uint32_t __mulsi3(uint32_t a, uint32_t b) {
  uint32_t r = 0;
  for (; b; b >>= 1, a <<= 1)
    if (b & 1) r += a;
  return r;
}
uint64_t __muldi3(uint64_t a, uint64_t b) {
  uint64_t r = 0;
  for (; b; b >>= 1, a <<= 1)
    if (b & 1) r += a;
  return r;
}
static uint64_t divide(uint64_t a, uint64_t b, uint64_t *rest) {
  uint64_t q = 0, r = 0;
  for (int k = 63; k >= 0; k--) {
    r = r << 1 | (a >> k & 1);
    q <<= 1;
    if (r >= b) r -= b, q |= 1;
  }
  *rest = r;
  return q;
}
uint64_t __udivdi3(uint64_t a, uint64_t b) { uint64_t r; return divide(a, b, &r); }
uint64_t __umoddi3(uint64_t a, uint64_t b) { uint64_t r; divide(a, b, &r); return r; }
static uint32_t divide32(uint32_t a, uint32_t b, uint32_t *rest) {
  uint32_t q = 0, r = 0;
  for (int k = 31; k >= 0; k--) {
    r = r << 1 | (a >> k & 1);
    q <<= 1;
    if (r >= b) r -= b, q |= 1;
  }
  *rest = r;
  return q;
}
uint32_t __udivsi3(uint32_t a, uint32_t b) { uint32_t r; return divide32(a, b, &r); }
uint32_t __umodsi3(uint32_t a, uint32_t b) { uint32_t r; divide32(a, b, &r); return r; }
static uint32_t size_of(int32_t v) { return v < 0 ? -(uint32_t)v : (uint32_t)v; }
int32_t __divsi3(int32_t a, int32_t b) {
  uint32_t r, q = divide32(size_of(a), size_of(b), &r);
  return (int32_t)((a ^ b) < 0 ? -q : q);
}
int32_t __modsi3(int32_t a, int32_t b) {
  uint32_t r;
  divide32(size_of(a), size_of(b), &r);
  return (int32_t)(a < 0 ? -r : r);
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
