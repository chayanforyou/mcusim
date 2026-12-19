; ADC: convert AN0 and AN1 (right justified, Fosc/8), store both results,
; then convert AN0 left justified. ADCON1 / ANSEL values come from equates.
        org 0
        banksel ADCON1
        movlw ADC1
        movwf ADCON1
        banksel ADCON0
        movlw CON0A
        movwf ADCON0
        call conv
        movwf 0x70
        movf ADRESH, w
        movwf 0x71
        movlw CON0B
        movwf ADCON0
        call conv
        movwf 0x72
        movf ADRESH, w
        movwf 0x73
done:   goto done
conv:   movlw 5
        movwf 0x7E
dly:    decfsz 0x7E, f
        goto dly
        bsf ADCON0, GO
wait:   incf 0x7F, f
        btfsc ADCON0, GO
        goto wait
        banksel ADRESL
        movf ADRESL, w
        banksel ADCON0
        return
