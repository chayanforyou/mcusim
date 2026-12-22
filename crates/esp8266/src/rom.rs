//! The mask ROM, implemented natively ("HLE"). Espressif's ROM is not
//! redistributable, so it is never loaded: when the core reaches one of the
//! ROM entry points below (addresses from the SDK linker script
//! `eagle.rom.addr.v6.ld`, interface facts only), the host performs the
//! function with the call0 ABI (arguments in a2–a7 then the stack, results
//! in a2/a3, return to a0).
//!
//! Assumed behaviour where the ROM's is not documented: division by zero
//! traps with an illegal-instruction exception (as libgcc's lib1funcs does),
//! float-to-integer conversions saturate, `ets_printf` writes straight into
//! the UART0 FIFO (a handler installed with `ets_install_putc1` is not
//! called) without waiting for FIFO room.

use xtensa::rt::Ret;
use xtensa::{Cause, Cpu};

use crate::chip::{System, Task};

/// ROM address range.
pub(crate) const ROM: std::ops::Range<u32> = 0x4000_0000..0x4001_0000;

/// What the run loop does after a ROM function.
pub(crate) enum Step {
    /// Done: PC is at the return address; the cycles it took.
    Return(u64),
    /// Still busy (a delay): stay at this PC after `n` cycles.
    Stay(u64),
    /// The function raised an exception (PC is at the vector).
    Trap,
}

/// ROM functions by address.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum F {
    /// A runtime-library function done by `xtensa::rt` (by name).
    Rt,
    Printf,
    Putc,
    UartTx,
    UartRx,
    InstallPutc1,
    DelayUs,
    GetCpuFrequency,
    UpdateCpuFrequency,
    IntrLock,
    IntrUnlock,
    IsrAttach,
    IsrMask,
    IsrUnmask,
    GpioInputGet,
    GpioOutputSet,
    Rand,
    Srand,
    SpiRead,
    SpiWrite,
    SpiEraseSector,
    CacheReadEnable,
    CacheReadDisable,
    SetExceptionHandler,
    SetInterruptHandlerArg,
    SetInterruptHandler,
    IntsOn,
    IntsOff,
    SetIntlevel,
    SetMinIntlevel,
    RestoreIntlevel,
    PNone,
    EtsTask,
    EtsPost,
    SetIdleCb,
    WriteChar,
    ResetReason,
    UartDivModify,
    Zero,
    ReadStatus,
    Nothing,
    Roundup2,
    I2cRead,
    I2cReadMask,
    I2cWrite,
    I2cWriteMask,
    PhyRomFuncs,
    Vprintf,
    LldescChain,
}

