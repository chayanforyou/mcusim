; RD1 = !RB0 (RB0 digital input), polled.
    .global __reset
    .text
__reset:
    setm.w 0x2a8
    bclr.b 0x2d2, #1
loop:
    btsc.b 0x2c8, #0
    bclr.b 0x2d6, #1
    btss.b 0x2c8, #0
    bset.b 0x2d6, #1
    bra loop
