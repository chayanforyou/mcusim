// A plain Arduino sketch for the ESP32 DevKit, run on the chip model by
// tests/arduino.rs: it boots through the real ESP-IDF and Arduino core.
void setup() {
  Serial.begin(115200);
  pinMode(2, OUTPUT);
  Serial.println("hello from arduino");
}

int n = 0;

void loop() {
  digitalWrite(2, HIGH);
  delay(100);
  digitalWrite(2, LOW);
  delay(100);
  Serial.print("tick ");
  Serial.println(n++);
  if (Serial.available()) {
    Serial.print("got ");
    Serial.println((char)Serial.read());
  }
}
