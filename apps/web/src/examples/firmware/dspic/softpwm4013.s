; softpwm4013.s: dsPIC30F4013 at FCY = 24.576 MHz. The potentiometer on
; RB0/AN0 sets the brightness of the LED on RD0 by software PWM (this
; chip has no motor-control PWM): Timer1 ticks every 96 cycles (3.9 us);
; 256 ticks make a 1 ms (1 kHz) period, and RD0 is high for the first
; `duty` ticks of each. At the start of every period the program takes
; the last conversion as the new duty and starts the next one.
; The ADC result is read in unsigned fractional format (FORM = 10): left
; justified, so its top byte is the duty on the 12-bit converter of the
; real chip as on a 10-bit one.
        .equ TMR1, 0x0100
        .equ PR1, 0x0102
        .equ T1CON, 0x0104
        .equ IFS0, 0x0084       ; bit 3: T1IF
        .equ ADCBUF0, 0x0280
        .equ ADCON1, 0x02A0     ; bit 1: SAMP, bit 0: DONE
        .equ ADCON3, 0x02A4
        .equ ADCHS, 0x02A6
        .equ ADPCFG, 0x02A8
        .equ TRISD, 0x02D2
        .equ LATD, 0x02D6

        .global __reset
        .text
__reset:
        mov #0xFFFE, w0
        mov w0, ADPCFG          ; AN0 analog, the other port B pins digital
        clr ADCHS               ; channel 0 input: AN0
        mov #17, w0
        mov w0, ADCON3          ; TAD = 9 TCY (366 ns), manual sampling
        mov #0x8200, w0
        mov w0, ADCON1          ; ADON, FORM = unsigned fractional
        bclr.b TRISD, #0        ; RD0 drives the LED
        mov #95, w0
        mov w0, PR1             ; Timer1 period: 96 TCY
        mov #0x8000, w0
        mov w0, T1CON           ; TON, prescaler 1:1
        clr w1                  ; tick within the period, 0-255
        clr w2                  ; duty, 0-255 ticks
        bset.b ADCON1, #1       ; start sampling AN0
tick:
        btss IFS0, #3           ; wait for Timer1
        bra tick
        bclr IFS0, #3
        inc.b w1, w1            ; next tick; zero starts a period
        bra nz, out
        mov ADCBUF0, w0         ; new duty: the result's top byte
        lsr w0, #8, w2
        bclr.b ADCON1, #1       ; end sampling: convert
        nop
        bset.b ADCON1, #1       ; and sample again for the next period
out:
        cp w1, w2               ; high while tick < duty
        bra geu, low
        bset.b LATD, #0
        bra tick
low:
        bclr.b LATD, #0
        bra tick