const TABLE: &[(u32, F, &str)] = &[
    (0x4000_e21c, F::Rt, "__udivsi3"),
    (0x4000_e268, F::Rt, "__umodsi3"),
    (0x4000_dc88, F::Rt, "__divsi3"),
    (0x4000_dcf0, F::Rt, "__umulsidi3"),
    (0x4000_0650, F::Rt, "__muldi3"),
    (0x4000_d310, F::Rt, "__udivdi3"),
    (0x4000_d770, F::Rt, "__umoddi3"),
    (0x4000_ce60, F::Rt, "__divdi3"),
    (0x4000_c180, F::Rt, "__addsf3"),
    (0x4000_c268, F::Rt, "__subsf3"),
    (0x4000_c3dc, F::Rt, "__mulsf3"),
    (0x4000_c4c4, F::Rt, "__fixunssfsi"),
    (0x4000_e2ac, F::Rt, "__floatsisf"),
    (0x4000_e2a4, F::Rt, "__floatunsisf"),
    (0x4000_c538, F::Rt, "__adddf3"),
    (0x4000_c688, F::Rt, "__subdf3"),
    (0x4000_c8f0, F::Rt, "__muldf3"),
    (0x4000_cb94, F::Rt, "__divdf3"),
    (0x4000_ccb8, F::Rt, "__fixdfsi"),
    (0x4000_cd00, F::Rt, "__fixunsdfsi"),
    (0x4000_cd5c, F::Rt, "__truncdfsf2"),
    (0x4000_cdfc, F::Rt, "__extendsfdf2"),
    (0x4000_e2f0, F::Rt, "__floatsidf"),
    (0x4000_e2e8, F::Rt, "__floatunsidf"),
    (0x4000_dea8, F::Rt, "memcmp"),
    (0x4000_df48, F::Rt, "memcpy"),
    (0x4000_18b4, F::Rt, "ets_memcpy"),
    (0x4000_e04c, F::Rt, "memmove"),
    (0x4000_e190, F::Rt, "memset"),
    (0x4000_18a4, F::Rt, "ets_memset"),
    (0x4000_de84, F::Rt, "bzero"),
    (0x4000_2ae8, F::Rt, "ets_bzero"),
    (0x4000_bdc8, F::Rt, "strcmp"),
    (0x4000_bec8, F::Rt, "strcpy"),
    (0x4000_bf4c, F::Rt, "strlen"),
    (0x4000_bfa8, F::Rt, "strncmp"),
    (0x4000_c0a0, F::Rt, "strncpy"),
    (0x4000_e1e0, F::Rt, "strstr"),
    (0x4000_24cc, F::Printf, "ets_printf"),
    (0x4000_2be8, F::Putc, "ets_putc"),
    (0x4000_3b30, F::UartTx, "uart_tx_one_char"),
    (0x4000_3b8c, F::UartRx, "uart_rx_one_char"),
    (0x4000_242c, F::InstallPutc1, "ets_install_putc1"),
    (0x4000_2ecc, F::DelayUs, "ets_delay_us"),
    (0x4000_2f0c, F::GetCpuFrequency, "ets_get_cpu_frequency"),
    (
        0x4000_2f04,
        F::UpdateCpuFrequency,
        "ets_update_cpu_frequency",
    ),
    (0x4000_0f74, F::IntrLock, "ets_intr_lock"),
    (0x4000_0f80, F::IntrUnlock, "ets_intr_unlock"),
    (0x4000_0f88, F::IsrAttach, "ets_isr_attach"),
    (0x4000_0f98, F::IsrMask, "ets_isr_mask"),
    (0x4000_0fa8, F::IsrUnmask, "ets_isr_unmask"),
    (0x4000_4cf0, F::GpioInputGet, "gpio_input_get"),
    (0x4000_4cd0, F::GpioOutputSet, "gpio_output_set"),
    (0x4000_0600, F::Rand, "rand"),
    (0x4000_05f0, F::Srand, "srand"),
    (0x4000_4b1c, F::SpiRead, "SPIRead"),
    (0x4000_4a4c, F::SpiWrite, "SPIWrite"),
    (0x4000_4a00, F::SpiEraseSector, "SPIEraseSector"),
    (0x4000_4678, F::CacheReadEnable, "Cache_Read_Enable"),
    (0x4000_47f0, F::CacheReadDisable, "Cache_Read_Disable"),
    (
        0x4000_0454,
        F::SetExceptionHandler,
        "_xtos_set_exception_handler",
    ),
    (
        0x4000_bd28,
        F::SetInterruptHandlerArg,
        "_xtos_set_interrupt_handler_arg",
    ),
    (
        0x4000_bd70,
        F::SetInterruptHandler,
        "_xtos_set_interrupt_handler",
    ),
    (0x4000_bd84, F::IntsOn, "_xtos_ints_on"),
    (0x4000_bda4, F::IntsOff, "_xtos_ints_off"),
    (0x4000_dbfc, F::SetIntlevel, "_xtos_set_intlevel"),
    (0x4000_dc18, F::SetMinIntlevel, "_xtos_set_min_intlevel"),
    (0x4000_056c, F::RestoreIntlevel, "_xtos_restore_intlevel"),
    (0x4000_dbf8, F::PNone, "_xtos_p_none"),
    (0x4000_0dd0, F::EtsTask, "ets_task"),
    (0x4000_0e24, F::EtsPost, "ets_post"),
    (0x4000_0dc0, F::SetIdleCb, "ets_set_idle_cb"),
    (0x4000_18c4, F::Rt, "ets_memmove"),
    (0x4000_18d4, F::Rt, "ets_memcmp"),
    (0x4000_2a88, F::Rt, "ets_strcpy"),
    (0x4000_2a98, F::Rt, "ets_strncpy"),
    (0x4000_2ab8, F::Rt, "ets_strncmp"),
    (0x4000_2ac8, F::Rt, "ets_strlen"),
    (0x4000_1da0, F::WriteChar, "ets_write_char"),
    (0x4000_1dcc, F::WriteChar, "ets_uart_putc1"),
    (0x4000_25e0, F::ResetReason, "rtc_get_reset_reason"),
    (0x4000_39d8, F::UartDivModify, "uart_div_modify"),
    (0x4000_448c, F::Zero, "Wait_SPI_Idle"),
    (0x4000_43c8, F::ReadStatus, "SPI_read_status"),
    (0x4000_4400, F::Zero, "SPI_write_status"),
    (0x4000_443c, F::Zero, "SPI_write_enable"),
    (0x4000_44c0, F::Zero, "Enable_QMode"),
    (0x4000_2438, F::Nothing, "ets_install_uart_printf"),
    (0x4000_30f0, F::Nothing, "ets_wdt_disable"),
    (0x4000_2fa0, F::Nothing, "ets_wdt_enable"),
    (0x4000_3170, F::Nothing, "ets_wdt_init"),
    (0x4000_4e90, F::Nothing, "gpio_pin_wakeup_enable"),
    (0x4000_4ed4, F::Nothing, "gpio_pin_wakeup_disable"),
    (0x4000_38a4, F::Nothing, "uart_buff_switch"),
    (0x4000_3a14, F::Nothing, "Uart_Init"),
    (0x4000_383c, F::Nothing, "uartAttach"),
    (0x4000_31b4, F::Roundup2, "roundup2"),
    (0x4000_7268, F::I2cRead, "rom_i2c_readReg"),
    (0x4000_729c, F::I2cReadMask, "rom_i2c_readReg_Mask"),
    (0x4000_72d8, F::I2cWrite, "rom_i2c_writeReg"),
    (0x4000_730c, F::I2cWriteMask, "rom_i2c_writeReg_Mask"),
    (0x4000_6b08, F::PhyRomFuncs, "phy_get_romfuncs"),
    (0x4000_1f00, F::Vprintf, "ets_vprintf"),
    (0x4000_4f40, F::LldescChain, "lldesc_build_chain"),
];

