//! Runtime-library functions both Espressif chips keep in their mask ROMs
//! (libgcc's integer, 64-bit and soft-float helpers, and C library
//! string / memory / ctype functions), done natively by name. The chips map
//! their ROM addresses to these names and pass the arguments, whatever
//! their calling convention.
//!
//! Assumed where C leaves it undefined: float-to-integer conversions
//! saturate (NaN gives 0), shifts use the low 6 bits of the count.

use crate::bus::Bus;

/// A function's result.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ret {
    /// No value.
    Void,
    /// In a2.
    U32(u32),
    /// In a2 (low) and a3 (high).
    U64(u64),
    /// Integer division by zero: the chip raises its exception.
    DivideByZero,
}

/// Read a byte.
pub fn byte(bus: &mut dyn Bus, addr: u32) -> Result<u8, String> {
    bus.read(addr, 1)
        .map(|v| v as u8)
        .ok_or_else(|| format!("bad address 0x{addr:08x}"))
}

/// Write a byte.
pub fn set_byte(bus: &mut dyn Bus, addr: u32, v: u8) -> Result<(), String> {
    bus.write(addr, 1, u32::from(v))
        .ok_or_else(|| format!("bad address 0x{addr:08x}"))
}

/// A NUL-terminated string (at most 64 KiB).
pub fn c_string(bus: &mut dyn Bus, addr: u32) -> Result<Vec<u8>, String> {
    let mut s = Vec::new();
    for k in 0..0x1_0000 {
        match byte(bus, addr.wrapping_add(k))? {
            0 => break,
            b => s.push(b),
        }
    }
    Ok(s)
}

fn f32_from_bits(v: u32) -> f32 {
    f32::from_bits(v)
}

/// Three-way float comparison as libgcc's: `lt` is what unordered gives.
fn cmp<T: PartialOrd>(x: T, y: T, unordered: i32) -> u32 {
    match x.partial_cmp(&y) {
        Some(std::cmp::Ordering::Less) => -1i32 as u32,
        Some(std::cmp::Ordering::Equal) => 0,
        Some(std::cmp::Ordering::Greater) => 1,
        None => unordered as u32,
    }
}

