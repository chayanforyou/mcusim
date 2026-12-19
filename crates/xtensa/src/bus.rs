//! Memory and peripherals as the core sees them.

/// Memory and peripherals behind the core. Sizes are 1, 2 or 4 bytes, and
/// accesses are aligned: the core raises an alignment exception first, or
/// splits an unaligned access into bytes (`Config::unaligned`).
pub trait Bus {
    /// Read `size` bytes at `addr`; `None` is a bus error.
    fn read(&mut self, addr: u32, size: u32) -> Option<u32>;
    /// Write the low `size` bytes of `value` at `addr`; `None` is a bus error.
    fn write(&mut self, addr: u32, size: u32, value: u32) -> Option<()>;
    /// Fetch the instruction byte at `addr`; `None` is a bus error.
    fn fetch(&mut self, addr: u32) -> Option<u8>;
    /// The (up to) three instruction bytes at `addr`, little-endian, and
    /// how many of them, from the first, can be fetched. Override it to
    /// decode the address once rather than for each byte.
    fn fetch_insn(&mut self, addr: u32) -> (u32, u32) {
        let mut v = 0;
        for k in 0..3 {
            match self.fetch(addr.wrapping_add(k)) {
                Some(b) => v |= u32::from(b) << (8 * k),
                None => return (v, k),
            }
        }
        (v, 3)
    }
    /// Peripheral interrupt lines: bit `n` sets INTERRUPT bit `n` (level).
    fn irq_lines(&self) -> u32;
    /// Edge-triggered interrupts raised since the last call: the core
    /// latches them in INTERRUPT until INTCLEAR clears them.
    fn take_edges(&mut self) -> u32 {
        0
    }
}
