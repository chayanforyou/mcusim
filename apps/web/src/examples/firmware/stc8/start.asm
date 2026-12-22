; Reset vector and stack, then program(), which has no variables that need
; clearing or copying first. (A main() would make SDCC add its own start-up.)
	.globl	_program
	.area	HOME (CODE)
	ljmp	start
	.area	SSEG
stack:	.ds	1
	.area	CSEG (CODE)
start:	mov	sp, #stack - 1
	ljmp	_program