/// Call the function `name` with 32-bit arguments `a(0)`, `a(1)`, ... (a
/// 64-bit argument takes two, low word first). `None` if `name` is not one
/// of these functions. The second value is an estimate of its cycles.
pub fn call(
    name: &str,
    a: &dyn Fn(usize) -> u32,
    bus: &mut dyn Bus,
) -> Option<Result<(Ret, u64), String>> {
    let d = |n: usize| u64::from(a(n)) | u64::from(a(n + 1)) << 32;
    let f64a = |n: usize| f64::from_bits(d(n));
    let u = |v: u32| Ret::U32(v);
    let w = |v: u64| Ret::U64(v);
    let bit = |b: bool| Ret::U32(u32::from(b));
    let r = match name {
        // 32-bit integers.
        "__udivsi3" | "__umodsi3" | "__divsi3" | "__modsi3" => {
            if a(1) == 0 {
                Ret::DivideByZero
            } else {
                let (x, y) = (a(0), a(1));
                u(match name {
                    "__udivsi3" => x / y,
                    "__umodsi3" => x % y,
                    "__divsi3" => (x as i32).wrapping_div(y as i32) as u32,
                    _ => (x as i32).wrapping_rem(y as i32) as u32,
                })
            }
        }
        "__mulsi3" => u(a(0).wrapping_mul(a(1))),
        "__umulsidi3" => w(u64::from(a(0)) * u64::from(a(1))),
        "__clzsi2" => u(a(0).leading_zeros()),
        "__ctzsi2" => u(a(0).trailing_zeros()),
        "__ffssi2" => u(if a(0) == 0 {
            0
        } else {
            a(0).trailing_zeros() + 1
        }),
        "__popcountsi2" => u(a(0).count_ones()),
        "__paritysi2" => u(a(0).count_ones() & 1),
        "__bswapsi2" => u(a(0).swap_bytes()),
        // 64-bit integers.
        "__muldi3" => w(d(0).wrapping_mul(d(2))),
        "__udivdi3" | "__umoddi3" | "__divdi3" | "__moddi3" => {
            if d(2) == 0 {
                Ret::DivideByZero
            } else {
                let (x, y) = (d(0), d(2));
                w(match name {
                    "__udivdi3" => x / y,
                    "__umoddi3" => x % y,
                    "__divdi3" => (x as i64).wrapping_div(y as i64) as u64,
                    _ => (x as i64).wrapping_rem(y as i64) as u64,
                })
            }
        }
        "__ashldi3" => w(d(0) << (a(2) & 63)),
        "__lshrdi3" => w(d(0) >> (a(2) & 63)),
        "__ashrdi3" => w(((d(0) as i64) >> (a(2) & 63)) as u64),
        "__negdi2" => w(d(0).wrapping_neg()),
        "__cmpdi2" => u(match (d(0) as i64).cmp(&(d(2) as i64)) {
            std::cmp::Ordering::Less => 0,
            std::cmp::Ordering::Equal => 1,
            std::cmp::Ordering::Greater => 2,
        }),
        "__ucmpdi2" => u(match d(0).cmp(&d(2)) {
            std::cmp::Ordering::Less => 0,
            std::cmp::Ordering::Equal => 1,
            std::cmp::Ordering::Greater => 2,
        }),
        "__clzdi2" => u(d(0).leading_zeros()),
        "__ctzdi2" => u(d(0).trailing_zeros()),
        "__ffsdi2" => u(if d(0) == 0 {
            0
        } else {
            d(0).trailing_zeros() + 1
        }),
        "__popcountdi2" => u(d(0).count_ones()),
        "__paritydi2" => u(d(0).count_ones() & 1),
        "__bswapdi2" => w(d(0).swap_bytes()),
        // Single precision.
        "__addsf3" => u((f32_from_bits(a(0)) + f32_from_bits(a(1))).to_bits()),
        "__subsf3" => u((f32_from_bits(a(0)) - f32_from_bits(a(1))).to_bits()),
        "__mulsf3" => u((f32_from_bits(a(0)) * f32_from_bits(a(1))).to_bits()),
        "__divsf3" => u((f32_from_bits(a(0)) / f32_from_bits(a(1))).to_bits()),
        "__negsf2" => u(a(0) ^ 0x8000_0000),
        "__fixsfsi" => u(f32_from_bits(a(0)) as i32 as u32),
        "__fixunssfsi" => u(f32_from_bits(a(0)) as u32),
        "__fixsfdi" => w(f32_from_bits(a(0)) as i64 as u64),
        "__fixunssfdi" => w(f32_from_bits(a(0)) as u64),
        "__floatsisf" => u((a(0) as i32 as f32).to_bits()),
        "__floatunsisf" => u((a(0) as f32).to_bits()),
        "__floatdisf" => u((d(0) as i64 as f32).to_bits()),
        "__floatundisf" => u((d(0) as f32).to_bits()),
        "__eqsf2" | "__nesf2" => u(cmp(f32_from_bits(a(0)), f32_from_bits(a(1)), 1) & 1),
        "__ltsf2" | "__lesf2" => u(cmp(f32_from_bits(a(0)), f32_from_bits(a(1)), 1)),
        "__gtsf2" | "__gesf2" => u(cmp(f32_from_bits(a(0)), f32_from_bits(a(1)), -1)),
        "__unordsf2" => bit(f32_from_bits(a(0)).is_nan() || f32_from_bits(a(1)).is_nan()),
        // Double precision.
        "__adddf3" => w((f64a(0) + f64a(2)).to_bits()),
        "__subdf3" => w((f64a(0) - f64a(2)).to_bits()),
        "__muldf3" => w((f64a(0) * f64a(2)).to_bits()),
        "__divdf3" => w((f64a(0) / f64a(2)).to_bits()),
        "__negdf2" => w(d(0) ^ 1 << 63),
        "__fixdfsi" => u(f64a(0) as i32 as u32),
        "__fixunsdfsi" => u(f64a(0) as u32),
        "__fixdfdi" => w(f64a(0) as i64 as u64),
        "__fixunsdfdi" => w(f64a(0) as u64),
        "__floatsidf" => w(f64::from(a(0) as i32).to_bits()),
        "__floatunsidf" => w(f64::from(a(0)).to_bits()),
        "__floatdidf" => w((d(0) as i64 as f64).to_bits()),
        "__floatundidf" => w((d(0) as f64).to_bits()),
        "__truncdfsf2" => u((f64a(0) as f32).to_bits()),
        "__extendsfdf2" => w(f64::from(f32_from_bits(a(0))).to_bits()),
        "__eqdf2" | "__nedf2" => u(cmp(f64a(0), f64a(2), 1) & 1),
        "__ltdf2" | "__ledf2" => u(cmp(f64a(0), f64a(2), 1)),
        "__gtdf2" | "__gedf2" => u(cmp(f64a(0), f64a(2), -1)),
        "__unorddf2" => bit(f64a(0).is_nan() || f64a(2).is_nan()),
        // ctype and stdlib.
        "abs" => u((a(0) as i32).wrapping_abs() as u32),
        "isalnum" => bit((a(0) as u8).is_ascii_alphanumeric() && a(0) < 128),
        "isalpha" => bit((a(0) as u8).is_ascii_alphabetic() && a(0) < 128),
        "isdigit" => bit((a(0) as u8).is_ascii_digit() && a(0) < 128),
        "isspace" => bit(matches!(a(0), 9..=13 | 32)),
        "isupper" => bit((a(0) as u8).is_ascii_uppercase() && a(0) < 128),
        "islower" => bit((a(0) as u8).is_ascii_lowercase() && a(0) < 128),
        "isxdigit" => bit((a(0) as u8).is_ascii_hexdigit() && a(0) < 128),
        "isprint" => bit((32..127).contains(&a(0))),
        "toupper" => u(if a(0) < 128 {
            u32::from((a(0) as u8).to_ascii_uppercase())
        } else {
            a(0)
        }),
        "tolower" => u(if a(0) < 128 {
            u32::from((a(0) as u8).to_ascii_lowercase())
        } else {
            a(0)
        }),
        _ => return libc(name, a, bus),
    };
    Some(Ok((r, 20)))
}

