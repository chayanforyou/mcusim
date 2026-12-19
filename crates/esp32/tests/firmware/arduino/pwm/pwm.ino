// The LED PWM controller through the Arduino core (ESP-IDF's ledc driver).
// Run by tests/arduino_pwm.rs, which measures each pin between the lines
// printed before each step (after the setup for "start", after the step
// for "got"). High-speed channels 0-2 on GPIO16, 17, 18 and
// low-speed channel 0 on GPIO19.
const int A = 16, B = 17, C = 18, L = 19;

void setup() {
  Serial.begin(115200);
  ledcAttach(A, 1000, 10);
  ledcAttach(B, 5000, 8);
  ledcWrite(A, 256);    // 25 %
  ledcWrite(B, 192);    // 75 %
  analogWrite(C, 128);  // 1 kHz, 8 bits: 50 %
  ledcAttachChannel(L, 2000, 12, 8);
  ledcWrite(L, 1024);  // 25 %
  Serial.println("start");
  delay(20);

  Serial.println("duty");
  ledcWrite(A, 768);    // 75 %
  analogWrite(C, 32);   // 12.5 %
  ledcWrite(L, 3072);   // 75 %
  delay(20);

  Serial.println("freq");
  uint32_t b = ledcChangeFrequency(B, 2500, 8);  // duty kept: 75 %
  uint32_t c = ledcWriteTone(C, 440);            // 10 bits, 50 %
  Serial.printf("got %lu %lu\n", (unsigned long)b, (unsigned long)c);
  delay(30);

  Serial.println("levels");
  ledcWrite(A, 0);    // always low
  ledcWrite(B, 256);  // always high
  delay(20);

  Serial.println("fade");
  ledcFade(L, 0, 4096, 100);
  delay(150);
  Serial.printf("done %lu\n", (unsigned long)ledcRead(L));
}

void loop() {}
