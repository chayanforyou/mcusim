//! The mask ROM, implemented natively ("HLE"): Espressif's ROM is not
//! redistributable and is never loaded. When the core reaches a ROM entry
//! point (addresses in [`crate::rom_addr`]), the host performs the function
//! with the windowed ABI: the caller's CALLn left PS.CALLINC = n, its
//! arguments are in a(4n+2)… (then its stack), the result goes to a(4n+2)
//! (and a(4n+3)), and control returns to the address in a(4n).
//!
//! Assumed where the ROM's behaviour is not documented: `ets_printf` writes
//! straight into the UART0 FIFO without waiting for room (a handler
//! installed with `ets_install_putc1` is not called); `uart_tx_flush` and
//! `uart_tx_wait_idle` wait for the UART to finish sending; integer
//! division by zero raises IntegerDivideByZero (cause 6); `ets_isr_attach`
//! handlers are not dispatched (programs install their own vectors); the
//! cache functions do nothing; SPI flash functions act on the flash at
//! once (with assumed busy times); MD5 follows RFC 1321 on the ROM's
//! context layout; `ets_get_cpu_frequency`, `ets_update_cpu_frequency` and
//! `ets_delay_us` use the calling CPU's `g_ticks_per_us_pro` / `_app` in
//! RAM (which ESP-IDF also writes directly). A jump into the ROM that is not a function entry, or a
//! function not listed here, halts the chip with its name.

use xtensa::rt::{self, Ret};
use xtensa::{Bus, Cause, Cpu};

use crate::chip::{mmu_entry, System, G_ROM_FLASHCHIP, SOURCES};
use crate::gpio::{MUX, PINS};
use crate::md5;
use crate::rom_addr::ROM_FUNCS;

/// ROM address range.
pub(crate) const ROM: std::ops::Range<u32> = 0x4000_0000..0x4007_0000;

/// What the run loop does after a ROM function.
pub(crate) enum Step {
    /// Done: PC is at the return address; the cycles it took.
    Return(u64),
    /// Still busy (a delay): stay at this PC for `n` cycles.
    Stay(u64),
    /// The function raised an exception (PC is at the vector).
    Trap,
}

/// The name of the ROM function at `addr`.
pub fn name(addr: u32) -> Option<&'static str> {
    ROM_FUNCS
        .binary_search_by_key(&addr, |e| e.0)
        .ok()
        .map(|k| ROM_FUNCS[k].1)
}

fn word(bus: &mut dyn Bus, addr: u32) -> Result<u32, String> {
    bus.read(addr, 4)
        .ok_or_else(|| format!("bad address 0x{addr:08x}"))
}

/// The caller's argument registers, from PS.CALLINC.
struct Args {
    /// Register of the first argument (4n + 2).
    base: usize,
}

impl Args {
    fn new(cpu: &Cpu) -> Self {
        let n = (cpu.ps() >> 16 & 3) as usize;
        Self { base: 4 * n + 2 }
    }

    /// Argument `k` (from 6 on, on the caller's stack).
    fn get(&self, cpu: &Cpu, bus: &mut dyn Bus, k: usize) -> Result<u32, String> {
        if k < 6 {
            Ok(cpu.window_reg(self.base + k))
        } else {
            word(bus, cpu.reg(1) + 4 * (k as u32 - 6))
        }
    }

    /// Return to the caller with `ret`.
    fn ret(&self, cpu: &mut Cpu, ret: Ret) {
        match ret {
            Ret::U32(v) => cpu.set_reg(self.base, v),
            Ret::U64(v) => {
                cpu.set_reg(self.base, v as u32);
                cpu.set_reg(self.base + 1, (v >> 32) as u32);
            }
            Ret::Void | Ret::DivideByZero => {}
        }
        let link = cpu.reg(self.base - 2);
        let to = if self.base == 2 {
            link
        } else {
            cpu.pc() & 0xc000_0000 | link & 0x3fff_ffff
        };
        cpu.set_pc(to);
    }
}

