; blink675.asm: PIC12F675 on its 4 MHz internal oscillator (1 us per
; instruction). GP0 blinks an LED at 1 Hz; GP2, GP4 and GP5 make a three-LED
; level bar from the potentiometer on GP1/AN1: GP2 lights from 1/4 of the
; supply, GP4 from 1/2, GP5 from 3/4.
; Timer1 counts 1:8 prescaled instruction cycles (8 us); reloaded with
; 65536 - 62500 = 0x0BDC it overflows every 62500 * 8 us = 0.5 s, when GP0
; toggles. OSCCAL is left at its reset value (no factory calibration word
; in a simulated part).
; Assemble with the repository's own assembler (see build.sh).
shadow  equ 0x20                ; GP0's state, kept outside GPIO
out     equ 0x21                ; next GPIO value
        org 0
        banksel TRISIO
        movlw b'00001010'       ; GP1 (AN1) and GP3 inputs, the rest outputs
        movwf TRISIO
        movlw b'00010010'       ; ADC clock FOSC/8 (2 us), only AN1 analog
        movwf ANSEL
        banksel GPIO
        clrf GPIO
        clrf shadow
        movlw 0x07
        movwf CMCON             ; comparator off: GP0-GP2 are digital
        movlw b'00000101'       ; left justified, VDD reference, AN1, ADC on
        movwf ADCON0
        movlw b'00110001'       ; Timer1 on, prescaler 1:8
        movwf T1CON
loop:
        btfss PIR1, TMR1IF      ; half a second gone?
        goto level
        bcf PIR1, TMR1IF
        movlw 0x0B              ; reload 0x0BDC, high byte first
        movwf TMR1H
        movlw 0xDC
        movwf TMR1L
        movlw 0x01
        xorwf shadow, f         ; toggle GP0
level:
        bsf ADCON0, GO          ; convert AN1
wait:
        btfsc ADCON0, GO
        goto wait
        movf shadow, w
        movwf out
        movlw 64                ; ADRESH = top 8 bits; C = 1 when ADRESH >= W
        subwf ADRESH, w
        btfsc STATUS, C
        bsf out, 2
        movlw 128
        subwf ADRESH, w
        btfsc STATUS, C
        bsf out, 4
        movlw 192
        subwf ADRESH, w
        btfsc STATUS, C
        bsf out, 5
        movf out, w
        movwf GPIO              ; all outputs at once
        goto loop
; Configuration: internal oscillator with GP4/GP5 as I/O, no watchdog,
; power-up timer on, GP3 an input (no MCLR), no brown-out reset, no code
; protection.
        org 0x2007
        dw 0x3184
