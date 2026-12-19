; USART: 9600 baud at 4 MHz (BRGH=1, SPBRG=25), send "Hi" and count
; loop passes while TRMT is low.
        org 0
        banksel SPBRG
        movlw 25
        movwf SPBRG
        movlw b'00100100'
        movwf TXSTA
        banksel RCSTA
        movlw b'10010000'
        movwf RCSTA
        movlw 0x48
        movwf TXREG
        call wait
        movlw 0x69
        movwf TXREG
        call wait
done:   goto done
wait:   banksel TXSTA
w1:     incf 0x70, f
        btfss TXSTA, TRMT
        goto w1
        banksel RCSTA
        return