/// The PHY (RF) ROM functions the SDK calls through `phy_get_romfuncs`:
/// entry `k` points to a native stub at `PHY_STUB + 4k` (see [`phy_call`]). The
/// table's place in the ROM's data area is assumed free.
const PHY_TABLE: u32 = 0x3fff_d400;
const PHY_ENTRIES: u32 = 128;
const PHY_STUB: u32 = 0x4000_f800;

/// ROM addresses the run loop handles itself (control never simply
/// returns from them).
pub(crate) const L1INT_HANDLER: u32 = 0x4000_048c;
pub(crate) const UNHANDLED_EXCEPTION: u32 = 0x4000_dc44;
pub(crate) const ETS_RUN: u32 = 0x4000_0e04;
const C_WRAPPER: u32 = 0x4000_0598;
const EXC_TABLE: u32 = 0x3fff_c000;
const C_TABLE: u32 = 0x3fff_c100;
const FLASHCHIP: u32 = 0x3fff_c714;

/// The ROM's data as its start-up code leaves it: the xtos exception
/// tables (level-1 interrupts to `_xtos_l1int_handler`, the rest
/// unhandled) and `flashchip`, a pointer to the flash descriptor (a 4 MB
/// W25Q32-class chip; the descriptor's place right after it is assumed).
pub(crate) fn init_data(sys: &mut System) {
    use xtensa::Bus;
    for k in 0..64 {
        let h = if k == 4 {
            L1INT_HANDLER
        } else {
            UNHANDLED_EXCEPTION
        };
        sys.write(EXC_TABLE + 4 * k, 4, h);
        sys.write(C_TABLE + 4 * k, 4, 0x4000_dbf8);
    }
    for k in 0..PHY_ENTRIES {
        sys.write(PHY_TABLE + 4 * k, 4, PHY_STUB + 4 * k);
    }
    sys.write(FLASHCHIP, 4, FLASHCHIP + 4);
    for (k, v) in [
        0x0016_40ef,
        crate::chip::FLASH_SIZE,
        0x1_0000,
        0x1000,
        0x100,
        0xffff,
    ]
    .into_iter()
    .enumerate()
    {
        sys.write(FLASHCHIP + 4 + 4 * k as u32, 4, v);
    }
}

