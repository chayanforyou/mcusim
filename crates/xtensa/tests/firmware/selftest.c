/* Xtensa core self-test, for the ESP8266's LX106 and (-DESP32) the
   ESP32's LX6. The integer, memory, 64-bit and floating-point parts print
   hashes that a native build of this file (-DHOST) prints too; the rest
   checks exceptions, interrupts and special registers. Output goes to a
   byte port at 0x60000000. */
#include <stddef.h>
#include <stdint.h>

#ifdef HOST
#include <stdio.h>
static void putch(char c) { putchar(c); }
#else
#define PORT (*(volatile uint8_t *)0x60000000)
static void putch(char c) { PORT = (uint8_t)c; }
#endif

static void puts_(const char *s) {
  while (*s) putch(*s++);
}
static void puthex(uint32_t v) {
  for (int k = 28; k >= 0; k -= 4) putch("0123456789abcdef"[(v >> k) & 15]);
}
static void putdec(uint32_t v) {
  char b[12];
  int n = 0;
  do b[n++] = (char)('0' + v % 10); while (v /= 10);
  while (n) putch(b[--n]);
}

static uint32_t h = 2166136261u;
static void mix(uint32_t v) {
  for (int k = 0; k < 4; k++) h = (h ^ ((v >> (8 * k)) & 0xff)) * 16777619u;
}

static volatile uint32_t seed = 0x12345678;
static uint32_t rnd(void) {
  uint32_t x = seed;
  x ^= x << 13;
  x ^= x >> 17;
  x ^= x << 5;
  seed = x;
  return x;
}

static int fib(int n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }

static int classify(uint32_t x) {
  switch (x % 9) {
  case 0: return 11;
  case 1: return -7;
  case 2: return 300;
  case 3: return (int)x >> 3;
  case 4: return 42;
  case 5: return -1000;
  case 6: return (int)(x & 0xff);
  case 7: return 5;
  default: return 0;
  }
}

static void integers(void) {
  h = 2166136261u;
  for (int i = 0; i < 300; i++) {
    uint32_t a = rnd(), b = rnd() | 1;
    int32_t sa = (int32_t)a, sb = (int32_t)b;
    mix(a + b);
    mix(a - b);
    mix(a * b);
    mix(a / b);
    mix(a % b);
    mix((uint32_t)(sa / sb));
    mix((uint32_t)(sa % sb));
    mix(a << (b & 31));
    mix(a >> (b & 31));
    mix((uint32_t)(sa >> (b & 31)));
    mix((uint32_t)(sa < sb) | (uint32_t)(a < b) << 1 | (uint32_t)(sa >= 7) << 2 | (uint32_t)(a > 300u) << 3);
    mix((uint32_t)(int16_t)a * (uint32_t)(int16_t)b);
    mix((uint32_t)(uint16_t)a * (uint16_t)b);
    mix((uint32_t)(int8_t)a + (uint32_t)(int16_t)(b >> 3));
    mix(a ? (uint32_t)__builtin_clz(a) : 32u);
    mix((uint32_t)__builtin_clrsb((int32_t)b));
    mix((uint32_t)(sa < sb ? sa : sb) + (uint32_t)(a > b ? a : b));
    mix((uint32_t)classify(a));
    mix((a >> 5) & 0x3ff);
    uint64_t p = (uint64_t)a * b, q = p / (b | 0x10000);
    mix((uint32_t)(p >> 32));
    mix((uint32_t)q);
    mix((uint32_t)(((int64_t)sa * sb) >> 17));
    mix((uint32_t)(p << (a & 63) >> 32));
  }
  mix((uint32_t)fib(18));
  puts_("int ");
  puthex(h);
  puts_("\n");
}

struct __attribute__((packed)) packed {
  uint8_t a;
  uint32_t b;
  uint16_t c;
};

