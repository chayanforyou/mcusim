; dimmer877.asm: PIC16F877A at 4 MHz (1 us per instruction). The ADC reads
; the potentiometer on RA0/AN0 and CCP1 (RC2) puts out PWM with the same
; 10-bit duty: period (PR2 + 1) * 4 / FOSC = 256 us (3.9 kHz), high for
; duty / 1024 of it.
; Left-justified results give the duty's two halves for free: ADRESH is its
; top 8 bits (CCPR1L), ADRESL<7:6> its low 2 bits (CCP1CON<5:4>).
; Assemble with the repository's own assembler (see build.sh).
tmp     equ 0x20
        org 0
        banksel TRISC
        bcf TRISC, 2            ; RC2/CCP1 is an output
        movlw 0xFF
        movwf PR2
        movlw b'00001110'       ; left justified, only AN0 analog
        movwf ADCON1
        banksel ADCON0
        movlw b'01000001'       ; ADC clock FOSC/8 (2 us), AN0, ADC on
        movwf ADCON0
        movlw b'00001100'       ; CCP1 in PWM mode
        movwf CCP1CON
        movlw b'00000100'       ; Timer2 on, prescaler 1
        movwf T2CON
loop:
        bsf ADCON0, GO          ; convert AN0
wait:
        btfsc ADCON0, GO
        goto wait
        movf ADRESH, w
        movwf CCPR1L            ; duty bits 9-2
        banksel ADRESL
        movf ADRESL, w
        banksel CCP1CON
        movwf tmp
        rrf tmp, f              ; ADRESL<7:6> to bits 5:4
        rrf tmp, f
        movf tmp, w
        andlw 0x30
        iorlw 0x0C              ; keep PWM mode
        movwf CCP1CON
        goto loop
; Configuration: XT oscillator, no watchdog, power-up timer on, no
; brown-out reset, no low-voltage programming, no code protection.
        org 0x2007
        dw 0x3F31