/// PHY table entry `k` (`u32::MAX`: an RF function called directly).
/// Without a radio these return 0, except the analog
/// I2C accessors, identified from the SDK's calls (assumed): reads come
/// back as written, and the PLL-lock bit (block 0x62, register 7, bit 7)
/// reads 1.
fn phy_call(cpu: &mut Cpu, sys: &mut System, k: u32) -> Step {
    if sys.trace {
        let r = |n| cpu.reg(n);
        eprintln!(
            "{:>10} phy[{k}] ({:x}, {:x}, {:x}, {:x}, {:x}) <- {:08x}",
            cpu.cycles,
            r(2),
            r(3),
            r(4),
            r(5),
            r(6),
            r(0)
        );
    }
    let a = |n: usize| cpu.reg(2 + n);
    let v = match k {
        37 => {
            let (block, host, reg, msb, lsb) = (a(0), a(1), a(2), a(3) & 7, a(4) & 7);
            let mut v = u32::from(*sys.rf_regs.get(&(block, host, reg)).unwrap_or(&0));
            if block == 0x62 && reg == 7 {
                v |= 0x80;
            }
            v >> lsb & ((1 << (msb.max(lsb) - lsb + 1)) - 1)
        }
        _ => 0,
    };
    cpu.set_reg(2, v);
    cpu.set_pc(cpu.reg(0));
    Step::Return(20)
}

/// Name of the ROM function at `addr`, if modelled.
pub fn name(addr: u32) -> Option<&'static str> {
    TABLE.iter().find(|e| e.0 == addr).map(|e| e.2)
}

