/* Start-up of the ESP32 example programs: the window overflow and underflow
   vectors that the windowed calling convention needs (a frame's a0-a3 are
   saved below its callee's stack pointer, a4-a11 at the top of its own
   frame), and _start, which sets VECBASE, the first frame and its dummy
   caller, then calls main. No interrupts are used. */
    .section .vectors, "ax"
    .global _vectors
_vectors:
    .org 0x00            /* WindowOverflow4 */
    s32e    a0, a5, -16
    s32e    a1, a5, -12
    s32e    a2, a5, -8
    s32e    a3, a5, -4
    rfwo
    .org 0x40            /* WindowUnderflow4 */
    l32e    a0, a5, -16
    l32e    a1, a5, -12
    l32e    a2, a5, -8
    l32e    a3, a5, -4
    rfwu
    .org 0x80            /* WindowOverflow8 */
    s32e    a0, a9, -16
    l32e    a0, a1, -12
    s32e    a1, a9, -12
    s32e    a2, a9, -8
    s32e    a3, a9, -4
    s32e    a4, a0, -32
    s32e    a5, a0, -28
    s32e    a6, a0, -24
    s32e    a7, a0, -20
    rfwo
    .org 0xc0            /* WindowUnderflow8 */
    l32e    a1, a9, -12
    l32e    a0, a9, -16
    l32e    a7, a1, -12
    l32e    a2, a9, -8
    l32e    a4, a7, -32
    l32e    a3, a9, -4
    l32e    a5, a7, -28
    l32e    a6, a7, -24
    l32e    a7, a7, -20
    rfwu
    .org 0x100           /* WindowOverflow12 */
    s32e    a0, a13, -16
    l32e    a0, a1, -12
    s32e    a1, a13, -12
    s32e    a2, a13, -8
    s32e    a3, a13, -4
    s32e    a4, a0, -48
    s32e    a5, a0, -44
    s32e    a6, a0, -40
    s32e    a7, a0, -36
    s32e    a8, a0, -32
    s32e    a9, a0, -28
    s32e    a10, a0, -24
    s32e    a11, a0, -20
    rfwo
    .org 0x140           /* WindowUnderflow12 */
    l32e    a1, a13, -12
    l32e    a0, a13, -16
    l32e    a11, a1, -12
    l32e    a2, a13, -8
    l32e    a4, a11, -48
    l32e    a8, a11, -32
    l32e    a3, a13, -4
    l32e    a5, a11, -44
    l32e    a6, a11, -40
    l32e    a7, a11, -36
    l32e    a9, a11, -28
    l32e    a10, a11, -24
    l32e    a11, a11, -20
    rfwu

    .text
    .align  4
    .literal_position
    .global _start
_start:
    movi    a0, _vectors
    wsr     a0, vecbase
    movi    a0, 0
    wsr     a0, windowbase
    rsync
    movi    a0, 1
    wsr     a0, windowstart
    /* A dummy caller for this frame: when it is spilled, its extra
       registers go 32 bytes below the "caller's" stack pointer, which the
       base save area just below a1 holds. */
    movi    a1, _stack_top - 32
    movi    a2, _stack_top
    addi    a3, a1, -12
    s32i    a2, a3, 0
    /* PS: user mode, window overflow enabled, EXCM clear. */
    movi    a0, 0x40020
    wsr     a0, ps
    rsync
    call8   main
    break   1, 0
1:  j       1b
