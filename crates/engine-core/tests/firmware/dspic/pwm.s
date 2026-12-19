; PWM1 complementary pair: period 100 Tcy (PTPER 99), duty 50 Tcy
; (PDC1 = 100 half-cycles), dead time 5 Tcy.
    .global __reset
    .text
__reset:
    mov #99, w0
    mov w0, 0x1c4       ; PTPER
    mov #100, w0
    mov w0, 0x1d6       ; PDC1
    mov #5, w0
    mov w0, 0x1cc       ; DTCON1
    mov #0x0011, w0
    mov w0, 0x1c8       ; PWMCON1: PEN1H, PEN1L
    mov #0x8000, w0
    mov w0, 0x1c0       ; PTCON: PTEN
    bra .