/// Run the ROM function at PC. `limit`: the cycle the run stops at.
pub(crate) fn call(cpu: &mut Cpu, sys: &mut System, limit: u64) -> Result<Step, String> {
    let pc = cpu.pc();
    if pc < 0x4000_0080 {
        // An exception vector with VECBASE still at the ROM: the program
        // installed no handler.
        let (cause, epc, vaddr) = cpu.exception_state();
        return Err(format!(
            "Fatal exception {cause} at 0x{epc:08x} (EXCVADDR 0x{vaddr:08x}): no exception handler"
        ));
    }
    if (PHY_STUB..PHY_STUB + 4 * PHY_ENTRIES).contains(&pc) {
        return Ok(phy_call(cpu, sys, (pc - PHY_STUB) / 4));
    }
    // The RF (PHY) functions of the ROM (0x40006000–0x40008FFF, `rom_*`):
    // without a radio they do nothing and return 0.
    if (0x4000_6000..0x4000_9000).contains(&pc) && !TABLE.iter().any(|e| e.0 == pc) {
        return Ok(phy_call(cpu, sys, u32::MAX));
    }
    let Some(&(_, f, _)) = TABLE.iter().find(|e| e.0 == pc) else {
        return Err(format!(
            "the program called ROM code at 0x{pc:08x}, which is not modelled"
        ));
    };
    if sys.trace {
        let r = |n| cpu.reg(n);
        eprintln!(
            "{:>10} {} ({:x}, {:x}, {:x}, {:x}) <- {:08x}",
            cpu.cycles,
            name(pc).unwrap_or("?"),
            r(2),
            r(3),
            r(4),
            r(5),
            r(0)
        );
    }
    let arg = |n: usize| cpu.reg(2 + n);
    let mut r32: Option<u32> = None;
    let mut cycles = 20;
    if f == F::Rt {
        let fname = name(pc).unwrap_or("");
        let args: Vec<u32> = (0..6).map(arg).collect();
        let base = fname.strip_prefix("ets_").unwrap_or(fname);
        let (ret, n) = xtensa::rt::call(base, &|k| args[k], sys).ok_or("no such function")??;
        match ret {
            Ret::Void => {}
            Ret::U32(v) => cpu.set_reg(2, v),
            Ret::U64(v) => {
                cpu.set_reg(2, v as u32);
                cpu.set_reg(3, (v >> 32) as u32);
            }
            // libgcc's lib1funcs traps with an illegal instruction.
            Ret::DivideByZero => {
                cpu.raise(Cause::IllegalInstruction);
                return Ok(Step::Trap);
            }
        }
        cpu.set_pc(cpu.reg(0));
        return Ok(Step::Return(n));
    }
    match f {
        F::Rt => unreachable!(),
        F::Printf | F::Vprintf => {
            let text = if f == F::Printf {
                printf(cpu, sys)?
            } else {
                vprintf(cpu, sys)?
            };
            cycles += 50 * text.len() as u64;
            r32 = Some(text.len() as u32);
            for b in text {
                sys.uart_putc(0, b);
            }
        }
        F::Putc => sys.uart_putc(0, arg(0) as u8),
        F::UartTx => {
            sys.uart_putc(0, arg(0) as u8);
            r32 = Some(0);
        }
        F::UartRx => {
            r32 = Some(match sys.uart_getc(0) {
                Some(b) => {
                    sys.set_byte(arg(0), b)?;
                    0
                }
                None => 1,
            });
        }
        F::InstallPutc1 => sys.putc1 = arg(0),
        F::DelayUs => {
            let n = u64::from(arg(0)) * u64::from(sys.ticks_per_us);
            return Ok(busy(cpu, sys, limit, n, |_| Ok(())));
        }
        F::GetCpuFrequency => r32 = Some(sys.ticks_per_us),
        F::UpdateCpuFrequency => sys.ticks_per_us = arg(0),
        F::IntrLock => {
            sys.saved_ps = cpu.ps();
            cpu.set_ps(cpu.ps() & !0xf | 3);
        }
        F::IntrUnlock => cpu.set_ps(cpu.ps() & !0xf),
        F::IsrAttach => {
            if let Some(e) = sys.isr.get_mut(arg(0) as usize & 31) {
                *e = (arg(1), arg(2));
            }
        }
        F::IsrMask => cpu.set_intenable(cpu.intenable() & !arg(0)),
        F::IsrUnmask => cpu.set_intenable(cpu.intenable() | arg(0)),
        F::GpioInputGet => r32 = Some(sys.gpio_in()),
        F::GpioOutputSet => sys.gpio_output_set(arg(0), arg(1), arg(2), arg(3)),
        F::Rand => {
            // A linear congruential generator (the ROM's sequence is not known).
            sys.rand_seed = sys
                .rand_seed
                .wrapping_mul(1_103_515_245)
                .wrapping_add(12345);
            r32 = Some(sys.rand_seed >> 1 & 0x7fff_ffff);
        }
        F::Srand => sys.rand_seed = arg(0),
        F::SpiRead => {
            let (off, dst, n) = (arg(0), arg(1), arg(2));
            for k in 0..n {
                let b = sys.flash_byte(off + k).ok_or("SPIRead outside the flash")?;
                sys.set_byte(dst + k, b)?;
            }
            r32 = Some(0);
            cycles += u64::from(n) * 2;
        }
        F::SpiWrite => {
            let (off, src, n) = (arg(0), arg(1), arg(2));
            for k in 0..n {
                let b = sys.byte(src + k)?;
                sys.flash_program(off + k, b);
            }
            r32 = Some(0);
            cycles += u64::from(n) * 20;
        }
        F::SpiEraseSector => {
            // About 45 ms per 4 KB sector (typical of the W25Q32 class of
            // flash chips on ESP8266 modules; assumed).
            let n = 45_000 * u64::from(sys.cpu_mhz());
            let sector = arg(0);
            let step = busy(cpu, sys, limit, n, |sys| {
                sys.flash_erase(sector << 12);
                Ok(())
            });
            if matches!(step, Step::Return(_)) {
                cpu.set_reg(2, 0);
            }
            return Ok(step);
        }
        F::CacheReadEnable | F::CacheReadDisable | F::PNone => {}
        F::SetExceptionHandler => {
            use xtensa::Bus;
            let n = arg(0) & 63;
            let old = sys.word(C_TABLE + 4 * n)?;
            let f = if arg(1) == 0 { 0x4000_dbf8 } else { arg(1) };
            sys.write(C_TABLE + 4 * n, 4, f);
            sys.write(
                EXC_TABLE + 4 * n,
                4,
                if arg(1) == 0 {
                    UNHANDLED_EXCEPTION
                } else {
                    C_WRAPPER
                },
            );
            r32 = Some(old);
        }
        F::SetInterruptHandlerArg | F::SetInterruptHandler => {
            if let Some(e) = sys.isr.get_mut(arg(0) as usize & 31) {
                r32 = Some(e.0);
                *e = (
                    arg(1),
                    if f == F::SetInterruptHandlerArg {
                        arg(2)
                    } else {
                        arg(0)
                    },
                );
            }
        }
        F::IntsOn | F::IntsOff => {
            let old = cpu.intenable();
            cpu.set_intenable(if f == F::IntsOn {
                old | arg(0)
            } else {
                old & !arg(0)
            });
            r32 = Some(old);
        }
        F::SetIntlevel => {
            let old = cpu.ps();
            cpu.set_ps(old & !0xf | arg(0) & 0xf);
            r32 = Some(old);
        }
        F::SetMinIntlevel => {
            let old = cpu.ps();
            cpu.set_ps(old & !0xf | (old & 0xf).max(arg(0) & 0xf));
            r32 = Some(old);
        }
        F::RestoreIntlevel => cpu.set_ps(cpu.ps() & !0xf | arg(0) & 0xf),
        F::EtsTask => {
            if let Some(t) = sys.tasks.get_mut(arg(1) as usize) {
                *t = Some(Task {
                    func: arg(0),
                    queue: arg(2),
                    qlen: arg(3).max(1),
                    head: 0,
                    len: 0,
                });
            }
        }
        F::EtsPost => {
            let (prio, sig, par) = (arg(0) as usize, arg(1), arg(2));
            r32 = Some(1);
            if let Some(Some(t)) = sys.tasks.get(prio).copied() {
                if t.len < t.qlen {
                    use xtensa::Bus;
                    let at = t.queue + 8 * ((t.head + t.len) % t.qlen);
                    sys.write(at, 4, sig);
                    sys.write(at + 4, 4, par);
                    if let Some(Some(t)) = sys.tasks.get_mut(prio) {
                        t.len += 1;
                    }
                    r32 = Some(0);
                }
            }
        }
        F::SetIdleCb => sys.idle = (arg(0) != 0).then_some((arg(0), arg(1))),
        F::WriteChar => sys.uart_putc(0, arg(0) as u8),
        // Power-on reset.
        F::ResetReason => r32 = Some(1),
        F::UartDivModify => {
            use xtensa::Bus;
            let base = if arg(0) == 1 {
                0x6000_0f00
            } else {
                0x6000_0000
            };
            sys.write(base + 0x14, 4, arg(1) & 0xf_ffff);
        }
        F::Zero => r32 = Some(0),
        F::ReadStatus => {
            sys.set_byte(arg(1), 0)?;
            r32 = Some(0);
        }
        F::Nothing => {}
        F::PhyRomFuncs => r32 = Some(PHY_TABLE),
        F::LldescChain => {
            // (descs, descs_len, buf, buf_len, block, owner, &head, &tail):
            // link `buf_len / block` 12-byte DMA descriptors {size, length,
            // flags | owner; buffer; next} (layout of the SDK headers;
            // behaviour assumed).
            use xtensa::Bus;
            let (descs, room, buf, len, blk, owner) =
                (arg(0), arg(1), arg(2), arg(3), arg(4).max(1), arg(5));
            let n = (len / blk).min(room / 12).max(1);
            for k in 0..n {
                let d = descs + 12 * k;
                sys.write(d, 4, (blk & 0xfff) | u32::from(owner != 0) << 31);
                sys.write(d + 4, 4, buf + blk * k);
                sys.write(d + 8, 4, if k + 1 < n { d + 12 } else { 0 });
            }
            let sp = cpu.reg(1);
            let (head, tail) = (sys.word(sp)?, sys.word(sp + 4)?);
            sys.write(head, 4, descs);
            sys.write(tail, 4, descs + 12 * (n - 1));
        }
        F::Roundup2 => {
            r32 = Some(arg(0).wrapping_add(arg(1).wrapping_sub(1)) & !arg(1).wrapping_sub(1))
        }
        // The analog (RF / PLL) registers behind the internal I2C bus read
        // back what was written (their real behaviour is not modelled).
        F::I2cRead | F::I2cReadMask => {
            let v = *sys.rf_regs.get(&(arg(0), arg(1), arg(2))).unwrap_or(&0);
            r32 = Some(if f == F::I2cRead {
                u32::from(v)
            } else {
                let (msb, lsb) = (arg(3) & 7, arg(4) & 7);
                u32::from(v) >> lsb & ((1 << (msb.max(lsb) - lsb + 1)) - 1)
            });
        }
        F::I2cWrite => {
            sys.rf_regs.insert((arg(0), arg(1), arg(2)), arg(3) as u8);
        }
        F::I2cWriteMask => {
            let (msb, lsb) = (arg(3) & 7, arg(4) & 7);
            let m = (((1u32 << (msb.max(lsb) - lsb + 1)) - 1) << lsb) as u8;
            let e = sys.rf_regs.entry((arg(0), arg(1), arg(2))).or_insert(0);
            *e = *e & !m | ((arg(5) << lsb) as u8 & m);
        }
    }
    if let Some(v) = r32 {
        cpu.set_reg(2, v);
    }
    cpu.set_pc(cpu.reg(0));
    Ok(Step::Return(cycles))
}

