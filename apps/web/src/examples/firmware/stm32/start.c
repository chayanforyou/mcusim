/* start.c: the vector table and reset handler of the STM32 example
 * programs: the initial stack pointer, then the reset handler, which calls
 * main. The programs use no interrupts and no initialised or zeroed RAM
 * variables (the linker script makes sure), so that is all. */
int main(void);
extern char _estack[];

void reset_handler(void) {
    main();
    for (;;) {
    }
}

__attribute__((section(".vectors"), used)) static void *const vectors[2] = {_estack, (void *)reset_handler};
