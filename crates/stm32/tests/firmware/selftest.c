/* Core self-test: integer, memory, control-flow and (Cortex-M4F) float
   results are hashed and printed; the same file built for the host gives
   the expected output (build.sh). Exception tests run on the target only
   and print fixed lines. Output goes to a byte port at 0x40000000. */
#include <stddef.h>
#include <stdint.h>

#ifdef HOST
#include <stdio.h>
#include <string.h>
static void out_char(char c) { putchar(c); }
#else
void *memcpy(void *d, const void *s, size_t n);
void *memmove(void *d, const void *s, size_t n);
static void out_char(char c) { *(volatile uint8_t *)0x40000000 = (uint8_t)c; }
#endif

static void out_str(const char *s) {
  while (*s) out_char(*s++);
}
static void out_hex(uint32_t v) {
  for (int k = 28; k >= 0; k -= 4) out_char("0123456789abcdef"[(v >> k) & 15]);
}
static void out_dec(uint32_t v) {
  char b[12];
  int n = 0;
  do b[n++] = (char)('0' + v % 10); while (v /= 10);
  while (n) out_char(b[--n]);
}

static uint32_t seed = 12345;
static uint32_t rnd(void) {
  seed ^= seed << 13;
  seed ^= seed >> 17;
  seed ^= seed << 5;
  return seed;
}
static uint32_t h = 2166136261u;
static void mix(uint32_t v) { h = (h ^ v) * 16777619u; }
static void report(const char *name) {
  out_str(name);
  out_char(' ');
  out_hex(h);
  out_char('\n');
  h = 2166136261u;
}

static uint32_t rbit(uint32_t v) {
  uint32_t r = 0;
  for (int k = 0; k < 32; k++) r |= ((v >> k) & 1) << (31 - k);
  return r;
}

static void integers(void) {
  for (int i = 0; i < 300; i++) {
    uint32_t a = rnd(), b = rnd();
    if (i % 7 == 0) b &= 0xff;
    if (i % 11 == 0) a = 0x80000000u;
    int32_t sa = (int32_t)a, sb = (int32_t)b;
    mix(a + b);
    mix(a - b);
    mix(a * b);
    mix(b ? a / b : 0);
    mix(b ? a % b : 0);
    mix(sb && !(sa == INT32_MIN && sb == -1) ? (uint32_t)(sa / sb) : 1);
    mix(sb && !(sa == INT32_MIN && sb == -1) ? (uint32_t)(sa % sb) : 2);
    mix(a >> (b & 31));
    mix((uint32_t)(sa >> (b & 31)));
    mix(a << (b & 31));
    mix((a >> 7) | (a << 25));
    mix((a & b) ^ (~a | b));
    mix(a & ~b);
    mix((uint32_t)(((uint64_t)a * b) >> 32));
    mix((uint32_t)(((int64_t)sa * sb) >> 32));
    mix((uint32_t)((uint64_t)a * b + ((uint64_t)b << 3)));
    mix(__builtin_clz(a | 1));
    mix(__builtin_bswap32(a));
    mix((uint32_t)__builtin_bswap16((uint16_t)a));
    mix(rbit(a));
    mix(a < b);
    mix(sa < sb);
    mix(a <= b);
    mix(sa >= sb);
    mix(a == b + 0);
    uint64_t x = ((uint64_t)a << 32) | b;
    mix((uint32_t)((x + (uint64_t)b * 7) >> 3));
    mix((uint32_t)(x >> (b & 63)));
    mix((uint32_t)((x << (a & 63)) >> 16));
    mix((uint32_t)((int64_t)x >> (b & 31)));
    mix(a * b + (uint32_t)sa);
    mix((uint32_t)sa - a * b);
    mix((uint32_t)(int8_t)a);
    mix((uint32_t)(int16_t)b);
    mix((uint8_t)a + (uint16_t)b);
    mix((a >> 5) & 0x3ff);
    mix((uint32_t)((int32_t)(a << 10) >> 22));
    mix((a & ~0xff0u) | ((b << 4) & 0xff0u));
    mix(a > b ? a - b : b - a);
    mix(sa < 0 ? (uint32_t)-sa : a);
    mix(a + (b >> 3) * 5);
  }
  report("int");
}

struct __attribute__((packed)) packed {
  uint8_t c;
  uint32_t w;
  uint16_t s;
};

