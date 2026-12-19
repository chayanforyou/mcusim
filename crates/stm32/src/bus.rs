//! The system bus as the core sees it: memories and peripherals outside the
//! core's own System Control Space.

/// Memory and peripherals behind the core. Sizes are 1, 2 or 4 bytes and
/// addresses are aligned to the size (the core splits unaligned accesses).
pub trait Bus {
    /// Read `size` bytes at `addr`; `None` is a bus error.
    fn read(&mut self, addr: u32, size: u32) -> Option<u32>;
    /// Write the low `size` bytes of `value` at `addr`; `None` is a bus error.
    fn write(&mut self, addr: u32, size: u32, value: u32) -> Option<()>;
    /// Fetch the instruction halfword at `addr` (even); `None` is a bus error.
    fn fetch(&mut self, addr: u32) -> Option<u16>;
    /// Interrupt request lines, bit `n` = IRQ `n` (level: high while the
    /// peripheral's flag is set and enabled).
    fn irq_lines(&self) -> u128;
}