static void memory(void) {
  static uint8_t buf[256];
  static int16_t half[64];
  static struct packed p[8];
  h = 2166136261u;
  for (int i = 0; i < 256; i++) buf[i] = (uint8_t)(i * 37 + 11);
  for (int i = 0; i < 64; i++) half[i] = (int16_t)(i * -517 + 99);
  for (int i = 0; i < 8; i++) {
    p[i].a = (uint8_t)i;
    p[i].b = 0x01020304u * (uint32_t)(i + 1);
    p[i].c = (uint16_t)(i * 1000);
  }
  for (int i = 0; i < 256; i += 3) mix(buf[i]);
  for (int i = 0; i < 64; i++) mix((uint32_t)half[i]);
  for (int i = 0; i < 8; i++) mix(p[i].b + p[i].c + p[i].a);
  int8_t *sb = (int8_t *)buf;
  for (int i = 0; i < 256; i += 7) mix((uint32_t)sb[i]);
  puts_("mem ");
  puthex(h);
  puts_("\n");
}

#ifdef ESP32
#ifdef HOST
#include <math.h>
#define SQRTF sqrtf
#else
float __ieee754_sqrtf(float);
#define SQRTF __ieee754_sqrtf
#endif
/* Bits of a result; NaNs as one value (IEEE leaves their sign and
   payload to the implementation). */
static uint32_t fbits(float f) {
  union { float f; uint32_t u; } v = {f};
  return f != f ? 0x7fc00000u : v.u;
}
static uint64_t dbits(double d) {
  union { double d; uint64_t u; } v = {d};
  return d != d ? 0x7ff8000000000000ull : v.u;
}
static float fpick(uint32_t x) {
  /* Mostly ordinary values, some tiny, huge, zero, infinite and NaN. */
  union { uint32_t u; float f; } v;
  switch (x % 16) {
  case 0: v.u = x & 0x807fffff; break;            /* zero / subnormal */
  case 1: v.u = (x & 0x80000000) | 0x7f800000; break; /* infinity */
  case 2: v.u = 0x7fc00000; break;                /* NaN */
  case 3: v.u = (x & 0x80ffffff) | 0x7e000000; break; /* huge */
  default: v.u = (x & 0x83ffffff) | 0x3c000000; break; /* 2^-7 .. 2^8 */
  }
  return v.f;
}

/* Recursion with many live values: window overflows and underflows of all
   three frame sizes. */
static uint32_t deep(uint32_t n, uint32_t a, uint32_t b) {
  if (n == 0) return a ^ b;
  uint32_t x = a * 3 + n, y = b ^ (a << 3), z = a + b + n;
  uint32_t r = deep(n - 1, x + z, y - z);
  return r * 31 + x + y * 7 + z;
}

static void floats(void) {
  h = 2166136261u;
  for (int i = 0; i < 400; i++) {
    float a = fpick(rnd()), b = fpick(rnd());
    mix(fbits(a + b));
    mix(fbits(a - b));
    mix(fbits(a * b));
    mix(fbits(a / b));
    mix(fbits(SQRTF(a)));
    mix(fbits(a * b + a));
    mix((uint32_t)(a < b) | (uint32_t)(a <= b) << 1 | (uint32_t)(a == b) << 2 | (uint32_t)(a != a) << 3);
    if (a > -2e9f && a < 2e9f) mix((uint32_t)(int32_t)a);
    mix(fbits((float)(int32_t)rnd()));
    mix(fbits((float)(rnd() >> 3)));
    double x = (double)a * 3.25, y = (double)b - 1e-3;
    uint64_t q = dbits(x / y), p = dbits(x * y + x);
    mix((uint32_t)q);
    mix((uint32_t)(q >> 32));
    mix((uint32_t)p);
    mix(fbits((float)x));
  }
  puts_("float ");
  puthex(h);
  puts_("\ndeep ");
  puthex(deep(60, 0x1234, 0x9876));
  puts_("\n");
}
#endif

#ifndef HOST
/* Exception and interrupt state, written by exc_handler. */
volatile uint32_t syscalls, unaligned, timer_irqs, soft_irqs, last_vaddr;
#ifdef ESP32
volatile uint32_t div0s, cp_traps, level3_irqs;
#endif

