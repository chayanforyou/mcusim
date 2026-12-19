; blink.s: ATmega328P at 16 MHz. PB5 (Arduino D13) toggles every 0.5 s, so an
; LED on it blinks at 1 Hz. Timer1 runs in CTC mode at clk/256 with
; OCR1A = 31249, so its compare flag OCF1A sets every 31250 * 256 / 16 MHz =
; 0.5 s; the program polls the flag (no interrupts, no vector table, no
; library code: execution starts at address 0).

        .equ DDRB, 0x04         ; I/O addresses (IN, OUT, SBI, SBIS)
        .equ PORTB, 0x05
        .equ TIFR1, 0x16
        .equ OCF1A, 1
        .equ TCCR1B, 0x81       ; data addresses (STS)
        .equ OCR1AL, 0x88
        .equ OCR1AH, 0x89

        .text
reset:
        ldi r16, 0x20           ; PB5
        out DDRB, r16           ; PB5 is an output, low
        ldi r17, hi8(31249)
        sts OCR1AH, r17         ; high byte first (it goes through TEMP)
        ldi r17, lo8(31249)
        sts OCR1AL, r17
        ldi r17, 0x0C           ; WGM12 (CTC on OCR1A) | CS12 (clk/256): start
        sts TCCR1B, r17
wait:
        sbis TIFR1, OCF1A       ; half a period gone?
        rjmp wait
        sbi TIFR1, OCF1A        ; clear the flag (by writing 1)
        in r17, PORTB
        eor r17, r16            ; toggle PB5
        out PORTB, r17
        rjmp wait
