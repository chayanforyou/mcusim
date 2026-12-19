//! Core configurations: the options, interrupt levels and vector offsets
//! of the ESP8266's LX106 and the ESP32's LX6 (values from each chip's
//! `xtensa/config/core-isa.h`).

/// A processor configuration.
#[derive(Debug)]
pub struct Config {
    /// Windowed registers (64 physical), CALL4/8/12, ENTRY, RETW.
    pub windowed: bool,
    /// The LX6 extras: MULUH/MULSH, QUOS/QUOU/REMS/REMU, booleans, the
    /// single-precision FPU (coprocessor 0) and MAC16.
    pub lx6: bool,
    /// Unaligned loads and stores work in hardware (`XCHAL_UNALIGNED_*_HW`)
    /// instead of raising LoadStoreAlignment; L32AI, S32RI and S32C1I
    /// still must be aligned.
    pub unaligned: bool,
    /// The interrupt level PS.EXCM masks.
    pub excm_level: u32,
    /// Level of each interrupt.
    pub int_level: [u8; 32],
    /// The non-maskable interrupt.
    pub nmi: u32,
    /// Interrupts of the CCOMPARE0..2 timers (0: none).
    pub timers: [u32; 3],
    /// Software interrupts (INTSET).
    pub soft: u32,
    /// Kernel exception vector offset from VECBASE.
    pub kernel: u32,
    /// User exception vector offset.
    pub user: u32,
    /// Double exception vector offset.
    pub double: u32,
    /// Vector offsets of interrupt levels 2..=7 (index = level).
    pub level: [u32; 8],
    /// Window overflow (4, 8, 12) and underflow (4, 8, 12) vector offsets.
    pub window: [u32; 6],
    /// PRID.
    pub prid: u32,
}

impl Config {
    /// Bit mask of the CCOMPARE timer interrupts.
    pub(crate) fn timer_mask(&self) -> u32 {
        self.timers.iter().fold(0, |m, &b| m | b)
    }
}

/// The ESP8266 (LX106): call0 ABI, level-1 interrupts and the NMI at
/// level 3, one timer.
pub static LX106: Config = Config {
    windowed: false,
    lx6: false,
    unaligned: false,
    excm_level: 1,
    int_level: {
        let mut l = [1; 32];
        l[14] = 3;
        l
    },
    nmi: 1 << 14,
    timers: [1 << 6, 0, 0],
    soft: 1 << 7,
    kernel: 0x30,
    user: 0x50,
    double: 0x70,
    level: [0, 0, 0x10, 0x20, 0, 0, 0, 0],
    window: [0; 6],
    prid: 0,
};

/// The ESP32 (LX6): windowed registers, FPU, MAC16, six interrupt levels
/// plus the NMI (level 7), three timers. PRID 0xCDCD (PRO CPU).
pub static ESP32: Config = esp32(0xcdcd);

/// The ESP32's APP CPU (PRID 0xABAB).
pub static ESP32_APP: Config = esp32(0xabab);

const fn esp32(prid: u32) -> Config {
    Config {
        windowed: true,
        lx6: true,
        unaligned: true,
        excm_level: 3,
        int_level: [
            1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 3, 1, 1, 7, 3, 5, 1, 1, 2, 2, 2, 3, 3, 4, 4, 5, 3, 4,
            3, 4, 5,
        ],
        nmi: 1 << 14,
        timers: [1 << 6, 1 << 15, 1 << 16],
        soft: 1 << 7 | 1 << 29,
        kernel: 0x300,
        user: 0x340,
        double: 0x3c0,
        level: [0, 0, 0x180, 0x1c0, 0x200, 0x240, 0x280, 0x2c0],
        window: [0x00, 0x80, 0x100, 0x40, 0xc0, 0x140],
        prid,
    }
}