/// Run the ROM function at PC. `limit`: the cycle the run stops at.
pub(crate) fn call(cpu: &mut Cpu, sys: &mut System, limit: u64) -> Result<Step, String> {
    let pc = cpu.pc();
    if pc < 0x4000_0400 {
        // A vector with VECBASE still at the ROM: the program installed no
        // handler.
        let (cause, epc, vaddr) = cpu.exception_state();
        return Err(format!(
            "Guru: exception or interrupt with no handler (vector 0x{pc:08x}; cause {cause} at 0x{epc:08x}, EXCVADDR 0x{vaddr:08x})"
        ));
    }
    let Some(full) = name(pc) else {
        return Err(format!(
            "the program jumped into the ROM at 0x{pc:08x}, not a function entry"
        ));
    };
    // The linker scripts name some functions `rom_…` or `…_rom`.
    let fname = full.strip_suffix("_rom").unwrap_or(full);
    let fname = fname.strip_prefix("rom_").unwrap_or(fname);
    let fname = fname.strip_prefix("esp_rom_").unwrap_or(fname);
    let args = Args::new(cpu);
    let mut a = [0u32; 8];
    for (k, v) in a.iter_mut().enumerate() {
        *v = args.get(cpu, sys, k).unwrap_or(0);
    }
    if sys.trace {
        eprintln!(
            "{:>10} cpu{} {fname} ({:x}, {:x}, {:x}, {:x}) from {:08x}",
            cpu.cycles,
            sys.active_core,
            a[0],
            a[1],
            a[2],
            a[3],
            cpu.reg(args.base - 2) & 0x3fff_ffff | 0x4000_0000
        );
    }
    if let Some(r) = rt::call(fname, &|k| a[k], sys) {
        let (ret, cycles) = r?;
        if ret == Ret::DivideByZero {
            cpu.raise(Cause::IntegerDivideByZero);
            return Ok(Step::Trap);
        }
        args.ret(cpu, ret);
        return Ok(Step::Return(cycles));
    }
    let mut cycles = 20;
    let ret = match fname {
        "ets_printf" => {
            let fmt = rt::c_string(sys, a[0])?;
            let mut k = 1;
            let text = rt::format(sys, &fmt, &mut |bus| {
                k += 1;
                args.get(cpu, bus, k - 1)
            })?;
            cycles += 50 * text.len() as u64;
            for &b in &text {
                sys.uart_putc(0, b);
            }
            Ret::U32(text.len() as u32)
        }
        "ets_write_char_uart" => {
            sys.uart_putc(0, a[0] as u8);
            Ret::Void
        }
        "uart_tx_one_char" => {
            sys.uart_putc(0, a[0] as u8);
            Ret::U32(0)
        }
        "uart_rx_one_char" => match sys.uart_getc(0) {
            Some(b) => {
                sys.write(a[0], 1, u32::from(b))
                    .ok_or("uart_rx_one_char: bad address")?;
                Ret::U32(0)
            }
            None => Ret::U32(1),
        },
        "uart_div_modify" => {
            // (uart, divisor × 16): integer part and 4-bit fraction.
            let base = [0x3ff4_0000, 0x3ff5_0000, 0x3ff6_e000][a[0].min(2) as usize];
            sys.write(base + 0x14, 4, a[1] >> 4 & 0xf_ffff | (a[1] & 15) << 20);
            Ret::Void
        }
        "uart_tx_flush" | "uart_tx_wait_idle" => {
            // Wait until the UART has sent everything (polled each 100
            // cycles).
            let n = (a[0] as usize).min(2);
            if !sys.uarts[n].tx_idle() {
                let to = limit.min(sys.next).min(cpu.cycles + 100).max(cpu.cycles + 1);
                return Ok(Step::Stay(to - cpu.cycles));
            }
            Ret::Void
        }
        "ets_delay_us" => {
            let n = u64::from(a[0]) * u64::from(sys.ticks_per_us());
            return Ok(delay(cpu, sys, limit, n, &args));
        }
        "ets_get_cpu_frequency" => Ret::U32(sys.ticks_per_us()),
        "ets_update_cpu_frequency" => {
            sys.set_ticks_per_us(a[0]);
            Ret::Void
        }
        "intr_matrix_set" => {
            // (cpu, source, CPU interrupt): PRO map at 0x3FF00104, APP map
            // at 0x3FF00218.
            if a[0] < 2 && (a[1] as usize) < SOURCES {
                let map = [0x3ff0_0104, 0x3ff0_0218][a[0] as usize];
                sys.write(map + 4 * a[1], 4, a[2]);
            }
            Ret::Void
        }
        "ets_intr_lock" => {
            sys.saved_ps[sys.active_core] = cpu.ps();
            cpu.set_ps(cpu.ps() & !15 | 3);
            Ret::Void
        }
        "ets_intr_unlock" => {
            cpu.set_ps(cpu.ps() & !15 | sys.saved_ps[sys.active_core] & 15);
            Ret::Void
        }
        "_xtos_set_intlevel" | "_xtos_set_min_intlevel" => {
            let old = cpu.ps();
            let level = if fname == "_xtos_set_intlevel" {
                a[0] & 15
            } else {
                (old & 15).max(a[0] & 15)
            };
            cpu.set_ps(old & !15 | level);
            Ret::U32(old)
        }
        "_xtos_restore_intlevel" => {
            cpu.set_ps(cpu.ps() & !15 | a[0] & 15);
            Ret::Void
        }
        "_xtos_ints_on" | "_xtos_ints_off" => {
            let old = cpu.intenable();
            cpu.set_intenable(if fname == "_xtos_ints_on" {
                old | a[0]
            } else {
                old & !a[0]
            });
            Ret::U32(old)
        }
        "ets_isr_mask" => {
            cpu.set_intenable(cpu.intenable() & !a[0]);
            Ret::Void
        }
        "ets_isr_unmask" => {
            cpu.set_intenable(cpu.intenable() | a[0]);
            Ret::Void
        }
        "xthal_set_intclear" => {
            cpu.intclear(a[0]);
            Ret::Void
        }
        "xthal_get_ccount" => Ret::U32(cpu.ccount()),
        // Power-on reset; no wake-up cause.
        "rtc_get_reset_reason" => Ret::U32(1),
        "rtc_get_wakeup_cause" => Ret::U32(0),
        // Default flash pins.
        "ets_efuse_get_spiconfig" => Ret::U32(0),
        "crc32_le" => {
            // Reflected CRC-32 (0xEDB88320) with the value inverted on the way
            // in and out, so that crc32_le(0, …) is the usual CRC-32.
            let mut c = !a[0];
            for k in 0..a[2] {
                c ^= rt::byte(sys, a[1] + k)? as u32;
                for _ in 0..8 {
                    c = if c & 1 != 0 { c >> 1 ^ 0xedb8_8320 } else { c >> 1 };
                }
            }
            cycles += 10 * u64::from(a[2]);
            Ret::U32(!c)
        }
        "ets_set_appcpu_boot_addr" => {
            sys.app_boot = a[0];
            Ret::Void
        }
        // Internal analog I2C (block, host, reg, …): values are kept and
        // read back, and change nothing.
        "_regi2c_impl_read" | "_regi2c_impl_read_mask" => {
            let v = sys.regi2c.get(&(a[0] << 8 | a[2])).copied().unwrap_or(0);
            Ret::U32(if fname == "_regi2c_impl_read" {
                v
            } else {
                (v >> a[4]) & ((2 << (a[3] - a[4])) - 1)
            })
        }
        "_regi2c_impl_write" | "_regi2c_impl_write_mask" => {
            let key = a[0] << 8 | a[2];
            let v = if fname == "_regi2c_impl_write" {
                a[3] & 0xff
            } else {
                let mask = ((2u32 << (a[3] - a[4])) - 1) << a[4];
                let old = sys.regi2c.get(&key).copied().unwrap_or(0);
                old & !mask | (a[5] << a[4]) & mask
            };
            sys.regi2c.insert(key, v);
            Ret::Void
        }
        // GPIO matrix and IO_MUX helpers.
        "gpio_matrix_in" => {
            // (gpio, signal, invert): route the pin (0x30: low, 0x38: high).
            if a[1] < 256 {
                sys.write(0x3ff4_4130 + 4 * a[1], 4, a[0] & 0x3f | (a[2] & 1) << 6 | 1 << 7);
            }
            Ret::Void
        }
        "gpio_matrix_out" => {
            // (gpio, signal, invert output, invert enable).
            if (a[0] as usize) < PINS {
                let v = a[1] & 0x1ff | (a[2] & 1) << 9 | (a[3] & 1) << 11;
                sys.write(0x3ff4_4530 + 4 * a[0], 4, v);
            }
            Ret::Void
        }
        "gpio_pad_select_gpio" | "gpio_pad_pullup" | "gpio_pad_pulldown" | "gpio_pad_unhold"
        | "gpio_pad_hold" | "gpio_pad_set_drv" | "gpio_pad_input_enable" => {
            if let Some(&off) = MUX.get(a[0] as usize).filter(|&&o| o != 0) {
                let at = 0x3ff4_9000 + off;
                let v = sys.read(at, 4).unwrap_or(0);
                let v = match fname {
                    "gpio_pad_select_gpio" => v & !(7 << 12) | 2 << 12,
                    "gpio_pad_pullup" => v & !(1 << 7) | 1 << 8,
                    "gpio_pad_pulldown" => v & !(1 << 8) | 1 << 7,
                    "gpio_pad_set_drv" => v & !(3 << 10) | (a[1] & 3) << 10,
                    "gpio_pad_input_enable" => v | 1 << 9,
                    _ => v,
                };
                sys.write(at, 4, v);
            }
            Ret::Void
        }
        // SPI flash (esp_rom_spiflash.h): 0 is ESP_ROM_SPIFLASH_RESULT_OK.
        // Timings: 2 cycles a byte to read, 20 to write; erases 45 ms a
        // 4 KB sector, 150 ms a 64 KB block (typical NOR flash; assumed).
        "spiflash_read" => {
            let (off, dst, n) = (a[0], a[1], a[2]);
            for k in 0..n {
                let b = sys.flash_at(off + k).ok_or("spiflash_read outside the flash")?;
                rt::set_byte(sys, dst + k, b)?;
            }
            cycles += 2 * u64::from(n);
            Ret::U32(0)
        }
        "spiflash_write" => {
            let (off, src, n) = (a[0], a[1], a[2]);
            for k in 0..n {
                let b = rt::byte(sys, src + k)?;
                sys.flash_program(off + k, b);
            }
            cycles += 20 * u64::from(n);
            Ret::U32(0)
        }
        "spiflash_erase_sector" | "spiflash_erase_block" => {
            let (size, us) = if fname == "spiflash_erase_sector" {
                (0x1000, 45_000)
            } else {
                (0x1_0000, 150_000)
            };
            sys.flash_erase(a[0] * size, size);
            cycles += us * u64::from(sys.ticks_per_us());
            Ret::U32(0)
        }
        "spiflash_read_status" => {
            // (chip, *status): idle, not write-enabled.
            sys.write(a[1], 4, 0);
            Ret::U32(0)
        }
        "spiflash_config_param" => {
            // (id, size, block, sector, page, status mask) → g_rom_flashchip.
            for (k, &v) in a.iter().take(6).enumerate() {
                sys.write(G_ROM_FLASHCHIP + 4 * k as u32, 4, v);
            }
            Ret::U32(0)
        }
        "spiflash_config_clk" | "spiflash_config_readmode"
        | "spiflash_unlock" | "spiflash_lock" | "spiflash_wait_idle" | "spiflash_attach"
        | "spiflash_select_qio_pins" | "spiflash_select_padsfunc" => Ret::U32(0),
        "MD5Init" => {
            md5::init(sys, a[0])?;
            Ret::Void
        }
        "MD5Update" => {
            md5::add(sys, a[0], a[1], a[2])?;
            cycles += 10 * u64::from(a[2]);
            Ret::Void
        }
        "MD5Final" => {
            md5::finish(sys, a[0], a[1])?;
            Ret::Void
        }
        // The cache is not modelled: enabling, disabling and flushing it
        // change nothing.
        "Cache_Read_Disable" | "Cache_Read_Enable" | "Cache_Flush" => Ret::Void,
        "mmu_init" => {
            if a[0] == 0 {
                for e in 0..256 {
                    sys.write(0x3ff1_0000 + 4 * e, 4, 0x100);
                }
            }
            Ret::Void
        }
        "cache_flash_mmu_set" => {
            // (cpu, pid, vaddr, paddr, page KB, pages): 0, or 1 / 2 / 3 / 4
            // for a bad cpu, page size, alignment or range.
            let (cpu_no, vaddr, paddr, kb, n) = (a[0], a[2], a[3], a[4], a[5]);
            Ret::U32(if cpu_no > 1 {
                1
            } else if kb != 64 {
                2
            } else if vaddr & 0xffff != 0 || paddr & 0xffff != 0 {
                3
            } else if (0..n).any(|k| mmu_entry(vaddr + k * 0x1_0000).is_none()) {
                4
            } else {
                if cpu_no == 0 {
                    for k in 0..n {
                        let e = mmu_entry(vaddr + k * 0x1_0000).unwrap_or(0) as u32;
                        sys.write(0x3ff1_0000 + 4 * e, 4, (paddr >> 16) + k);
                    }
                }
                0
            })
        }
        "software_reset" => return Err("the program reset the chip (software_reset)".into()),
        "ets_isr_attach"
        | "ets_install_putc1"
        | "ets_install_putc2"
        | "ets_install_uart_printf"
        // Console output always goes to UART0.
        | "uart_tx_switch"
        | "uart_buff_switch" => Ret::Void,
        "software_reset_cpu" => {
            return Err(format!("the program reset CPU {} (software_reset_cpu)", a[0]))
        }
        _ => {
            return Err(format!(
                "the ROM function {full} (0x{pc:08x}) is not modelled"
            ))
        }
    };
    args.ret(cpu, ret);
    Ok(Step::Return(cycles))
}