/// Memory and string functions.
fn libc(
    name: &str,
    arg: &dyn Fn(usize) -> u32,
    bus: &mut dyn Bus,
) -> Option<Result<(Ret, u64), String>> {
    let run = || -> Result<(Ret, u64), String> {
        let (first, second, count) = (arg(0), arg(1), arg(2));
        Ok(match name {
            "memcmp" | "strcmp" | "strncmp" => {
                let (limit, stop_at_nul) = match name {
                    "memcmp" => (count, false),
                    "strcmp" => (u32::MAX, true),
                    _ => (count, true),
                };
                let mut v = 0;
                for k in 0..limit {
                    let (x, y) = (byte(bus, first + k)?, byte(bus, second + k)?);
                    if x != y || (stop_at_nul && x == 0) {
                        v = i32::from(x) - i32::from(y);
                        break;
                    }
                }
                (Ret::U32(v as u32), 20 + u64::from(limit.min(256)))
            }
            "memcpy" | "memmove" => {
                let bytes: Vec<u8> = (0..count)
                    .map(|k| byte(bus, second + k))
                    .collect::<Result<_, _>>()?;
                for (k, b) in bytes.into_iter().enumerate() {
                    set_byte(bus, first + k as u32, b)?;
                }
                (Ret::U32(first), 20 + u64::from(count))
            }
            "memset" => {
                for k in 0..count {
                    set_byte(bus, first + k, second as u8)?;
                }
                (Ret::U32(first), 20 + u64::from(count / 2))
            }
            "bzero" => {
                for k in 0..second {
                    set_byte(bus, first + k, 0)?;
                }
                (Ret::Void, 20 + u64::from(second / 2))
            }
            "memchr" => {
                let mut r = 0;
                for k in 0..count {
                    if byte(bus, first + k)? == second as u8 {
                        r = first + k;
                        break;
                    }
                }
                (Ret::U32(r), 20 + u64::from(count))
            }
            "strlen" => (Ret::U32(c_string(bus, first)?.len() as u32), 20),
            "strnlen" => (
                Ret::U32((c_string(bus, first)?.len() as u32).min(second)),
                20,
            ),
            "strcpy" | "strcat" => {
                let s = c_string(bus, second)?;
                let at = if name == "strcat" {
                    first + c_string(bus, first)?.len() as u32
                } else {
                    first
                };
                for (k, &b) in s.iter().chain([0u8].iter()).enumerate() {
                    set_byte(bus, at + k as u32, b)?;
                }
                (Ret::U32(first), 20 + s.len() as u64)
            }
            "strncpy" => {
                let s = c_string(bus, second)?;
                for k in 0..count {
                    set_byte(bus, first + k, *s.get(k as usize).unwrap_or(&0))?;
                }
                (Ret::U32(first), 20 + u64::from(count))
            }
            "strncat" => {
                let s = c_string(bus, second)?;
                let at = first + c_string(bus, first)?.len() as u32;
                let s = &s[..s.len().min(count as usize)];
                for (k, &b) in s.iter().chain([0u8].iter()).enumerate() {
                    set_byte(bus, at + k as u32, b)?;
                }
                (Ret::U32(first), 20 + s.len() as u64)
            }
            "strchr" | "strrchr" => {
                let s = c_string(bus, first)?;
                let c = second as u8;
                let k = if c == 0 {
                    Some(s.len())
                } else if name == "strchr" {
                    s.iter().position(|&b| b == c)
                } else {
                    s.iter().rposition(|&b| b == c)
                };
                (
                    Ret::U32(k.map_or(0, |k| first + k as u32)),
                    20 + s.len() as u64,
                )
            }
            "strstr" => {
                let (h, nd) = (c_string(bus, first)?, c_string(bus, second)?);
                let r = if nd.is_empty() {
                    first
                } else {
                    h.windows(nd.len())
                        .position(|w| w == nd.as_slice())
                        .map_or(0, |k| first + k as u32)
                };
                (Ret::U32(r), 20 + h.len() as u64)
            }
            "atoi" | "atol" => {
                let s = c_string(bus, first)?;
                let t = String::from_utf8_lossy(&s);
                let t = t.trim_start();
                let end = t
                    .char_indices()
                    .find(|&(k, c)| !(c.is_ascii_digit() || (k == 0 && (c == '-' || c == '+'))))
                    .map_or(t.len(), |(k, _)| k);
                (
                    Ret::U32(t[..end].parse::<i64>().unwrap_or(0) as i32 as u32),
                    20 + s.len() as u64,
                )
            }
            _ => unreachable!(),
        })
    };
    const NAMES: &[&str] = &[
        "memcmp", "strcmp", "strncmp", "memcpy", "memmove", "memset", "bzero", "memchr", "strlen",
        "strnlen", "strcpy", "strcat", "strncpy", "strncat", "strchr", "strrchr", "strstr", "atoi",
        "atol",
    ];
    NAMES.contains(&name).then(run)
}

