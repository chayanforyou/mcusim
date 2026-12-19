; RD0 = (AN2 >= 512 codes), converting in a loop.
    .global __reset
    .text
__reset:
    mov #0xfffb, w0
    mov w0, 0x2a8       ; ADPCFG: AN2 analog
    mov #2, w0
    mov w0, 0x2a6       ; ADCHS: CH0 = AN2
    mov #3, w0
    mov w0, 0x2a4       ; ADCON3: Tad = 2 Tcy
    mov #0x8000, w0
    mov w0, 0x2a0       ; ADCON1: ADON
    bclr.b 0x2d2, #0    ; RD0 output
    mov #512, w2
loop:
    bset.b 0x2a0, #1    ; SAMP
    nop
    nop
    bclr.b 0x2a0, #1    ; convert
wait:
    btss.b 0x2a0, #0    ; DONE
    bra wait
    mov 0x280, w1       ; ADCBUF0
    cp w1, w2
    bra c, high
    bclr.b 0x2d6, #0
    bra loop
high:
    bset.b 0x2d6, #0
    bra loop