/// `ets_delay_us`: `n` cycles while the peripherals run on. The first call
/// sets the end and stays at the PC; later calls wait out the time, then
/// return. An interrupt in between returns to the same PC and the wait
/// carries on. The end belongs to the call (its stack pointer and return
/// address), so a call from an interrupt handler or another task on the
/// same CPU waits its own time.
fn delay(cpu: &mut Cpu, sys: &mut System, limit: u64, n: u64, args: &Args) -> Step {
    let now = cpu.cycles;
    let key = u64::from(cpu.reg(1)) << 32 | u64::from(cpu.reg(args.base - 2));
    let delays = &mut sys.delays[sys.active_core];
    let k = delays.iter().position(|d| d.0 == key).unwrap_or_else(|| {
        // A call abandoned for good (its task deleted) leaves an entry:
        // keep only the latest few.
        if delays.len() == 8 {
            delays.remove(0);
        }
        delays.push((key, now + n));
        delays.len() - 1
    });
    let until = delays[k].1;
    if now < until {
        let to = until.min(limit).min(sys.next).max(now + 1);
        return Step::Stay(to - now);
    }
    delays.remove(k);
    args.ret(cpu, Ret::Void);
    Step::Return(1)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::image::Image;
    use xtensa::ESP32;

    fn setup() -> (Cpu, System) {
        let image = Image {
            ram: Vec::new(),
            flash: Vec::new(),
            pages: Vec::new(),
            entry: 0x4008_0000,
        };
        let mut sys = System::new(&image).unwrap();
        sys.set_ticks_per_us(80);
        (Cpu::with_config(&ESP32, 0, 0x4000_0000), sys)
    }

    /// `ets_delay_us(us)` called with CALL8 from stack `sp`, returning to
    /// `ra`.
    fn enter(cpu: &mut Cpu, sp: u32, ra: u32, us: u32) {
        cpu.set_ps(0x20 | 2 << 16);
        cpu.set_pc(0x4000_8534);
        cpu.set_reg(1, sp);
        cpu.set_reg(8, 2 << 30 | ra & 0x3fff_ffff);
        cpu.set_reg(10, us);
    }

    /// Run the call at PC for up to `cycles` (to its return if `None`);
    /// true once it has returned.
    fn run(cpu: &mut Cpu, sys: &mut System, cycles: Option<u64>) -> bool {
        let end = cycles.map_or(u64::MAX, |c| cpu.cycles + c);
        while cpu.cycles < end {
            match call(cpu, sys, end).unwrap() {
                Step::Return(c) => {
                    cpu.stall(c);
                    return true;
                }
                Step::Stay(n) => cpu.stall(n),
                Step::Trap => panic!("trap"),
            }
        }
        false
    }

    #[test]
    fn a_delay_in_an_interrupt_does_not_take_the_outer_deadline() {
        let (mut cpu, mut sys) = setup();
        // A task delays 100 µs (8000 cycles at 80 MHz) ...
        enter(&mut cpu, 0x3ffb_1000, 0x400d_0000, 100);
        assert!(!run(&mut cpu, &mut sys, Some(2000)));
        // ... an interrupt handler (another stack) delays 10 µs ...
        enter(&mut cpu, 0x3ffb_0f00, 0x400d_0100, 10);
        assert!(run(&mut cpu, &mut sys, None));
        assert_eq!(cpu.pc(), 0x400d_0100);
        assert!(
            (2800..=2804).contains(&cpu.cycles),
            "inner ended at {}",
            cpu.cycles
        );
        // ... and returns: the outer wait carries on to its own end.
        enter(&mut cpu, 0x3ffb_1000, 0x400d_0000, 100);
        assert!(run(&mut cpu, &mut sys, None));
        assert_eq!(cpu.pc(), 0x400d_0000);
        assert!(
            (8000..=8004).contains(&cpu.cycles),
            "outer ended at {}",
            cpu.cycles
        );
    }

    #[test]
    fn interleaved_tasks_keep_their_own_deadlines() {
        let (mut cpu, mut sys) = setup();
        // Task A starts 100 µs and is switched out; task B runs 10 µs.
        enter(&mut cpu, 0x3ffb_1000, 0x400d_0000, 100);
        assert!(!run(&mut cpu, &mut sys, Some(100)));
        enter(&mut cpu, 0x3ffb_4000, 0x400d_0000, 10);
        assert!(run(&mut cpu, &mut sys, None));
        assert!(
            (900..=904).contains(&cpu.cycles),
            "B ended at {}",
            cpu.cycles
        );
        enter(&mut cpu, 0x3ffb_1000, 0x400d_0000, 100);
        assert!(run(&mut cpu, &mut sys, None));
        assert!(
            (8000..=8004).contains(&cpu.cycles),
            "A ended at {}",
            cpu.cycles
        );
    }
}