static inline uint32_t ccount(void) {
  uint32_t v;
  __asm__ volatile("rsr %0, ccount" : "=r"(v));
  return v;
}

/* Called from the vector with the cause and EPC1; returns where to resume. */
uint32_t exc_handler(uint32_t cause, uint32_t epc) {
  uint32_t v;
  switch (cause) {
  case 1:
    syscalls++;
    return epc + 3;
  case 9:
    unaligned++;
    __asm__ volatile("rsr %0, excvaddr" : "=r"(v));
    last_vaddr = v;
    return epc + 3;
  case 4:
    __asm__ volatile("rsr %0, interrupt" : "=r"(v));
    if (v & (1 << 6)) {
      timer_irqs++;
      /* Writing CCOMPARE0 clears the timer interrupt. */
      uint32_t far = ccount() - 1;
      __asm__ volatile("wsr %0, ccompare0" ::"r"(far));
    }
    if (v & (1 << 7)) {
      soft_irqs++;
      uint32_t bit = 1 << 7;
      __asm__ volatile("wsr %0, intclear" ::"r"(bit));
    }
    return epc;
#ifdef ESP32
  case 6:
    div0s++;
    return epc + 3;
  case 32: {
    /* Coprocessor 0 disabled: enable the FPU and retry. */
    uint32_t cp = 1;
    cp_traps++;
    __asm__ volatile("wsr %0, cpenable\n rsync" ::"r"(cp));
    return epc;
  }
#endif
  default:
    puts_("unexpected exception ");
    putdec(cause);
    puts_("\n");
    __asm__ volatile("break 1, 15");
    return epc;
  }
}

static void exceptions(void) {
  __asm__ volatile("syscall");
  __asm__ volatile("syscall");
  puts_("syscall ");
  putdec(syscalls);
  puts_("\n");

  static uint32_t words[2];
  volatile uint32_t r;
  uint32_t addr = (uint32_t)words + 1;
#ifdef ESP32
  /* The LX6 does an unaligned L32I in hardware (core-isa.h:
     XCHAL_UNALIGNED_LOAD_HW); L32AI must still be aligned. A wrong value
     counts 100. */
  words[0] = 0x44332211;
  words[1] = 0x88776655;
  __asm__ volatile("_l32i %0, %1, 0" : "=r"(r) : "r"(addr) : "memory");
  if (r != 0x55443322)
    unaligned += 100;
  __asm__ volatile("l32ai %0, %1, 0" : "=r"(r) : "r"(addr));
#else
  /* `_l32i`: the 3-byte form (the handler resumes at EPC + 3). */
  __asm__ volatile("_l32i %0, %1, 0" : "=r"(r) : "r"(addr));
#endif
  puts_("unaligned ");
  putdec(unaligned);
  puts_(last_vaddr == addr ? " vaddr ok\n" : " vaddr wrong\n");

  /* Timer: CCOMPARE0 1000 cycles ahead, wait for it. */
  uint32_t en = (1 << 6) | (1 << 7);
  __asm__ volatile("wsr %0, intenable" ::"r"(en));
  uint32_t at = ccount() + 1000;
  __asm__ volatile("wsr %0, ccompare0" ::"r"(at));
  __asm__ volatile("rsil a2, 0" ::: "a2");
  __asm__ volatile("waiti 0");
  uint32_t woke = ccount();
  puts_("timer ");
  putdec(timer_irqs);
  puts_((int32_t)(woke - at) >= 0 && woke - at < 200 ? " on time\n" : " late\n");

  /* Software interrupt, masked by RSIL 1 until lowered. */
  uint32_t bit = 1 << 7;
  __asm__ volatile("rsil a2, 1" ::: "a2");
  __asm__ volatile("wsr %0, intset" ::"r"(bit));
  uint32_t before = soft_irqs;
  __asm__ volatile("rsil a2, 0" ::: "a2");
  __asm__ volatile("nop");
  puts_("soft ");
  putdec(before);
  puts_(" ");
  putdec(soft_irqs);
  puts_("\n");

  /* SAR and the funnel shifts. */
  uint32_t lo = 0x89abcdef, hi = 0x01234567, out;
  __asm__ volatile("ssai 12\n src %0, %1, %2" : "=r"(out) : "r"(hi), "r"(lo));
  puts_("src ");
  puthex(out);
  puts_("\n");

  /* NSAU / NSA of zero (C's clz leaves it undefined). */
  uint32_t zero = 0, nu, ns;
  __asm__ volatile("nsau %0, %2\n nsa %1, %2" : "=r"(nu), "=r"(ns) : "r"(zero));
  puts_("nsa0 ");
  putdec(nu);
  puts_(" ");
  putdec(ns);
  puts_("\n");
}
#endif