/// A ROM function that takes `n` cycles while the peripherals run on: the
/// first call does `work` and stays at the PC; later calls wait out the
/// time, then return. An interrupt in between returns to the same PC and
/// the wait carries on. The end belongs to the call (its stack pointer and
/// return address), so a call from an interrupt handler or another task
/// waits its own time.
fn busy(
    cpu: &mut Cpu,
    sys: &mut System,
    limit: u64,
    n: u64,
    work: impl FnOnce(&mut System) -> Result<(), String>,
) -> Step {
    let now = cpu.cycles;
    let key = u64::from(cpu.reg(1)) << 32 | u64::from(cpu.reg(0));
    let k = match sys.delays.iter().position(|d| d.0 == key) {
        Some(k) => k,
        None => {
            if work(sys).is_err() {
                return Step::Trap;
            }
            // A call abandoned for good (its task deleted) leaves an entry:
            // keep only the latest few.
            if sys.delays.len() == 8 {
                sys.delays.remove(0);
            }
            sys.delays.push((key, now + n));
            sys.delays.len() - 1
        }
    };
    let until = sys.delays[k].1;
    if now < until {
        let to = until.min(limit).min(sys.next_event()).max(now + 1);
        return Step::Stay(to - now);
    }
    sys.delays.remove(k);
    cpu.set_pc(cpu.reg(0));
    Step::Return(1)
}

