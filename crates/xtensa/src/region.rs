//! Region protection (ESP32: XCHAL_HAVE_XLT_CACHEATTR): eight 512 MB
//! regions with an access attribute each, for instructions (ITLB) and data
//! (DTLB). The attributes are kept and read back; accesses are not checked
//! against them, and caching is not modelled.

use crate::cpu::Cpu;

impl Cpu {
    /// RITLB0/1, IITLB, PITLB, WITLB, and the DTLB forms (`r`: 3–7 ITLB,
    /// 11–15 DTLB).
    pub(crate) fn region(&mut self, r: usize, s: usize, t: usize) {
        let vaddr = self.a[s];
        let k = (vaddr >> 29) as usize + if r >= 8 { 8 } else { 0 };
        let page = vaddr & 0xe000_0000;
        match r & 7 {
            // RxTLB0: the region's virtual page; PxTLB: a hit in it.
            3 => self.a[t] = page,
            5 => self.a[t] = page | 1,
            6 => self.region[k] = self.a[t] & 15,
            7 => self.a[t] = self.region[k],
            // IxTLB: nothing to invalidate.
            _ => {}
        }
    }
}
