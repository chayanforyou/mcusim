; PIC16F877A, FOSC 4 MHz: CCP1 (RC2) PWM, 50 us period, 25.5 us high.
; Assemble: cargo run -p pic --example pictrace -- --device PIC16F877A
;           --asm pwm877.asm --hex-out pwm877.hex --steps 1
        org 0
        banksel PR2
        movlw 49
        movwf PR2
        bcf TRISC, 2
        banksel CCPR1L
        movlw 0x19
        movwf CCPR1L
        movlw b'00101100'
        movwf CCP1CON
        movlw b'00000100'
        movwf T2CON
done:   goto done
        org 0x2007
        dw 0x3F39
