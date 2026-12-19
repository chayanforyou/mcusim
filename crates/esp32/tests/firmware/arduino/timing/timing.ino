// Time keeping through the Arduino core: micros() / millis() (esp_timer),
// delay() (the FreeRTOS tick), delayMicroseconds() and a busy loop, each
// measured with micros() and framed by GPIO2 (high during the measured
// span), once before and once right after a burst of Serial output. Then
// GPIO4 toggles every 10 ms by millis(). Run by tests/arduino_timing.rs and
// engine-core's tests/esp32.rs, which compare the readings with simulated
// time.
const int MARK = 2, SQUARE = 4;
const int N = 9;
unsigned long span[2][N];

// Each span with GPIO2 high around it: delay(1), delay(10),
// delayMicroseconds(100), a busy loop, then five back-to-back delay(1).
void measure(unsigned long *out) {
  volatile unsigned long sink = 0;
  for (int k = 0; k < N; k++) {
    digitalWrite(MARK, HIGH);
    unsigned long t = micros();
    switch (k) {
      case 0: delay(1); break;
      case 1: delay(10); break;
      case 2: delayMicroseconds(100); break;
      case 3:
        for (int i = 0; i < 20000; i++) sink += i;
        break;
      default: delay(1); break;
    }
    out[k] = micros() - t;
    digitalWrite(MARK, LOW);
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(MARK, OUTPUT);
  pinMode(SQUARE, OUTPUT);
  // GPIO2 pulses around the first readings.
  digitalWrite(MARK, HIGH);
  unsigned long us = micros(), ms = millis();
  digitalWrite(MARK, LOW);
  Serial.printf("now %lu %lu\n", us, ms);
  delay(5);
  measure(span[0]);
  Serial.println("burst 0123456789abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTU");
  measure(span[1]);
  for (int r = 0; r < 2; r++) {
    Serial.printf("span%d", r);
    for (int k = 0; k < N; k++) Serial.printf(" %lu", span[r][k]);
    Serial.println();
  }
}

// GPIO4 toggles every 10 ms of millis(): sleep until 2 ms before, then
// poll.
void loop() {
  static unsigned long next = millis();
  static bool on = false;
  if ((long)(next - millis()) > 2) {
    delay(1);
    return;
  }
  if ((long)(millis() - next) >= 0) {
    next += 10;
    on = !on;
    digitalWrite(SQUARE, on);
  }
}
