; mcpwm2010.s: dsPIC30F2010 at FCY = 24.576 MHz. The potentiometer on
; RB0/AN0 sets the duty of the motor-control PWM on PWM1H (RE1), which
; drives an LED: the time base counts 512 TCY (PTPER = 511, 48 kHz), and
; PDC1 counts in half cycles, so a duty of 0-1024 is 0-100 % and the
; 10-bit conversion can be copied straight in.
        .equ PTCON, 0x01C0
        .equ PTPER, 0x01C4
        .equ PWMCON1, 0x01C8
        .equ PDC1, 0x01D6
        .equ ADCBUF0, 0x0280
        .equ ADCON1, 0x02A0     ; bit 1: SAMP, bit 0: DONE
        .equ ADCON3, 0x02A4
        .equ ADCHS, 0x02A6
        .equ ADPCFG, 0x02A8

        .global __reset
        .text
__reset:
        mov #0xFFFE, w0
        mov w0, ADPCFG          ; AN0 analog, the other port B pins digital
        clr ADCHS               ; channel 0 input: AN0
        mov #7, w0
        mov w0, ADCON3          ; TAD = 4 TCY (163 ns), manual sampling
        mov #0x8000, w0
        mov w0, ADCON1          ; ADON, integer result
        mov #511, w0
        mov w0, PTPER
        clr PDC1
        mov #0x0110, w0
        mov w0, PWMCON1         ; PWM1H only, independent (not complementary)
        mov #0x8000, w0
        mov w0, PTCON           ; PTEN: free-running time base, prescaler 1:1
loop:
        bset.b ADCON1, #1       ; sample AN0
        repeat #31              ; for 32 TCY (1.3 us)
        nop
        bclr.b ADCON1, #1       ; convert
wait:
        btss.b ADCON1, #0       ; DONE?
        bra wait
        mov ADCBUF0, w0
        mov w0, PDC1            ; new duty from the next period on
        bra loop