#if defined(ESP32) && !defined(HOST)
static void lx6(void) {
  /* Divide by zero: QUOU traps (cause 6), the handler skips it. */
  volatile uint32_t num = 7, zero = 0, q = 0;
  __asm__ volatile("quou %0, %1, %2" : "=r"(q) : "r"(num), "r"(zero));
  puts_("div0 ");
  putdec(div0s);
  puts_(" ");
  putdec(num);
  puts_("\n");

  /* CCOMPARE1 (level 3) interrupts through PS.INTLEVEL 1, which masks
     level-1 interrupts (the software interrupt stays pending). */
  uint32_t en = (1 << 15) | (1 << 7), bit = 1 << 7, before = soft_irqs;
  __asm__ volatile("wsr %0, intenable" ::"r"(en));
  __asm__ volatile("rsil a2, 1" ::: "a2");
  __asm__ volatile("wsr %0, intset" ::"r"(bit));
  uint32_t at = ccount() + 500;
  __asm__ volatile("wsr %0, ccompare1" ::"r"(at));
  while (level3_irqs == 0) {
  }
  uint32_t masked = soft_irqs == before;
  __asm__ volatile("rsil a2, 0" ::: "a2");
  puts_("level3 ");
  putdec(level3_irqs);
  puts_(" masked");
  putdec(masked);
  puts_("\n");

  /* The FPU starts disabled: the first FP instruction traps, the handler
     enables it and the instruction runs again. */
  volatile float fa = 1.5f, fb = 1.0f;
  float fc = fa + fb;
  puts_("fpu lazy ");
  putdec(cp_traps);
  puts_(fc == 2.5f ? " 2.5\n" : " wrong\n");

  /* MAC16: (-1) * 255 into ACC (signed halves), then ACC += 255 * 255. */
  uint32_t lo, hi, m1 = 0xffff, m2 = 255;
  __asm__ volatile("mul.aa.ll %2, %3\n mula.aa.ll %3, %3\n rsr %0, acclo\n rsr %1, acchi"
                   : "=r"(lo), "=r"(hi) : "r"(m1), "r"(m2));
  puts_("mac16 ");
  puthex(lo);
  puts_(" ");
  puthex(hi);
  puts_("\n");

  /* Booleans: a float compare into b0 and BT. */
  uint32_t taken = 0;
  __asm__ volatile("olt.s b0, %1, %2\n movi %0, 0\n bf b0, 1f\n movi %0, 1\n1:"
                   : "=&r"(taken) : "f"(fb), "f"(fa));
  puts_("bool ");
  putdec(taken);
  puts_("\n");

  uint32_t prid;
  __asm__ volatile("rsr %0, prid" : "=r"(prid));
  puts_("prid ");
  puthex(prid & 0xffff);
  puts_("\n");
}
#endif

int main(void) {
  integers();
  memory();
#ifdef ESP32
  floats();
#endif
#ifndef HOST
  exceptions();
#else
  puts_("syscall 2\nunaligned 1 vaddr ok\ntimer 1 on time\nsoft 0 1\nsrc 56789abc\nnsa0 32 31\n");
#endif
#ifdef ESP32
#ifndef HOST
  lx6();
#else
  puts_("div0 1 7\nlevel3 1 masked1\nfpu lazy 1 2.5\nmac16 0000fd02 00000000\nbool 1\nprid 0000cdcd\n");
#endif
#endif
  return 0;
}