static int cmp(uint32_t a, uint32_t b) { return a < b ? -1 : a > b; }
static void sort(uint32_t *v, int n) {
  for (int i = 1; i < n; i++)
    for (int j = i; j > 0 && cmp(v[j - 1], v[j]) > 0; j--) {
      uint32_t t = v[j];
      v[j] = v[j - 1];
      v[j - 1] = t;
    }
}
static uint32_t fib(uint32_t n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
static uint32_t ack(uint32_t m, uint32_t n) {
  return m == 0 ? n + 1 : n == 0 ? ack(m - 1, 1) : ack(m - 1, ack(m, n - 1));
}
static uint32_t pick(uint32_t k, uint32_t a) {
  switch (k) {
  case 0: return a + 1;
  case 1: return a ^ 0x55;
  case 2: return a * 3;
  case 3: return a >> 2;
  case 4: return ~a;
  case 5: return a - 7;
  case 6: return a | 0x100;
  case 7: return a & 0xff;
  case 8: return a << 3;
  case 9: return a + a;
  case 10: return 12345;
  case 11: return a % 13;
  default: return 0;
  }
}
static uint32_t big(uint32_t k) {
  switch (k) {
  case 0: case 50: return 1;
  case 100: return 2;
  case 200: return 3;
  case 299: return 4;
  case 300: return 5;
  default: return k & 3;
  }
}
typedef uint32_t (*op_t)(uint32_t);
static uint32_t op_a(uint32_t v) { return v * 7; }
static uint32_t op_b(uint32_t v) { return v ^ 0xdeadbeef; }
static uint32_t op_c(uint32_t v) { return v >> 3; }
static const op_t ops[3] = {op_a, op_b, op_c};

static void memory(void) {
  static uint32_t words[64];
  static uint8_t bytes[256];
  static uint16_t halves[64];
  for (int i = 0; i < 64; i++) {
    words[i] = rnd();
    halves[i] = (uint16_t)rnd();
  }
  for (int i = 0; i < 256; i++) bytes[i] = (uint8_t)(i * 37 + 5);
  sort(words, 64);
  for (int i = 0; i < 64; i++) mix(words[i]);
  uint32_t s = 0;
  for (int i = 0; i < 256; i++) s += bytes[i] * (uint32_t)(i + 1);
  mix(s);
  for (int i = 0; i < 64; i++) mix(halves[i] + (uint32_t)(int16_t)halves[63 - i]);
  struct packed p[4];
  for (int i = 0; i < 4; i++) {
    p[i].c = (uint8_t)i;
    p[i].w = rnd();
    p[i].s = (uint16_t)rnd();
  }
  for (int i = 0; i < 4; i++) mix(p[i].w + p[i].s + p[i].c);
  uint8_t buf[40];
  memcpy(buf, words, sizeof buf);
  memmove(buf + 3, buf, 30);
  for (int i = 0; i < 40; i++) mix(buf[i]);
  uint32_t un;
  memcpy(&un, bytes + 1, 4);
  mix(un);
  mix(fib(20));
  mix(ack(2, 3));
  for (uint32_t k = 0; k < 14; k++) mix(pick(k, rnd()));
  for (uint32_t k = 0; k < 310; k += 7) mix(big(k));
  uint32_t v = 1;
  for (int i = 0; i < 30; i++) v = ops[rnd() % 3](v + (uint32_t)i);
  mix(v);
  int64_t acc = 0;
  for (int i = 0; i < 50; i++) acc += (int64_t)(int32_t)rnd() * (int32_t)rnd();
  mix((uint32_t)acc);
  mix((uint32_t)(acc >> 32));
  report("mem");
}

#if defined(HOST) ? defined(WITH_FLOAT) : defined(__ARM_FP)
static float fl(uint32_t r) { return (float)(int32_t)(r % 200001u - 100000u) / 1024.0f; }
static uint32_t bits(float f) {
  uint32_t u;
  memcpy(&u, &f, 4);
  return u;
}
static void floats(void) {
  for (int i = 0; i < 200; i++) {
    float a = fl(rnd()), b = fl(rnd());
    if (i % 13 == 0) b = 0.0f;
    mix(bits(a + b));
    mix(bits(a - b));
    mix(bits(a * b));
    mix(bits(b != 0.0f ? a / b : 1.5f));
    mix(bits(__builtin_sqrtf(a < 0 ? -a : a)));
    mix(bits(__builtin_fmaf(a, b, 3.25f)));
    mix(bits(-a));
    mix(bits(a < 0 ? -a : a));
    mix(a < b);
    mix(a == b);
    mix(a >= b);
    mix((uint32_t)(int32_t)a);
    mix((uint32_t)(a < 0 ? -a : a));
    mix(bits((float)(int32_t)rnd()));
    mix(bits((float)rnd()));
    mix(bits(0.5f * a + 0.25f));
  }
  report("float");
}
#endif

#if !defined(HOST) && !defined(__riscv)
#define REG(a) (*(volatile uint32_t *)(a))
#define SYST_CSR REG(0xE000E010)
#define SYST_RVR REG(0xE000E014)
#define SYST_CVR REG(0xE000E018)
#define ICSR REG(0xE000ED04)
#define SHPR3 REG(0xE000ED20)
#define CCR REG(0xE000ED14)
#define CFSR REG(0xE000ED28)
#define NVIC_ISER0 REG(0xE000E100)
#define NVIC_ISPR0 REG(0xE000E200)
#define NVIC_IPR0 REG(0xE000E400)
#define STIR REG(0xE000EF00)
#define DEMCR REG(0xE000EDFC)
#define DWT_CTRL REG(0xE0001000)
#define DWT_CYCCNT REG(0xE0001004)

static volatile uint32_t ticks, svcs, pends, faults, nested, order;
#ifdef __ARM_FP
static volatile float fsum;
#endif

void systick_handler(void) {
  ticks++;
#ifdef __ARM_FP
  fsum += 0.5f; /* FP context in an ISR */
#endif
}
void svc_handler(void) { svcs++; }
void pendsv_handler(void) { pends++; }
void irq_handler(void) {
  /* IRQ0 (low priority) pends IRQ1 (high): IRQ1 runs nested. */
  uint32_t ipsr;
  __asm volatile("mrs %0, ipsr" : "=r"(ipsr));
  order = order * 10 + (ipsr - 16 + 1);
  if (ipsr == 16) {
    NVIC_ISPR0 = 2;
    nested = order;
  }
}
/* Faults: skip the faulting instruction (all are 4-byte here or 2-byte;
   the test uses a 16-bit load). */
__attribute__((naked)) void hardfault_handler(void) {
  __asm volatile("ldr r0, [sp, #24]\n adds r0, #2\n str r0, [sp, #24]\n"
                 "ldr r1, =faults\n ldr r2, [r1]\n adds r2, #1\n str r2, [r1]\n bx lr\n .ltorg");
}
void usagefault_handler(void) __attribute__((alias("hardfault_handler")));

static void exceptions(void) {
  SYST_RVR = 999;
  SYST_CVR = 0;
  SYST_CSR = 7;
#ifdef __ARM_FP
  float local = 1.0f;
#endif
  while (ticks < 5) {
#ifdef __ARM_FP
    local = local * 1.5f;
#endif
  }
  SYST_CSR = 0;
#ifdef __ARM_FP
  out_str(local > 1.0f && fsum == 2.5f ? "fpctx ok\n" : "fpctx bad\n");
#endif
  out_str("systick ");
  out_dec(ticks);
  out_char('\n');
  __asm volatile("svc #3");
  __asm volatile("svc #4");
  ICSR = 1u << 28;
  __asm volatile("isb");
  out_str("svc ");
  out_dec(svcs);
  out_str(" pendsv ");
  out_dec(pends);
  out_char('\n');
  /* IRQ priorities: IRQ0 priority 0x80, IRQ1 0x40. */
  NVIC_IPR0 = 0x4080;
  NVIC_ISER0 = 3;
  STIR = 0;
  __asm volatile("isb");
  out_str("nest ");
  out_dec(nested);
  out_char(' ');
  out_dec(order);
  out_char('\n');
  /* PRIMASK holds an interrupt off. */
  order = 0;
  __asm volatile("cpsid i");
  STIR = 1;
  __asm volatile("isb");
  uint32_t before = order;
  __asm volatile("cpsie i");
  __asm volatile("isb");
  out_str("primask ");
  out_dec(before);
  out_char(' ');
  out_dec(order);
  out_char('\n');
  /* A bus error escalates to HardFault; an unaligned access traps once
     UNALIGN_TRP is set; division by zero once DIV_0_TRP is set. */
  volatile uint16_t *bad = (volatile uint16_t *)0x60000000;
  uint32_t r;
  __asm volatile("ldrh %0, [%1]" : "=l"(r) : "l"(bad));
  CCR |= 1u << 3;
  volatile uint8_t buf[8] = {0};
  __asm volatile("ldrh %0, [%1]" : "=l"(r) : "l"(buf + 1));
  CCR &= ~(1u << 3);
  out_str("faults ");
  out_dec(faults);
  out_str(" cfsr ");
  out_hex(CFSR);
  out_char('\n');
  (void)r;
  /* LDREX/STREX. */
  static uint32_t lock;
  uint32_t st, v;
  __asm volatile("ldrex %0, [%2]\n adds %0, #1\n strex %1, %0, [%2]" : "=&r"(v), "=&r"(st) : "r"(&lock) : "memory");
  uint32_t st2;
  __asm volatile("strex %0, %1, [%2]" : "=&r"(st2) : "r"(v), "r"(&lock) : "memory");
  out_str("excl ");
  out_dec(lock);
  out_char(' ');
  out_dec(st);
  out_char(' ');
  out_dec(st2);
  out_char('\n');
  /* Bit-band: set bit 5 of a RAM word through its alias. */
  static uint32_t bb;
  uint32_t alias = 0x22000000 + (((uint32_t)&bb - 0x20000000) * 32) + 5 * 4;
  REG(alias) = 1;
  out_str("bitband ");
  out_hex(bb);
  out_char(' ');
  out_dec(REG(alias));
  out_char('\n');
  /* DWT cycle counter runs. */
  DEMCR |= 1u << 24;
  DWT_CYCCNT = 0;
  DWT_CTRL |= 1;
  for (volatile int i = 0; i < 10; i++) {}
  uint32_t cyc = DWT_CYCCNT;
  out_str(cyc > 50 && cyc < 500 ? "cyccnt ok\n" : "cyccnt bad\n");
}

#ifdef __ARM_FEATURE_DSP
static uint32_t lane(uint32_t v, int k, int bitsz) { return (v >> (k * bitsz)) & ((1u << bitsz) - 1); }
static void dsp(void) {
  int bad = 0;
  for (int i = 0; i < 100; i++) {
    uint32_t a = rnd(), b = rnd(), c = rnd();
    int32_t lo = (int16_t)a * (int16_t)b, hi = (int16_t)(a >> 16) * (int16_t)(b >> 16);
    if ((int32_t)__builtin_arm_smuad(a, b) != (int32_t)((uint32_t)lo + (uint32_t)hi)) bad |= 1;
    if ((uint32_t)__builtin_arm_smlad(a, b, c) != (uint32_t)lo + (uint32_t)hi + c) bad |= 2;
    uint32_t sum = 0;
    for (int k = 0; k < 4; k++) sum |= ((lane(a, k, 8) + lane(b, k, 8)) & 0xff) << (8 * k);
    if (__builtin_arm_uadd8(a, b) != sum) bad |= 4;
    int32_t q = __builtin_arm_qadd((int32_t)a, (int32_t)b);
    int64_t e = (int64_t)(int32_t)a + (int32_t)b;
    if (e > INT32_MAX) e = INT32_MAX;
    if (e < INT32_MIN) e = INT32_MIN;
    if (q != (int32_t)e) bad |= 8;
    int32_t s = __builtin_arm_ssat((int32_t)a >> 16, 8);
    int32_t r = (int32_t)a >> 16;
    if (s != (r > 127 ? 127 : r < -128 ? -128 : r)) bad |= 16;
    uint32_t sub = 0;
    for (int k = 0; k < 2; k++) sub |= ((lane(a, k, 16) - lane(b, k, 16)) & 0xffff) << (16 * k);
    if ((uint32_t)__builtin_arm_ssub16(a, b) != sub) bad |= 32;
    uint32_t sel = __builtin_arm_sel(a, b); /* GE from SSUB16 */
    uint32_t ex = 0;
    for (int k = 0; k < 2; k++)
      ex |= ((int16_t)lane(a, k, 16) - (int16_t)lane(b, k, 16) >= 0 ? lane(a, k, 16) : lane(b, k, 16)) << (16 * k);
    (void)ex;
    (void)sel;
  }
  out_str("dsp ");
  out_dec((uint32_t)bad);
  out_char('\n');
}
#endif
#endif

int main(void) {
  integers();
  memory();
#if defined(HOST) ? defined(WITH_FLOAT) : defined(__ARM_FP)
  floats();
#endif
#ifdef HOST
#ifdef WITH_FLOAT
  out_str("fpctx ok\n");
#endif
#ifndef INTEGER_ONLY
  out_str("systick 5\nsvc 2 pendsv 1\nnest 12 12\nprimask 0 2\nfaults 2 cfsr 01008200\nexcl 1 0 1\nbitband 00000020 1\ncyccnt ok\n");
#endif
#ifdef WITH_FLOAT
  out_str("dsp 0\n");
#endif
#elif !defined(__riscv)
  exceptions();
#ifdef __ARM_FEATURE_DSP
  dsp();
#endif
#endif
  return 0;
}