/// Format a printf string: %d %i %u %x %X %o %c %s %p %%, flags `-` and
/// `0`, a width, and `l` / `ll` / `z` / `h` length modifiers (64-bit with
/// `ll`). `next` gives each 32-bit argument word in turn.
pub fn format(
    bus: &mut dyn Bus,
    fmt: &[u8],
    next: &mut dyn FnMut(&mut dyn Bus) -> Result<u32, String>,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < fmt.len() {
        let c = fmt[i];
        i += 1;
        if c != b'%' {
            out.push(c);
            continue;
        }
        let (mut left, mut zero, mut width) = (false, false, 0usize);
        while i < fmt.len() && matches!(fmt[i], b'-' | b'0' | b'+' | b' ' | b'#') {
            left |= fmt[i] == b'-';
            zero |= fmt[i] == b'0';
            i += 1;
        }
        while i < fmt.len() && fmt[i].is_ascii_digit() {
            width = width * 10 + usize::from(fmt[i] - b'0');
            i += 1;
        }
        let mut longs = 0;
        while i < fmt.len() && matches!(fmt[i], b'l' | b'h' | b'z' | b'j' | b't') {
            longs += usize::from(fmt[i] == b'l');
            i += 1;
        }
        let Some(&conv) = fmt.get(i) else { break };
        i += 1;
        let mut arg = |bus: &mut dyn Bus| -> Result<u64, String> {
            let lo = u64::from(next(bus)?);
            Ok(if longs >= 2 {
                lo | u64::from(next(bus)?) << 32
            } else {
                lo
            })
        };
        let s: Vec<u8> = match conv {
            b'd' | b'i' => {
                let v = arg(bus)?;
                let v = if longs >= 2 {
                    v as i64
                } else {
                    i64::from(v as u32 as i32)
                };
                v.to_string().into_bytes()
            }
            b'u' => arg(bus)?.to_string().into_bytes(),
            b'x' => format!("{:x}", arg(bus)?).into_bytes(),
            b'X' => format!("{:X}", arg(bus)?).into_bytes(),
            b'o' => format!("{:o}", arg(bus)?).into_bytes(),
            b'p' => format!("0x{:08x}", next(bus)?).into_bytes(),
            b'c' => vec![next(bus)? as u8],
            b's' => {
                let p = next(bus)?;
                if p == 0 {
                    b"(null)".to_vec()
                } else {
                    c_string(bus, p)?
                }
            }
            b'%' => vec![b'%'],
            other => vec![b'%', other],
        };
        let pad = width.saturating_sub(s.len());
        if left {
            out.extend(&s);
            out.extend(std::iter::repeat(b' ').take(pad));
        } else if zero && conv != b's' {
            // Zero padding goes after a minus sign.
            let (sign, digits) = if s.first() == Some(&b'-') {
                (&s[..1], &s[1..])
            } else {
                (&s[..0], &s[..])
            };
            out.extend(sign);
            out.extend(std::iter::repeat(b'0').take(pad));
            out.extend(digits);
        } else {
            out.extend(std::iter::repeat(b' ').take(pad));
            out.extend(&s);
        }
    }
    Ok(out)
}
