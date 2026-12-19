/* Division and 64-bit helpers for the core self-test. On the ESP8266 these
   libgcc routines are in the mask ROM (the chip model supplies them there);
   these plain versions keep the core test free of the ROM. */
#include <stdint.h>

uint64_t __udivmoddi4(uint64_t n, uint64_t d, uint64_t *rem) {
  uint64_t q = 0, r = 0;
  for (int i = 63; i >= 0; i--) {
    r = r << 1 | (n >> i & 1);
    if (r >= d) {
      r -= d;
      q |= (uint64_t)1 << i;
    }
  }
  if (rem) *rem = r;
  return q;
}
uint64_t __udivdi3(uint64_t n, uint64_t d) { return __udivmoddi4(n, d, 0); }
uint32_t __udivsi3(uint32_t n, uint32_t d) {
  uint32_t q = 0, r = 0;
  for (int i = 31; i >= 0; i--) {
    r = r << 1 | (n >> i & 1);
    if (r >= d) {
      r -= d;
      q |= 1u << i;
    }
  }
  return q;
}
uint32_t __umodsi3(uint32_t n, uint32_t d) { return n - __udivsi3(n, d) * d; }
int32_t __divsi3(int32_t n, int32_t d) {
  uint32_t q = __udivsi3(n < 0 ? -(uint32_t)n : (uint32_t)n, d < 0 ? -(uint32_t)d : (uint32_t)d);
  return (n < 0) != (d < 0) ? -(int32_t)q : (int32_t)q;
}
int32_t __modsi3(int32_t n, int32_t d) { return n - __divsi3(n, d) * d; }
uint64_t __umulsidi3(uint32_t a, uint32_t b) {
  uint32_t al = a & 0xffff, ah = a >> 16, bl = b & 0xffff, bh = b >> 16;
  uint64_t mid = (uint64_t)(al * bh) + (uint64_t)(ah * bl);
  return (uint64_t)(al * bl) + (mid << 16) + ((uint64_t)(ah * bh) << 32);
}
int64_t __muldi3(int64_t a, int64_t b) {
  uint64_t ua = (uint64_t)a, ub = (uint64_t)b;
  uint64_t lo = __umulsidi3((uint32_t)ua, (uint32_t)ub);
  return (int64_t)(lo + ((uint64_t)((uint32_t)(ua >> 32) * (uint32_t)ub + (uint32_t)ua * (uint32_t)(ub >> 32)) << 32));
}

/* 64-bit shifts on 32-bit halves (these are in the ROM too). */
typedef union {
  uint64_t u;
  struct { uint32_t lo, hi; } w;
} dw;
uint64_t __ashldi3(uint64_t a, int b) {
  dw x = {a}, r;
  if (b == 0) return a;
  if (b >= 32) {
    r.w.lo = 0;
    r.w.hi = x.w.lo << (b - 32);
  } else {
    r.w.lo = x.w.lo << b;
    r.w.hi = x.w.hi << b | x.w.lo >> (32 - b);
  }
  return r.u;
}
uint64_t __lshrdi3(uint64_t a, int b) {
  dw x = {a}, r;
  if (b == 0) return a;
  if (b >= 32) {
    r.w.hi = 0;
    r.w.lo = x.w.hi >> (b - 32);
  } else {
    r.w.hi = x.w.hi >> b;
    r.w.lo = x.w.lo >> b | x.w.hi << (32 - b);
  }
  return r.u;
}
int64_t __ashrdi3(int64_t a, int b) {
  dw x = {(uint64_t)a}, r;
  if (b == 0) return a;
  if (b >= 32) {
    r.w.hi = (uint32_t)((int32_t)x.w.hi >> 31);
    r.w.lo = (uint32_t)((int32_t)x.w.hi >> (b - 32));
  } else {
    r.w.hi = (uint32_t)((int32_t)x.w.hi >> b);
    r.w.lo = x.w.lo >> b | x.w.hi << (32 - b);
  }
  return (int64_t)r.u;
}