/// Format `ets_printf`'s arguments (`xtensa::rt::format`): they come from
/// a3–a7, then the caller's stack.
fn printf(cpu: &Cpu, sys: &mut System) -> Result<Vec<u8>, String> {
    let fmt = sys.c_string(cpu.reg(2))?;
    let mut k = 0u32;
    xtensa::rt::format(sys, &fmt, &mut |bus| {
        let v = if k < 5 {
            Ok(cpu.reg(3 + k as usize))
        } else {
            word(bus, cpu.reg(1) + 4 * (k - 5))
        };
        k += 1;
        v
    })
}

/// `ets_vprintf(putc, fmt, va_list)`: the va_list comes by value in a4–a6
/// as GCC's Xtensa {stack args − 32, register save area, byte index}. The
/// text goes to UART0 rather than through `putc` (assumed equivalent).
fn vprintf(cpu: &Cpu, sys: &mut System) -> Result<Vec<u8>, String> {
    let fmt = sys.c_string(cpu.reg(3))?;
    let (stk, reg, mut ndx) = (cpu.reg(4), cpu.reg(5), cpu.reg(6));
    xtensa::rt::format(sys, &fmt, &mut |bus| {
        let orig = ndx;
        ndx += 4;
        if ndx > 24 && orig <= 24 {
            ndx = 36;
        }
        word(bus, if ndx <= 24 { reg } else { stk } + ndx - 4)
    })
}

