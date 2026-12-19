// analogWrite (software PWM on the FRC1 timer NMI): 1 kHz, range 1023,
// 25 % on GPIO5 and 75 % on GPIO4; after 50 ms 2 kHz with 50 % / 10 %.
// Run by tests/pwm.rs.
void setup() {
  Serial.begin(115200);
  analogWriteFreq(1000);
  analogWriteRange(1023);
  analogWrite(5, 256);
  analogWrite(4, 767);
  Serial.println("pwm 1000 256 767");
  delay(50);
  analogWriteFreq(2000);
  analogWrite(5, 512);
  analogWrite(4, 102);
  Serial.println("pwm 2000 512 102");
}

void loop() {}