fn word(bus: &mut dyn xtensa::Bus, addr: u32) -> Result<u32, String> {
    bus.read(addr, 4)
        .ok_or_else(|| format!("bad address 0x{addr:08x}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Image;

    const DELAY: u32 = 0x4000_2ecc;
    const ERASE: u32 = 0x4000_4a00;

    fn setup() -> (Cpu, System) {
        (
            Cpu::new(0, 0x4000_0000),
            System::new(&Image::default()).unwrap(),
        )
    }

    /// Enter the ROM function at `pc` with stack `sp`, return address `ra`
    /// and argument `arg`.
    fn enter(cpu: &mut Cpu, pc: u32, sp: u32, ra: u32, arg: u32) {
        cpu.set_pc(pc);
        cpu.set_reg(0, ra);
        cpu.set_reg(1, sp);
        cpu.set_reg(2, arg);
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
        // loop() delays 100 µs (8000 cycles at 80 MHz) ...
        enter(&mut cpu, DELAY, 0x3fff_f000, 0x4010_0000, 100);
        assert!(!run(&mut cpu, &mut sys, Some(2000)));
        // ... an interrupt handler (lower stack) delays 10 µs ...
        enter(&mut cpu, DELAY, 0x3fff_ef00, 0x4010_0100, 10);
        assert!(run(&mut cpu, &mut sys, None));
        assert_eq!(cpu.pc(), 0x4010_0100);
        assert!(
            (2800..=2804).contains(&cpu.cycles),
            "inner ended at {}",
            cpu.cycles
        );
        // ... and returns: the outer wait carries on to its own end.
        enter(&mut cpu, DELAY, 0x3fff_f000, 0x4010_0000, 100);
        assert!(run(&mut cpu, &mut sys, None));
        assert_eq!(cpu.pc(), 0x4010_0000);
        assert!(
            (8000..=8004).contains(&cpu.cycles),
            "outer ended at {}",
            cpu.cycles
        );
    }

    #[test]
    fn an_interrupted_sector_erase_is_done_once() {
        let n = 45_000 * 80;
        let (mut cpu, mut sys) = setup();
        enter(&mut cpu, ERASE, 0x3fff_f000, 0x4010_0000, 1);
        assert!(!run(&mut cpu, &mut sys, Some(1000)));
        // The interrupt programs a byte of the erased sector, then delays.
        sys.flash_program(0x1000, 0x12);
        enter(&mut cpu, DELAY, 0x3fff_ef00, 0x4010_0100, 10);
        assert!(run(&mut cpu, &mut sys, None));
        enter(&mut cpu, ERASE, 0x3fff_f000, 0x4010_0000, 1);
        assert!(run(&mut cpu, &mut sys, None));
        assert_eq!(sys.flash_byte(0x1000), Some(0x12), "erased twice");
        assert!(cpu.cycles <= n + 4, "erase took {}", cpu.cycles);
    }

    #[test]
    fn interleaved_delays_keep_their_own_deadlines() {
        let (mut cpu, mut sys) = setup();
        // Caller A starts 100 µs, is switched out; B runs 10 µs.
        enter(&mut cpu, DELAY, 0x3fff_f000, 0x4010_0000, 100);
        assert!(!run(&mut cpu, &mut sys, Some(100)));
        enter(&mut cpu, DELAY, 0x3fff_e000, 0x4010_0200, 10);
        assert!(run(&mut cpu, &mut sys, None));
        assert!(
            (900..=904).contains(&cpu.cycles),
            "B ended at {}",
            cpu.cycles
        );
        enter(&mut cpu, DELAY, 0x3fff_f000, 0x4010_0000, 100);
        assert!(run(&mut cpu, &mut sys, None));
        assert!(
            (8000..=8004).contains(&cpu.cycles),
            "A ended at {}",
            cpu.cycles
        );
    }
}
